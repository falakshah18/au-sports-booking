"""Who may wake the worker (ADR-016): only Cloud Scheduler's own service account.

``POST /api/v1/internal/tick`` is on the public Cloud Run URL (Hosting needs the service public),
so the app checks the Google-signed OIDC token Cloud Scheduler sends: Google's signature, the
audience (this service's URL), Google as issuer, and the exact, verified service-account email.
"""

from collections.abc import Mapping
from typing import Any

import pytest

from app.auth.scheduler_caller import (
    InvalidSchedulerTokenError,
    SchedulerCallerVerifier,
    SchedulerUnavailableError,
)

AUDIENCE = "https://api-abc-el.a.run.app/api/v1/internal/tick"
CALLER = "sports-scheduler@sportsbooking-ahduni.iam.gserviceaccount.com"


def claims(**overrides: Any) -> dict[str, Any]:
    base: dict[str, Any] = {
        "iss": "https://accounts.google.com",
        "aud": AUDIENCE,
        "email": CALLER,
        "email_verified": True,
    }
    base.update(overrides)
    return {k: v for k, v in base.items() if v is not None}


def verifier(result: Mapping[str, Any] | Exception) -> tuple[SchedulerCallerVerifier, list[str]]:
    seen: list[str] = []

    def check_signature(token: str, audience: str) -> Mapping[str, Any]:
        seen.append(audience)
        if isinstance(result, Exception):
            raise result
        return result

    return SchedulerCallerVerifier(AUDIENCE, CALLER, check_signature=check_signature), seen


async def test_accepts_the_scheduler_service_account() -> None:
    check, audiences = verifier(claims())
    await check.verify("token")
    assert audiences == [AUDIENCE]


async def test_accepts_the_short_issuer_form() -> None:
    check, _ = verifier(claims(iss="accounts.google.com"))
    await check.verify("token")


@pytest.mark.parametrize(
    "bad",
    [
        claims(email="someone-else@sportsbooking-ahduni.iam.gserviceaccount.com"),
        claims(email=CALLER.upper()),
        claims(email=None),
        claims(email_verified=False),
        claims(email_verified="true"),
        claims(email_verified=None),
        claims(iss="https://evil.example"),
        claims(iss=None),
        claims(aud="https://other-service.a.run.app"),
    ],
    ids=[
        "other account",
        "different case",
        "no email",
        "unverified",
        "verified as text",
        "no email_verified",
        "other issuer",
        "no issuer",
        "other audience",
    ],
)
async def test_refuses_any_other_caller(bad: dict[str, Any]) -> None:
    check, _ = verifier(bad)
    with pytest.raises(InvalidSchedulerTokenError):
        await check.verify("token")


async def test_a_bad_signature_or_expired_token_is_refused() -> None:
    check, _ = verifier(ValueError("Token expired"))
    with pytest.raises(InvalidSchedulerTokenError) as info:
        await check.verify("token")
    assert "expired" not in str(info.value).lower()  # Google's text is never passed on


async def test_google_down_is_a_server_problem_not_a_bad_token() -> None:
    from google.auth import exceptions as google_exceptions

    check, _ = verifier(google_exceptions.TransportError("certs"))  # type: ignore[no-untyped-call]
    with pytest.raises(SchedulerUnavailableError):
        await check.verify("token")


@pytest.mark.parametrize("token", ["", " ", "a" * 5000])
async def test_an_empty_or_oversized_token_is_refused_without_checking(token: str) -> None:
    check, audiences = verifier(claims())
    with pytest.raises(InvalidSchedulerTokenError):
        await check.verify(token)
    assert audiences == []


def test_google_check_creates_one_request_under_concurrent_threads(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import threading

    from google.oauth2 import id_token as google_id_token

    from app.auth import scheduler_caller as mod

    created = 0
    created_lock = threading.Lock()
    barrier = threading.Barrier(2)

    class _FakeCertsRequest:
        def __init__(self, session: Any) -> None:
            nonlocal created
            with created_lock:
                created += 1
            self.session = session

    monkeypatch.setattr(mod, "_CertsRequest", _FakeCertsRequest)
    monkeypatch.setattr(
        google_id_token,
        "verify_token",
        lambda token, request, audience, clock_skew_in_seconds: claims(),
    )

    caller = SchedulerCallerVerifier(AUDIENCE, CALLER)
    results: list[Mapping[str, Any]] = []

    def _run() -> None:
        barrier.wait()
        results.append(caller._google_check("tok", AUDIENCE))

    t1 = threading.Thread(target=_run)
    t2 = threading.Thread(target=_run)
    t1.start()
    t2.start()
    t1.join(timeout=2)
    t2.join(timeout=2)
    assert len(results) == 2
    assert created == 1
