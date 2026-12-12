"""Response schema for ``GET /programs`` (api-design.md)."""

from pydantic import BaseModel, ConfigDict


class ProgramOut(BaseModel):
    """One programme in the onboarding dropdown: only what the frontend needs."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    duration_years: int
