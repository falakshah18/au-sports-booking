"""App-level rate limits (security.md "Rate limiting", #30), counted in PostgreSQL.

Fixed windows in the UNLOGGED ``rate_limit_counters`` table, so every Uvicorn worker shares the
counts without Redis. A refused request still counts. Attach a limit to a route with
``dependencies=[Depends(rate_limit("booking_create", requires=<the route's role check>))]``:
the counter is touched only once that check admitted the caller, so a signed-out caller, a
student on a staff route or a staff member on a student route never burns anyone's count. The
signed-in limits are keyed by user id (decision H9), never by IP, because students share one
campus IP. Sign-in calls ``enforce`` itself: per email once the token is verified, per IP only
for refused attempts.

A counter that cannot be written fails the request (``500``, fail closed): the counters live in
the same PostgreSQL as the bookings, so a request that cannot count could not book either.
"""

import hashlib
import logging
import random
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Annotated, Any, Final, Literal

from fastapi import Depends, Request, Response
from sqlalchemy import delete, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_app_config, get_session
from app.auth.dependencies import NO_STORE, get_current_user
from app.core.client_ip import forwarded_entries, trusted_client_ip
from app.core.config import AppConfig
from app.core.errors import ApiError, ErrorCode
from app.core.time import now_utc
from app.models.rate_limit_counter import RateLimitCounter
from app.models.user import User

logger = logging.getLogger(__name__)

RATE_LIMITED_MESSAGE: Final = "Too many tries. Please wait a few seconds and try again."
_CLEANUP_ONE_IN: Final = 100

LimitDependency = Callable[..., Awaitable[None]]
UserGate = Callable[..., Awaitable[User]]
"""A dependency that admits the caller and resolves to them (``get_current_user``,
``require_roles(...)`` or ``require_permission(...)``)."""


@dataclass(frozen=True)
class Limit:
    """``max_requests`` per fixed window of ``window_seconds``, counted per ``scope``."""

    max_requests: int
    window_seconds: int
    scope: Literal["ip", "email", "user", "booking_id"]


# The one place the limits are defined (#30's table, decision G38). ``auth_google_*`` are
# enforced by the sign-in handler; the rest are route dependencies made by ``rate_limit``.
LIMITS: Final[dict[str, Limit]] = {
    # Refused sign-ins per IP. Campus Wi-Fi puts many students behind one IP, so a valid AU
    # token is never refused by it; adjust once AU IT confirms the network (#106).
    "auth_google_ip": Limit(300, 5 * 60, "ip"),
    "auth_google_email": Limit(10, 10 * 60, "email"),  # SHA-256 of the verified email
    "onboarding_upload": Limit(10, 60 * 60, "user"),
    # POST /me/terms: one acceptance per application is all a student ever needs.
    "terms_accept": Limit(10, 60 * 60, "user"),
    "booking_create": Limit(10, 60, "user"),
    "booking_cancel": Limit(10, 60, "user"),
    "staff_override": Limit(60, 60, "user"),
    "staff_override_booking": Limit(10, 60, "booking_id"),
    "staff_manual_booking": Limit(60, 60, "user"),
    # Link previews of Invite friends links (GET /invite, /invite/card.jpg; ADR-018), per IP:
    # chat apps fetch from a few shared addresses, so it is generous. Enforced by the routes,
    # which answer the generic preview past it.
    "invite_preview": Limit(120, 60, "ip"),
}

# Which limit each dependency made by ``rate_limit`` counts (read by ``limits_of``).
_DEPENDENCY_LIMITS: Final[dict[LimitDependency, str]] = {}


class RateLimitedError(ApiError):
    """``429 RATE_LIMITED`` with ``Retry-After`` (seconds to the end of the window).

    ``Cache-Control: no-store``, like nginx's own JSON 429 body.
    """

    def __init__(self, retry_after: int) -> None:
        super().__init__(429, ErrorCode.RATE_LIMITED, RATE_LIMITED_MESSAGE)
        self.retry_after = retry_after

    def apply_to_response(self, response: Response) -> None:
        response.headers["Retry-After"] = str(self.retry_after)
        response.headers["Cache-Control"] = NO_STORE


def email_key(email: str) -> str:
    """The counter key for an email: its SHA-256, never the address."""
    return hashlib.sha256(email.strip().lower().encode("utf-8", "surrogatepass")).hexdigest()


def client_ip(request: Request, config: AppConfig) -> str:
    """The client address used as a rate-limit key (and logged; ``app.core.client_ip``).

    ``TRUSTED_PROXY_HOPS=0`` (nginx, Docker Compose): the socket peer, which is the real client
    (Uvicorn ``--proxy-headers``; nginx overwrites ``X-Forwarded-For`` and is the only thing
    that can reach the api port). ``n > 0`` (Firebase Hosting to Cloud Run, #296): with exactly
    ``n`` entries (the request came through every trusted proxy) the left-most; with any other
    count (a direct call to ``run.app``) the right-most, which Cloud Run's front end wrote. An
    entry that is not a plain IP address is never used.

    Every key is one client's address: there is deliberately no counter shared by everyone behind
    Hosting (Hosting's egress address), which a handful of addresses could fill to lock every
    user out. The cost is the residual in ``app.core.client_ip``: a direct caller who writes
    exactly one entry still picks its key.
    """
    peer = request.client.host if request.client else None
    entries = forwarded_entries(request.headers.getlist("x-forwarded-for"))
    return trusted_client_ip(entries, peer, config.TRUSTED_PROXY_HOPS) or "unknown"


async def enforce(
    session: AsyncSession,
    config: AppConfig,
    name: str,
    key: str,
    *,
    key_type: str,
    user_id: object | None = None,
) -> datetime | None:
    """Count one hit on limit ``name`` for ``key``; raise ``RateLimitedError`` past the limit.

    Commits the count (so a refused request stays counted); call it before any other write on
    ``session``. A database error propagates (fail closed). Returns the counter's ``window_start``
    (or ``None`` when limits are disabled) so server-capacity ``503`` refusals can refund the
    exact window they incremented.
    """
    if not config.RATE_LIMIT_ENABLED:
        return None
    limit = LIMITS[name]
    now = now_utc()
    epoch = int(now.timestamp())
    start_epoch = epoch - epoch % limit.window_seconds
    window_start = datetime.fromtimestamp(start_epoch, tz=UTC)
    stmt = insert(RateLimitCounter).values(key=f"{name}:{key}", window_start=window_start, count=1)
    count = await session.scalar(
        stmt.on_conflict_do_update(
            index_elements=["key", "window_start"],
            set_={"count": RateLimitCounter.count + 1},
        ).returning(RateLimitCounter.count)
    )
    if random.randrange(_CLEANUP_ONE_IN) == 0:  # noqa: S311 (sampling, not security)
        longest = max(item.window_seconds for item in LIMITS.values())
        await session.execute(
            delete(RateLimitCounter).where(
                RateLimitCounter.window_start < now - timedelta(seconds=2 * longest)
            )
        )
    await session.commit()
    if count is not None and count > limit.max_requests:
        logger.info(
            "Rate limited",
            extra={
                "limit": name,
                "key_type": key_type,
                "user_id": str(user_id) if user_id else None,
            },
        )
        raise RateLimitedError(start_epoch + limit.window_seconds - epoch)
    return window_start


async def refund_request_hit(
    request: Request,
    session: AsyncSession,
    config: AppConfig,
    name: str,
    key: str,
) -> None:
    """Refund the counter hit that ``rate_limit(name)`` recorded on ``request``, if any.

    Used when a server-capacity ``503`` refuses a request before doing work, so students keep
    their retry budget. Uses the exact ``window_start`` stored by ``enforce`` (never recomputes
    ``now`` across a window boundary), is idempotent per request (``pop``), and decrements
    atomically with ``count > 0``. A database failure during refund is logged and ignored so the
    caller still receives the clean ``503`` instead of a ``500``.
    """
    if not config.RATE_LIMIT_ENABLED:
        return
    windows: dict[tuple[str, str], datetime] | None = getattr(
        request.state, "rate_limit_windows", None
    )
    if not windows:
        return
    window_start = windows.pop((name, key), None)
    if window_start is None:
        return
    try:
        await session.execute(
            update(RateLimitCounter)
            .where(
                RateLimitCounter.key == f"{name}:{key}",
                RateLimitCounter.window_start == window_start,
                RateLimitCounter.count > 0,
            )
            .values(count=RateLimitCounter.count - 1)
        )
        await session.commit()
    except SQLAlchemyError:
        await session.rollback()
        logger.warning(
            "Could not refund rate-limit hit after 503",
            extra={"limit": name},
            exc_info=True,
        )


def rate_limit(name: str, *, requires: UserGate = get_current_user) -> LimitDependency:
    """Dependency factory for the named limit: per IP, per signed-in user or per booking id.

    ``requires`` is the route's own admission check (default: any signed-in user); it runs
    first, whatever the order of the route's dependencies, and only an admitted caller is
    counted. Pass the same ``require_roles(...)`` / ``require_permission(...)`` object the route
    uses, so FastAPI runs it once. The per-booking key is the canonical UUID, so other spellings
    of one id (upper case, no hyphens) share its count; a path id that is not a UUID is not
    counted (the route answers ``422``).
    """
    scope = LIMITS[name].scope
    if scope == "email":
        raise ValueError(f"{name} needs the verified email: the sign-in handler enforces it")

    async def by_ip(
        request: Request,
        session: Annotated[AsyncSession, Depends(get_session)],
        config: Annotated[AppConfig, Depends(get_app_config)],
    ) -> None:
        await enforce(session, config, name, client_ip(request, config), key_type="ip")

    async def by_user(
        request: Request,
        user: Annotated[User, Depends(requires)],
        session: Annotated[AsyncSession, Depends(get_session)],
        config: Annotated[AppConfig, Depends(get_app_config)],
    ) -> None:
        key = str(user.id)
        window_start = await enforce(session, config, name, key, key_type="user", user_id=user.id)
        if window_start is not None:
            windows: dict[tuple[str, str], datetime] = getattr(
                request.state, "rate_limit_windows", {}
            )
            windows[(name, key)] = window_start
            request.state.rate_limit_windows = windows

    async def by_booking_id(
        request: Request,
        user: Annotated[User, Depends(requires)],
        session: Annotated[AsyncSession, Depends(get_session)],
        config: Annotated[AppConfig, Depends(get_app_config)],
    ) -> None:
        try:
            booking_id = uuid.UUID(str(request.path_params["booking_id"]))
        except ValueError:
            return
        await enforce(
            session, config, name, str(booking_id), key_type="booking_id", user_id=user.id
        )

    by_scope: dict[str, LimitDependency] = {
        "ip": by_ip,
        "user": by_user,
        "booking_id": by_booking_id,
    }
    dependency = by_scope[scope]
    _DEPENDENCY_LIMITS[dependency] = name
    return dependency


def limits_of(dependant: Any) -> set[str]:
    """The names of every limit in a FastAPI ``Dependant``'s dependency tree."""
    found: set[str] = set()
    stack = [dependant]
    while stack:
        current = stack.pop()
        name = next((n for dep, n in _DEPENDENCY_LIMITS.items() if dep is current.call), None)
        if name is not None:
            found.add(name)
        stack.extend(current.dependencies)
    return found
