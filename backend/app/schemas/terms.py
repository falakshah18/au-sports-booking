"""``GET /terms`` response body: the current version of the terms and conditions (#150, G27)."""

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from app.services.terms import TERMS_VERSION_MAX_LENGTH

__all__ = ["AcceptTermsRequest", "TermsResponse"]


class TermsResponse(BaseModel):
    """The text a student accepts at registration and at every renewal, and its version.

    ``rules`` are plain sentences, shown as a list (never HTML). The terms page adds the link to
    the privacy notice (#103). A student accepts by sending ``terms_accepted=true`` with
    ``terms_version = version`` to ``POST /me/onboarding`` (with their photos) or, on its own, to
    ``POST /me/terms`` (the rules gate, e.g. after a renewal at the desk, decision R6).
    """

    model_config = ConfigDict(extra="forbid")

    version: str
    rules: list[str]


class AcceptTermsRequest(BaseModel):
    """Body of ``POST /me/terms``: the student ticked "I have read and agree" (#150, R6).

    ``terms_accepted`` must be the JSON value ``true`` and ``terms_version`` the version the
    student was shown (``GET /terms``); anything else is ``422 VALIDATION_ERROR``. A version that
    is not the current one is ``400 INVALID_ONBOARDING`` (the service checks it).
    """

    model_config = ConfigDict(extra="forbid")

    terms_accepted: Annotated[Literal[True], Field(strict=True)]
    terms_version: Annotated[
        str, StringConstraints(strict=True, min_length=1, max_length=TERMS_VERSION_MAX_LENGTH)
    ]
