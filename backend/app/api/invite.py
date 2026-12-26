"""Link previews for Invite friends links: ``GET /invite`` and ``GET /invite/card.jpg`` (ADR-018).

Outside ``/api/v1`` on purpose: the address a student shares must read as the app's own
(``https://<app>/invite?venue=…&start=…``), and Firebase Hosting and nginx send ``/invite`` here
instead of to the SPA. Both routes are public (link crawlers have no cookie), hidden from the
OpenAPI schema (the SPA never calls them), answer ``HEAD`` too (some crawlers check first), and
never fail on what the link says: a link that names no real slot gets the generic preview.

What they reveal is only what the link itself says (sport, court, place, time); see
``app.services.invite_preview``. Both count against ``invite_preview`` per client IP. Past the
limit they answer the generic preview, not ``429``: Hosting keeps answers for the time its header
block says, and a refusal kept under someone's link would break its preview for everyone.
"""

from collections.abc import Hashable
from datetime import datetime
from typing import Annotated, Final

import anyio
import anyio.to_thread
from fastapi import APIRouter, Depends, Query, Request, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_app_config, get_now, get_session
from app.core.config import AppConfig
from app.core.rate_limit import RateLimitedError, client_ip, enforce
from app.services.invite_card import KeptPictures, render_generic_jpeg, render_invite_jpeg
from app.services.invite_preview import (
    CARD_PATH,
    INVITE_PATH,
    InviteSlot,
    card_for,
    find_invite_slot,
    invite_page_html,
    parse_start,
    parse_venue,
    public_host,
)

router = APIRouter(tags=["invite"], include_in_schema=False)

PAGE_CACHE: Final = "public, max-age=3600"
CARD_CACHE: Final = "public, max-age=86400"
NO_STORE: Final = "no-store"
# One picture is drawn at a time (``invite_card._DRAW_LOCK``), so one thread is enough. Without
# its own limit a burst of requests parks the shared worker pool behind that lock, and every
# ``def`` dependency of every other request waits for it. Kept pictures skip the wait.
_DRAWING: Final = anyio.CapacityLimiter(1)
PAGE_CSP: Final = "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"

# Query values are read as plain strings and checked by the service: FastAPI's own validation
# would answer 422 JSON to a crawler.
VenueParam = Annotated[str | None, Query(alias="venue")]
StartParam = Annotated[str | None, Query(alias="start")]


async def _slot_for(
    request: Request,
    session: AsyncSession,
    config: AppConfig,
    now: datetime,
    venue: str | None,
    start: str | None,
) -> tuple[InviteSlot | None, bool]:
    """The slot the link names (or None) and whether the caller is within the limit."""
    try:
        await enforce(session, config, "invite_preview", client_ip(request, config), key_type="ip")
    except RateLimitedError:
        return None, False
    slot = await find_invite_slot(session, parse_venue(venue), parse_start(start), now.date())
    return slot, True


async def _picture[K: Hashable](pictures: KeptPictures[K], key: K) -> bytes:
    """A kept picture at once; a new one waits its turn on the drawing thread."""
    picture = pictures.peek(key)
    if picture is None:
        picture = await anyio.to_thread.run_sync(pictures, key, limiter=_DRAWING)
    return picture


@router.api_route(INVITE_PATH, methods=["GET", "HEAD"])
async def invite_page(
    request: Request,
    session: Annotated[AsyncSession, Depends(get_session)],
    config: Annotated[AppConfig, Depends(get_app_config)],
    now: Annotated[datetime, Depends(get_now)],
    venue: VenueParam = None,
    start: StartParam = None,
) -> Response:
    """The preview page: ``og:`` tags for crawlers, a meta refresh to ``/book`` for people."""
    slot, within_limit = await _slot_for(request, session, config, now, venue, start)
    body = invite_page_html(slot, config.APP_BASE_URL)
    return Response(
        content=body,
        media_type="text/html; charset=utf-8",
        headers={
            "Cache-Control": PAGE_CACHE if within_limit else NO_STORE,
            "Content-Security-Policy": PAGE_CSP,
        },
    )


@router.api_route(CARD_PATH, methods=["GET", "HEAD"])
async def invite_card(
    request: Request,
    session: Annotated[AsyncSession, Depends(get_session)],
    config: Annotated[AppConfig, Depends(get_app_config)],
    now: Annotated[datetime, Depends(get_now)],
    venue: VenueParam = None,
    start: StartParam = None,
) -> Response:
    """The 1200 x 630 picture (JPEG, under 300 KB), drawn in a worker thread and kept in memory."""
    slot, within_limit = await _slot_for(request, session, config, now, venue, start)
    # End the read-only transaction before drawing, so the connection goes back to the pool.
    await session.commit()
    if slot is None:
        picture = await _picture(render_generic_jpeg, public_host(config.APP_BASE_URL))
    else:
        picture = await _picture(render_invite_jpeg, card_for(slot, config.APP_BASE_URL))
    return Response(
        content=picture,
        media_type="image/jpeg",
        headers={
            "Cache-Control": CARD_CACHE if within_limit else NO_STORE,
            # Chat apps and their web clients load it from another origin.
            "Cross-Origin-Resource-Policy": "cross-origin",
        },
    )
