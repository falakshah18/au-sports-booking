"""``POST /auth/google`` request body (api-design.md "Health & Auth").

The response is ``MeResponse`` (``app/schemas/me.py``). The frontend sends this body from
``signInWithGoogle`` in ``frontend/src/lib/api/endpoints.ts``.
"""

from pydantic import BaseModel, ConfigDict, Field

__all__ = ["ID_TOKEN_MAX_LENGTH", "GoogleSignInRequest"]

# Google ID tokens are about 1-1.5 KB; anything far longer is refused before it is parsed.
ID_TOKEN_MAX_LENGTH = 4096


class GoogleSignInRequest(BaseModel):
    """The Google ID token (JWT) from Google Identity Services.

    GIS calls it ``credential``; the frontend sends it as ``id_token``.
    """

    model_config = ConfigDict(extra="forbid")

    id_token: str = Field(min_length=1, max_length=ID_TOKEN_MAX_LENGTH)
