"""``GET /privacy``: the current privacy notice (21 Dec 2026). Public: the notice is readable
signed out, before anyone agrees to anything."""

from typing import Annotated

from fastapi import APIRouter, Depends, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_session
from app.auth.dependencies import NO_STORE
from app.schemas.privacy import PrivacyNotice
from app.services.admin_privacy import get_privacy

router = APIRouter(tags=["privacy"])


@router.get("/privacy", summary="The current privacy notice")
async def read_privacy(
    session: Annotated[AsyncSession, Depends(get_session)],
    response: Response,
) -> PrivacyNotice:
    """Anyone. ``body`` is the text a Super admin last published, or ``null`` (version
    ``built-in``) before the first publication, when the page shows its built-in notice. Never
    cached, so a new version shows on the next visit."""
    response.headers["Cache-Control"] = NO_STORE
    return await get_privacy(session)
