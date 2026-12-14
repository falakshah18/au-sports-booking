"""``GET /terms``: the current version of the terms and conditions (#150, decision G27)."""

from fastapi import APIRouter, Response

from app.auth.dependencies import NO_STORE, CurrentUser
from app.schemas.terms import TermsResponse
from app.services.terms import current_terms

router = APIRouter(tags=["terms"])


@router.get("/terms", summary="The current terms and conditions and their version")
async def read_terms(_user: CurrentUser, response: Response) -> TermsResponse:
    """Any signed-in user (students before they accept, staff on Help); else ``401``.

    Never cached (``no-store``): the version a student reads must be the one they accept, so a
    changed version shows on the next request.
    """
    response.headers["Cache-Control"] = NO_STORE
    terms = current_terms()
    return TermsResponse(version=terms.version, rules=list(terms.rules))
