"""``GET /terms``: the current version of the terms and conditions (#150, decision G27)."""

from typing import Annotated

from fastapi import APIRouter, Depends, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_session
from app.auth.dependencies import NO_STORE, CurrentUser
from app.schemas.terms import TermsResponse
from app.services.terms import load_current_terms

router = APIRouter(tags=["terms"])


@router.get("/terms", summary="The current terms and conditions and their version")
async def read_terms(
    _user: CurrentUser,
    session: Annotated[AsyncSession, Depends(get_session)],
    response: Response,
) -> TermsResponse:
    """Any signed-in user (students before they accept, staff on Help); else ``401``.

    Never cached (``no-store``): the version a student reads must be the one they accept, so a
    changed version shows on the next request. The text is the one a Super admin last published
    (``POST /admin/terms``), else the built-in first version.
    """
    response.headers["Cache-Control"] = NO_STORE
    terms = await load_current_terms(session)
    return TermsResponse(version=terms.version, rules=list(terms.rules))
