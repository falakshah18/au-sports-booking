"""App-level rate limits (security.md "Rate limiting", #30), counted in PostgreSQL.

Fixed windows in the UNLOGGED ``rate_limit_counters`` table, so every Uvicorn worker shares the
counts without Redis. A refused request still counts. Attach a limit to a route with
``dependencies=[Depends(rate_limit("booking_create"))]``; sign-in also calls ``enforce`` itself
for the email limit, which needs the verified email.
"""

import hashlib
import logging
import random
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Annotated, Final, Literal

from fastapi import Depends, Request, Response
from sqlalchemy import delete
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_app_config, get_session
from app.auth.dependencies import get_current_user
from app.core.config import AppConfig
from app.core.errors import ApiError, ErrorCode
from app.core.time import now_utc
from app.models.rate_limit_counter import RateLimitCounter
from app.models.user import User

logger = logging.getLogger(__name__)

RATE_LIMITED_MESSAGE: Final = "Too many tries. Please wait a few seconds and try again."
_CLEANUP_ONE_IN: Final = 100


@dataclass(frozen=True)
class Limit:
    """``max_requests`` per fixed window of ``window_seconds``, counted per ``scope``."""

    max_requests: int
    window_seconds: int
    scope: Literal["ip", "user", "booking_id"]


# The one place the limits are defined. ``auth_google_email`` is keyed by the email hash and is
# checked by the sign-in handler. ``staff_override_booking`` reads the ``booking_id`` path param.
LIMITS: Final[dict[str, Limit]] = {
    # Campus Wi-Fi can put many students behind one IP; adjust once AU IT confirms (#106).
    "auth_google_ip": Limit(300, 5 * 60, "ip"),
    "auth_google_email": Limit(10, 10 * 60, "ip"),  # scope unused: the key is the email hash
    "onboarding_upload": Limit(10, 60 * 60, "user"),
    "booking_create": Limit(10, 60, "user"),
    "booking_cancel": Limit(10, 60, "user"),
    "staff_override": Limit(60, 60, "user"),
    "staff_override_booking": Limit(10, 60, "booking_id"),
}


class RateLimitedError(ApiError):
    """``429 RATE_LIMITED`` with ``Retry-After`` (seconds to the end of the window)."""

    def __init__(self, retry_after: int) -> None:
        super().__init__(429, ErrorCode.RATE_LIMITED, RATE_LIMITED_MESSAGE)
        self.retry_after = retry_after

    def apply_to_response(self, response: Response) -> None:
        response.headers["Retry-After"] = str(self.retry_after)


def email_key(email: str) -> str:
    """The counter key for an email: its SHA-256, never the address."""
    return hashlib.sha256(email.strip().lower().encode("utf-8", "surrogatepass")).hexdigest()


def client_ip(request: Request) -> str:
    """The real client from nginx's ``X-Forwarded-For`` (Uvicorn ``--proxy-headers``)."""
    return request.client.host if request.client else "unknown"


async def enforce(
    session: AsyncSession,
    config: AppConfig,
    name: str,
    key: str,
    *,
    key_type: str,
    user_id: object | None = None,
) -> None:
    """Count one hit on limit ``name`` for ``key``; raise ``RateLimitedError`` past the limit.

    Commits the count (so a refused request stays counted); call it before any other write on
    ``session``.
    """
    if not config.RATE_LIMIT_ENABLED:
        return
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


def rate_limit(name: str) -> Callable[..., Awaitable[None]]:
    """Dependency factory for the named limit; keyed by IP, signed-in user or booking id."""
    scope = LIMITS[name].scope

    async def by_ip(
        request: Request,
        session: Annotated[AsyncSession, Depends(get_session)],
        config: Annotated[AppConfig, Depends(get_app_config)],
    ) -> None:
        await enforce(session, config, name, client_ip(request), key_type="ip")

    async def by_user(
        user: Annotated[User, Depends(get_current_user)],
        session: Annotated[AsyncSession, Depends(get_session)],
        config: Annotated[AppConfig, Depends(get_app_config)],
    ) -> None:
        await enforce(session, config, name, str(user.id), key_type="user", user_id=user.id)

    async def by_booking_id(
        request: Request,
        session: Annotated[AsyncSession, Depends(get_session)],
        config: Annotated[AppConfig, Depends(get_app_config)],
    ) -> None:
        booking_id = str(request.path_params["booking_id"])
        await enforce(session, config, name, booking_id, key_type="booking_id")

    if scope == "ip":
        return by_ip
    return by_user if scope == "user" else by_booking_id
