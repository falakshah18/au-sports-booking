"""``GET /invite`` and ``GET /invite/card.jpg``: link previews of Invite friends links (ADR-018).

Public (crawlers have no cookie), never an error for what the link says, the same answer for a
booked and a free slot, nothing about who booked, cacheable, and counted per IP.
"""

import io
from collections.abc import Iterator
from datetime import datetime
from html.parser import HTMLParser
from typing import Final
from urllib.parse import parse_qs, urlencode, urlsplit

import httpx
import pytest
from fastapi import FastAPI
from fastapi.routing import iter_route_contexts
from PIL import Image
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_now
from app.core.config import AppConfig
from app.core.rate_limit import LIMITS, limits_of
from app.core.time import IST
from app.models.sport import Sport, Venue
from app.services.invite_card import render_generic_jpeg, render_invite_jpeg
from tests.conftest import FreezeTime, MakeUser, make_test_config
from tests.factories import make_booking, make_settings, make_sport, make_venue

pytestmark = pytest.mark.db

NOW: Final = datetime(2026, 12, 19, 10, 0, tzinfo=IST)
START: Final = "2026-12-19T19:00:00+05:30"
BASE: Final = "https://sportsbooking-ahduni.web.app"
TRANSPORT_IP: Final = "127.0.0.1"


@pytest.fixture
def test_config() -> AppConfig:
    return make_test_config(APP_BASE_URL=BASE)


@pytest.fixture(autouse=True)
def _frozen_now(test_app: FastAPI) -> Iterator[None]:
    test_app.dependency_overrides[get_now] = lambda: NOW
    yield
    render_invite_jpeg.cache_clear()
    render_generic_jpeg.cache_clear()


@pytest.fixture
async def court(db_session: AsyncSession) -> Venue:
    await make_settings(db_session)
    sport = await make_sport(db_session, name="Badminton")
    return await make_venue(db_session, sport, name="Court 3", capacity=1)


class _Meta(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.meta: dict[str, str] = {}
        self.tags: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        self.tags.append(tag)
        values = {k: v or "" for k, v in attrs}
        key = values.get("property") or values.get("name") or values.get("http-equiv")
        if tag == "meta" and key:
            self.meta[key] = values.get("content", "")


def _meta(body: str) -> _Meta:
    parser = _Meta()
    parser.feed(body)
    return parser


def _q(venue: object, start: str = START) -> str:
    return urlencode({"venue": str(venue), "start": start})


# --- The page --------------------------------------------------------------------------------


async def test_a_real_slot_gets_its_preview_without_signing_in(
    client: httpx.AsyncClient, court: Venue
) -> None:
    response = await client.get(f"/invite?{_q(court.id)}")
    assert response.status_code == 200
    assert response.headers["content-type"] == "text/html; charset=utf-8"
    assert response.headers["cache-control"] == "public, max-age=3600"
    csp = response.headers["content-security-policy"]
    assert "default-src 'none'" in csp and "frame-ancestors 'none'" in csp
    assert "set-cookie" not in response.headers
    m = _meta(response.text).meta
    assert m["og:title"] == "Badminton, Sat 19 Dec, 7 \u2013 8 PM"
    assert m["og:description"] == (
        "You're invited to play. Court 3, University Centre, Level 1, Ahmedabad University."
    )
    assert m["og:url"] == f"{BASE}/invite?{_q(court.id)}"
    image = urlsplit(m["og:image"])
    assert f"{image.scheme}://{image.netloc}{image.path}" == f"{BASE}/invite/card.jpg"
    assert parse_qs(image.query) == {"venue": [str(court.id)], "start": [START]}
    assert m["twitter:card"] == "summary_large_image"
    target = urlsplit(m["refresh"].removeprefix("0; url="))
    assert target.path == "/book"
    assert parse_qs(target.query) == {
        "sport": [str(court.sport_id)],
        "venue": [str(court.id)],
        "start": [START],
    }
    assert "script" not in _meta(response.text).tags


async def test_head_is_answered_too(client: httpx.AsyncClient, court: Venue) -> None:
    page = await client.head(f"/invite?{_q(court.id)}")
    picture = await client.head(f"/invite/card.jpg?{_q(court.id)}")
    assert (page.status_code, picture.status_code) == (200, 200)
    assert picture.headers["content-type"] == "image/jpeg"


async def test_the_start_may_be_written_in_utc_or_with_a_space_for_plus(
    client: httpx.AsyncClient, court: Venue
) -> None:
    for start in ("2026-12-19T13:30:00Z", "2026-12-19T19:00:00 05:30"):
        response = await client.get(f"/invite?{_q(court.id, start)}")
        assert _meta(response.text).meta["og:title"] == "Badminton, Sat 19 Dec, 7 \u2013 8 PM"


@pytest.mark.parametrize(
    "query",
    [
        "",
        "venue=&start=",
        "start=2026-12-19T19:00:00%2B05:30",
        "venue={id}",
        "venue=999999&start=2026-12-19T19:00:00%2B05:30",  # no such court
        "venue=-1&start=2026-12-19T19:00:00%2B05:30",
        "venue=99999999999999999999&start=2026-12-19T19:00:00%2B05:30",
        "venue={id}&start=2026-12-19T19:17:00%2B05:30",  # not a slot start
        "venue={id}&start=2026-12-19T19:00:30%2B05:30",
        "venue={id}&start=2026-12-19T07:00:00%2B05:30",  # before opening
        "venue={id}&start=2026-12-19T21:00:00%2B05:30",  # closing time
        "venue={id}&start=2026-10-01T19:00:00%2B05:30",  # long gone
        "venue={id}&start=2027-12-19T19:00:00%2B05:30",  # far ahead
        "venue={id}&start=2026-12-19T19:00:00",  # no offset
        "venue={id}&start=" + "9" * 5000,
        "venue={id}&start=%3Cscript%3E",
        "venue=%00&start=%00",
        "venue={id}&venue=2&start=nope&start=2026-12-19T19:00:00%2B05:30",
    ],
)
async def test_anything_that_is_not_a_real_slot_gets_the_generic_preview(
    client: httpx.AsyncClient, court: Venue, query: str
) -> None:
    response = await client.get(f"/invite?{query.format(id=court.id)}")
    assert response.status_code == 200
    m = _meta(response.text).meta
    assert m["og:title"] == "Book a court at Ahmedabad University"
    assert m["og:image"] == f"{BASE}/invite/card.jpg"
    assert m["refresh"] == "0; url=/book"
    assert "Court 3" not in response.text
    picture = await client.get(f"/invite/card.jpg?{query.format(id=court.id)}")
    assert picture.status_code == 200
    assert picture.content == render_generic_jpeg("sportsbooking-ahduni.web.app")


async def test_a_closed_court_or_sport_gets_the_generic_preview(
    client: httpx.AsyncClient, db_session: AsyncSession, court: Venue
) -> None:
    court.is_active = False
    await db_session.flush()
    response = await client.get(f"/invite?{_q(court.id)}")
    assert "Court 3" not in response.text

    court.is_active = True
    sport = await db_session.get(Sport, court.sport_id)
    assert sport is not None
    sport.is_active = False
    await db_session.flush()
    response = await client.get(f"/invite?{_q(court.id)}")
    assert "Court 3" not in response.text


async def test_a_sports_own_slot_length_decides_the_end(
    client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    await make_settings(db_session)
    sport = await make_sport(db_session, name="Squash", slot_duration_override=90)
    venue = await make_venue(db_session, sport, name="Court 1", capacity=1)
    # 08:00, 09:30, ..., 18:30 to 20:00
    response = await client.get(f"/invite?{_q(venue.id, '2026-12-19T18:30:00+05:30')}")
    assert _meta(response.text).meta["og:title"] == "Squash, Sat 19 Dec, 6:30 \u2013 8 PM"
    response = await client.get(f"/invite?{_q(venue.id)}")  # 19:00 is inside a window: a block
    assert _meta(response.text).meta["og:title"] == "Squash, Sat 19 Dec, 7 \u2013 8 PM"


@pytest.mark.parametrize(
    "name",
    ["<script>alert(1)</script>", 'Bad"minton', "</title><img src=x onerror=alert(1)>"],
)
async def test_names_are_escaped(
    client: httpx.AsyncClient, db_session: AsyncSession, name: str
) -> None:
    await make_settings(db_session)
    sport = await make_sport(db_session, name=name)
    venue = await make_venue(db_session, sport, name=f"{name} court", capacity=1)
    response = await client.get(f"/invite?{_q(venue.id)}")
    parsed = _meta(response.text)
    assert "script" not in parsed.tags
    assert "img" not in parsed.tags
    assert "<script>" not in response.text
    assert parsed.meta["og:title"] == f"{name}, Sat 19 Dec, 7 \u2013 8 PM"
    picture = await client.get(f"/invite/card.jpg?{_q(venue.id)}")
    assert picture.status_code == 200
    assert Image.open(io.BytesIO(picture.content)).size == (1200, 630)


async def test_booked_and_free_slots_look_the_same_and_name_nobody(
    client: httpx.AsyncClient, db_session: AsyncSession, court: Venue, make_user: MakeUser
) -> None:
    before_page = (await client.get(f"/invite?{_q(court.id)}")).text
    render_invite_jpeg.cache_clear()
    before_picture = (await client.get(f"/invite/card.jpg?{_q(court.id)}")).content

    student = await make_user(full_name="Ananya Secretname", email="ananya.secret@ahduni.edu.in")
    await make_booking(db_session, student, court, datetime.fromisoformat(START))
    render_invite_jpeg.cache_clear()
    after_page = await client.get(f"/invite?{_q(court.id)}")
    after_picture = await client.get(f"/invite/card.jpg?{_q(court.id)}")
    assert after_page.text == before_page
    assert after_picture.content == before_picture
    for secret in ("Ananya", "Secretname", "ananya.secret", "@", str(student.id)):
        assert secret not in after_page.text


# --- The picture -----------------------------------------------------------------------------


async def test_the_picture_is_a_cacheable_jpeg_under_300_kb(
    client: httpx.AsyncClient, court: Venue
) -> None:
    response = await client.get(f"/invite/card.jpg?{_q(court.id)}")
    assert response.status_code == 200
    assert response.headers["content-type"] == "image/jpeg"
    assert response.headers["cache-control"] == "public, max-age=86400"
    assert response.headers["cross-origin-resource-policy"] == "cross-origin"
    assert response.headers["x-content-type-options"] == "nosniff"
    assert len(response.content) < 300 * 1024
    img = Image.open(io.BytesIO(response.content))
    assert (img.format, img.size) == ("JPEG", (1200, 630))
    assert response.content != render_generic_jpeg("sportsbooking-ahduni.web.app")


async def test_the_picture_route_needs_no_cookie_and_ignores_one(
    client: httpx.AsyncClient, court: Venue
) -> None:
    client.cookies.set("__session", "garbage")
    response = await client.get(f"/invite/card.jpg?{_q(court.id)}")
    assert response.status_code == 200


async def test_both_routes_are_outside_the_api_and_hidden_from_its_schema(
    test_app: FastAPI,
) -> None:
    paths = test_app.openapi()["paths"]
    assert not any("invite" in path for path in paths)
    methods = {
        context.path: set(context.methods or ())
        for context in iter_route_contexts(test_app.routes)
        if context.path and "invite" in context.path
    }
    assert methods == {"/invite": {"GET", "HEAD"}, "/invite/card.jpg": {"GET", "HEAD"}}


# --- The limit -------------------------------------------------------------------------------


def test_the_invite_limit_is_per_ip_and_generous() -> None:
    limit = LIMITS["invite_preview"]
    assert (limit.max_requests, limit.window_seconds, limit.scope) == (120, 60, "ip")


def test_the_routes_count_by_calling_enforce_not_by_a_dependency(test_app: FastAPI) -> None:
    # A rate_limit() dependency would answer 429; these answer the generic preview instead.
    seen = 0
    for context in iter_route_contexts(test_app.routes):
        dependant = getattr(context, "dependant", None)
        if context.path and context.path.startswith("/invite") and dependant is not None:
            assert limits_of(dependant) == set()
            seen += 1
    assert seen == 2


class TestPastTheLimit:
    @pytest.fixture
    def test_config(self) -> AppConfig:
        return make_test_config(APP_BASE_URL=BASE, RATE_LIMIT_ENABLED=True)

    @pytest.fixture(autouse=True)
    def _one_window(self, frozen_time: FreezeTime) -> None:
        """The limit counts in fixed one-minute windows of the clock: requests that straddle a
        minute boundary start a new count, so the request past the limit was let through about
        one run in ten on a slow machine (seen 22 Dec 2026). Every hit lands in one window."""
        frozen_time(NOW)

    async def test_past_the_limit_crawlers_get_the_generic_preview_not_an_error(
        self, client: httpx.AsyncClient, court: Venue
    ) -> None:
        limit = LIMITS["invite_preview"].max_requests
        for _ in range(limit):
            response = await client.get(f"/invite?{_q(court.id)}")
            assert "Court 3" in response.text
        page = await client.get(f"/invite?{_q(court.id)}")
        assert page.status_code == 200
        assert "Court 3" not in page.text
        assert page.headers["cache-control"] == "no-store"
        picture = await client.get(f"/invite/card.jpg?{_q(court.id)}")
        assert picture.status_code == 200
        assert picture.headers["cache-control"] == "no-store"
        assert picture.content == render_generic_jpeg("sportsbooking-ahduni.web.app")

    async def test_the_page_and_the_picture_share_one_count_per_ip(
        self, client: httpx.AsyncClient, court: Venue
    ) -> None:
        limit = LIMITS["invite_preview"].max_requests
        for i in range(limit):
            path = "/invite" if i % 2 else "/invite/card.jpg"
            assert (await client.get(f"{path}?{_q(court.id)}")).status_code == 200
        page = await client.get(f"/invite?{_q(court.id)}")
        assert "Court 3" not in page.text
        assert TRANSPORT_IP  # counted by the socket peer (TRUSTED_PROXY_HOPS=0)
