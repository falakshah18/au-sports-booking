"""Per-IP rate limits behind Firebase Hosting and Cloud Run (LP-01 / S-05, 25 Dec 2026).

With ``TRUSTED_PROXY_HOPS=2`` a request through Hosting reaches the api as
``X-Forwarded-For: <client>, <Hosting>``. A direct call to the public ``run.app`` URL reaches it as
``<whatever the caller wrote>, <caller>``. Both per-IP limits (refused sign-ins,
``auth_google_ip``; link previews, ``invite_preview``) key on the left entry only in Hosting's
exact shape, and on the address Cloud Run saw for any other shape, so a direct caller with no
header or with two or more forged entries is counted by its own address.

There is deliberately no counter on Hosting's egress address (the right-most entry of a proxied
request): it is shared by many or all users, so a few attackers could fill it and lock everyone
out. The cost is the residual pinned below: a direct caller who forges exactly one entry has
Hosting's shape and picks its key (ADR-013; only a network control in front of Cloud Run closes
it, an owner decision).
"""

import secrets
from collections.abc import Iterator
from datetime import UTC, datetime
from typing import Final
from urllib.parse import urlencode

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_now
from app.auth.google import InvalidGoogleTokenError, get_google_verifier
from app.core.config import AppConfig
from app.core.rate_limit import LIMITS
from app.core.time import IST, now_utc
from app.models.rate_limit_counter import RateLimitCounter
from app.models.sport import Venue
from app.services.invite_card import render_generic_jpeg, render_invite_jpeg
from tests.conftest import FreezeTime, make_test_config
from tests.factories import make_settings, make_sport, make_venue
from tests.fake_google import GOOGLE_PATH, FakeGoogleVerifier

pytestmark = pytest.mark.db

ORIGIN: Final = {"Origin": "http://localhost:5173"}
BODY: Final = {"id_token": "header.payload.signature"}
NOW: Final = datetime(2026, 12, 19, 10, 0, 30, tzinfo=IST)
START: Final = "2026-12-19T19:00:00+05:30"
BASE: Final = "https://sportsbooking-ahduni.web.app"
HOSTING: Final = "35.191.0.1"  # Hosting's egress, as Cloud Run's front end appends it
# Ten clients behind Hosting, each with a real address of its own (an attacker's or a botnet's).
CROWD: Final = [f"203.0.113.{i}" for i in range(101, 111)]
CALLER: Final = "198.51.100.66"  # someone calling run.app directly
SIGN_IN = LIMITS["auth_google_ip"].max_requests
PREVIEWS = LIMITS["invite_preview"].max_requests


@pytest.fixture
def test_config() -> AppConfig:
    return make_test_config(APP_BASE_URL=BASE, RATE_LIMIT_ENABLED=True, TRUSTED_PROXY_HOPS=2)


@pytest.fixture(autouse=True)
def _setup(test_app: FastAPI, frozen_time: FreezeTime) -> Iterator[None]:
    frozen_time(NOW.isoformat())  # every hit in one window of each limit
    test_app.dependency_overrides[get_now] = lambda: NOW
    test_app.dependency_overrides[get_google_verifier] = lambda: FakeGoogleVerifier(
        InvalidGoogleTokenError("bad")
    )
    yield
    render_invite_jpeg.cache_clear()
    render_generic_jpeg.cache_clear()


@pytest.fixture
async def court(db_session: AsyncSession) -> Venue:
    await make_settings(db_session)
    sport = await make_sport(db_session, name="Badminton")
    return await make_venue(db_session, sport, name="Court 3", capacity=1)


async def _prefill(session: AsyncSession, name: str, key: str, count: int) -> None:
    window = LIMITS[name].window_seconds
    epoch = int(now_utc().timestamp())
    start = datetime.fromtimestamp(epoch - epoch % window, tz=UTC)
    await session.execute(
        insert(RateLimitCounter).values(key=f"{name}:{key}", window_start=start, count=count)
    )


async def _counts(session: AsyncSession) -> dict[str, int]:
    rows = (await session.execute(select(RateLimitCounter.key, RateLimitCounter.count))).all()
    return {key: count for key, count in rows}


async def _sign_in(client: httpx.AsyncClient, forwarded_for: str | None) -> httpx.Response:
    headers = dict(ORIGIN)
    if forwarded_for is not None:
        headers["X-Forwarded-For"] = forwarded_for
    return await client.post(GOOGLE_PATH, json=BODY, headers=headers)


async def _preview(client: httpx.AsyncClient, court: Venue, forwarded_for: str) -> str:
    query = urlencode({"venue": str(court.id), "start": START})
    response = await client.get(f"/invite?{query}", headers={"X-Forwarded-For": forwarded_for})
    assert response.status_code == 200
    return response.text


# --- Through Hosting --------------------------------------------------------------------------


async def test_through_hosting_each_client_has_its_own_sign_in_count(
    client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    for forwarded in (f"203.0.113.1, {HOSTING}", f"2001:db8::1, {HOSTING}"):
        assert (await _sign_in(client, forwarded)).status_code == 401
    assert await _counts(db_session) == {
        "auth_google_ip:203.0.113.1": 1,
        "auth_google_ip:2001:db8::1": 1,
    }


async def test_through_hosting_a_client_over_its_limit_is_refused_and_others_are_not(
    client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    await _prefill(db_session, "auth_google_ip", "203.0.113.1", SIGN_IN)
    assert (await _sign_in(client, f"203.0.113.1, {HOSTING}")).status_code == 429
    assert (await _sign_in(client, f"203.0.113.2, {HOSTING}")).status_code == 401


# --- No bucket shared by everyone behind Hosting ----------------------------------------------
# A counter keyed on Hosting's egress address would be shared by many or all users (Google does
# not publish how many egress addresses Hosting uses; assume one). Ten addresses, each under its
# own limit, could fill it and lock every user out. These tests put ten clients at their own
# limits and fill every counter Hosting's address could have, then show a new client is served.


async def test_ten_clients_at_their_limit_cannot_lock_anyone_else_out_of_sign_in(
    client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    for address in CROWD:
        await _prefill(db_session, "auth_google_ip", address, SIGN_IN)
    for key in (HOSTING, f"edge:{HOSTING}"):
        await _prefill(db_session, "auth_google_ip", key, SIGN_IN * 100)
    before = await _counts(db_session)

    for address in CROWD:
        assert (await _sign_in(client, f"{address}, {HOSTING}")).status_code == 429
    refused = await _sign_in(client, f"203.0.113.7, {HOSTING}")

    assert refused.status_code == 401  # its own, correct error: not 429
    expected = {**before, "auth_google_ip:203.0.113.7": 1}
    for address in CROWD:
        expected[f"auth_google_ip:{address}"] += 1  # a refused hit still counts, on its own key
    assert await _counts(db_session) == expected  # nothing keyed on Hosting's address moved


async def test_ten_clients_at_their_limit_cannot_lock_anyone_else_out_of_previews(
    client: httpx.AsyncClient, db_session: AsyncSession, court: Venue
) -> None:
    for address in CROWD:
        await _prefill(db_session, "invite_preview", address, PREVIEWS)
    for key in (HOSTING, f"edge:{HOSTING}"):
        await _prefill(db_session, "invite_preview", key, PREVIEWS * 100)

    for address in CROWD:
        assert "Court 3" not in await _preview(client, court, f"{address}, {HOSTING}")
    assert "Court 3" in await _preview(client, court, f"203.0.113.7, {HOSTING}")
    query = urlencode({"venue": str(court.id), "start": START})
    card = await client.get(
        f"/invite/card.jpg?{query}", headers={"X-Forwarded-For": f"203.0.113.8, {HOSTING}"}
    )
    assert card.status_code == 200
    assert card.content != render_generic_jpeg("sportsbooking-ahduni.web.app")


async def test_no_counter_is_ever_keyed_on_hostings_address(
    client: httpx.AsyncClient, db_session: AsyncSession, court: Venue
) -> None:
    for i, address in enumerate(CROWD):
        await _sign_in(client, f"{address}, {HOSTING}")
        await _preview(client, court, f"2001:db8::{i + 1}, {HOSTING}")
    keys = set(await _counts(db_session))
    assert len(keys) == 2 * len(CROWD)
    assert not any(HOSTING in key for key in keys)


# --- Direct calls to run.app --------------------------------------------------------------------


@pytest.mark.parametrize(
    "shape",
    [
        pytest.param("{caller}", id="no-header-of-its-own"),
        pytest.param("10.0.{i}.1, 10.0.{i}.2, {caller}", id="two-forged"),
        pytest.param("10.0.{i}.1, {hosting}, {caller}", id="forged-hosting-shape"),
    ],
)
async def test_a_direct_caller_is_counted_by_its_own_address_whatever_it_writes(
    client: httpx.AsyncClient, db_session: AsyncSession, shape: str
) -> None:
    await _prefill(db_session, "auth_google_ip", CALLER, SIGN_IN - 1)
    first = shape.format(i=1, caller=CALLER, hosting=HOSTING)
    second = shape.format(i=2, caller=CALLER, hosting=HOSTING)
    assert (await _sign_in(client, first)).status_code == 401
    refused = await _sign_in(client, second)
    assert refused.status_code == 429
    assert refused.json()["error_code"] == "RATE_LIMITED"
    assert refused.headers["Retry-After"] == "270"  # 10:00:30 in a 10:00-10:05 window
    assert set(await _counts(db_session)) == {f"auth_google_ip:{CALLER}"}


async def test_known_residual_a_direct_caller_forging_one_entry_picks_its_key(
    client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    """Residual risk, accepted in ADR-013. ``"<forged>, <caller>"`` is exactly Hosting's shape and
    every header can be forged, so the forged entry is the key: the caller escapes its own limit,
    and can spend another client's allowance (here 203.0.113.50's). For sign-in only refused
    attempts count, so valid sign-ins are never affected. Closing it needs a network control in
    front of Cloud Run (an external load balancer with Cloud Armor): an owner decision. This test
    pins the behaviour so any change to it is deliberate."""
    await _prefill(db_session, "auth_google_ip", CALLER, SIGN_IN)
    await _prefill(db_session, "auth_google_ip", "203.0.113.50", SIGN_IN - 1)
    for i in range(3):
        assert (await _sign_in(client, f"10.9.{i}.1, {CALLER}")).status_code == 401
    assert (await _sign_in(client, f"203.0.113.50, {CALLER}")).status_code == 401
    assert (await _sign_in(client, f"203.0.113.50, {HOSTING}")).status_code == 429
    counts = await _counts(db_session)
    assert counts[f"auth_google_ip:{CALLER}"] == SIGN_IN  # never counted
    assert {f"auth_google_ip:10.9.{i}.1" for i in range(3)} <= set(counts)


async def test_a_scope_id_of_any_length_cannot_reach_the_counter_key(
    client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    """A 4000-character key that does not compress is past what a Postgres B-tree index row
    may hold, so a refused sign-in failed with 500 instead of 401 (found while testing LP-01)."""
    forged = "2001:db8::1%" + secrets.token_urlsafe(3000)  # 4000 characters, no comma
    response = await _sign_in(client, f"{forged}, {CALLER}")
    assert response.status_code == 401
    assert await _counts(db_session) == {f"auth_google_ip:{CALLER}": 1}


async def test_a_missing_header_falls_back_to_the_socket_peer(
    client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    # Cloud Run always writes one entry; only a misconfigured setup gets here.
    assert (await _sign_in(client, None)).status_code == 401
    assert await _counts(db_session) == {"auth_google_ip:127.0.0.1": 1}


# --- The same rule for link previews ----------------------------------------------------------


async def test_link_previews_through_hosting_count_per_client(
    client: httpx.AsyncClient, db_session: AsyncSession, court: Venue
) -> None:
    await _prefill(db_session, "invite_preview", "203.0.113.1", PREVIEWS)
    assert "Court 3" not in await _preview(client, court, f"203.0.113.1, {HOSTING}")
    assert "Court 3" in await _preview(client, court, f"203.0.113.2, {HOSTING}")


async def test_a_direct_caller_cannot_dodge_the_preview_limit_with_forged_entries(
    client: httpx.AsyncClient, db_session: AsyncSession, court: Venue
) -> None:
    await _prefill(db_session, "invite_preview", CALLER, PREVIEWS)
    for i in range(3):
        page = await _preview(client, court, f"10.0.{i}.1, 10.0.{i}.2, {CALLER}")
        assert "Court 3" not in page  # the generic preview, past the limit
    query = urlencode({"venue": str(court.id), "start": START})
    response = await client.get(f"/invite/card.jpg?{query}", headers={"X-Forwarded-For": CALLER})
    assert response.headers["cache-control"] == "no-store"
    assert response.content == render_generic_jpeg("sportsbooking-ahduni.web.app")


async def test_ipv6_callers_and_clients_are_keyed_on_one_spelling(
    client: httpx.AsyncClient, db_session: AsyncSession, court: Venue
) -> None:
    await _preview(client, court, "2001:0DB8:0000::0001, 2600:1900:0000::0001")
    await _preview(client, court, "2001:db8::1, 2600:1900::1")
    await _preview(client, court, "10.0.0.1, 10.0.0.2, 2001:DB8::0042")
    assert await _counts(db_session) == {
        "invite_preview:2001:db8::1": 2,
        "invite_preview:2001:db8::42": 1,
    }
