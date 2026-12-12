"""``GET /programs``: the programme list for onboarding and ID-check corrections."""

from typing import Annotated

from fastapi import APIRouter, Depends, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import CurrentUser
from app.db.session import get_session
from app.schemas.programs import ProgramOut
from app.services.programs import list_active_programs

router = APIRouter(tags=["programs"])

PROGRAMS_CACHE_CONTROL = "private, max-age=60"


@router.get("/programs", summary="Active programmes, sorted by name")
async def list_programs(
    _user: CurrentUser,
    session: Annotated[AsyncSession, Depends(get_session)],
    response: Response,
) -> list[ProgramOut]:
    """Any signed-in user (students on onboarding, ID approvers on corrections); else ``401``.

    Production has no seeded programmes: until a Super admin adds them (#67) this is ``[]``.
    """
    programs = await list_active_programs(session)
    response.headers["Cache-Control"] = PROGRAMS_CACHE_CONTROL
    return [ProgramOut.model_validate(program) for program in programs]
