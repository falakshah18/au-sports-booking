"""``POST /api/v1/internal/tick``: Cloud Scheduler wakes the worker's duties (ADR-016).

Mounted only when ``TICK_AUDIENCE`` and ``TICK_CALLER_EMAIL`` are set (production on Cloud Run).
Not part of the public API schema, never used by the SPA. The caller is checked by its bearer
token alone (``app.auth.scheduler_caller``): no cookie, ``Origin`` or CSRF token is involved, so
the CSRF middleware leaves this path alone (``MACHINE_ROUTES``).

Answers ``200`` with what the pass did (also when it was skipped as ``busy``), ``401`` without a
bearer token, ``403`` for any other caller and ``503`` when Google's certificates cannot be
fetched (Cloud Scheduler retries).
"""

from typing import Annotated

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse

from app.auth.scheduler_caller import (
    InvalidSchedulerTokenError,
    SchedulerCallerVerifier,
    SchedulerUnavailableError,
)
from app.core.errors import ERROR_STATUS, ApiError, ErrorCode
from app.worker.tick import TickRunner

TICK_PATH = "/internal/tick"

router = APIRouter(include_in_schema=False)


def get_scheduler_caller_verifier(request: Request) -> SchedulerCallerVerifier:
    """FastAPI dependency: the app's caller check (overridable in tests)."""
    verifier: SchedulerCallerVerifier = request.app.state.scheduler_caller_verifier
    return verifier


def get_tick_runner(request: Request) -> TickRunner:
    """FastAPI dependency: the app's one runner (it remembers pauses between wake-ups)."""
    runner: TickRunner = request.app.state.tick_runner
    return runner


def _error(code: ErrorCode, message: str) -> ApiError:
    return ApiError(ERROR_STATUS[code], code, message)


async def require_scheduler(
    request: Request,
    verifier: Annotated[SchedulerCallerVerifier, Depends(get_scheduler_caller_verifier)],
) -> None:
    """Let only Cloud Scheduler's service account through."""
    scheme, _, token = request.headers.get("Authorization", "").partition(" ")
    if scheme.lower() != "bearer" or not token.strip():
        raise _error(ErrorCode.UNAUTHENTICATED, "A bearer token is required.")
    try:
        await verifier.verify(token.strip())
    except InvalidSchedulerTokenError:
        raise _error(ErrorCode.FORBIDDEN, "Not allowed.") from None
    except SchedulerUnavailableError:
        raise _error(
            ErrorCode.SERVICE_UNAVAILABLE, "The caller could not be checked. Try again shortly."
        ) from None


@router.post(TICK_PATH, dependencies=[Depends(require_scheduler)])
async def tick(runner: Annotated[TickRunner, Depends(get_tick_runner)]) -> JSONResponse:
    """Run one pass of the daily jobs and the email outbox."""
    report = await runner.run()
    return JSONResponse(
        {
            "jobs_run": report.jobs_run,
            "emails_processed": report.emails_processed,
            "email_paused": report.email_paused,
            "busy": report.busy,
        },
        headers={"Cache-Control": "no-store"},
    )
