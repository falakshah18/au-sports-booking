"""``GET /terms`` response body: the current version of the terms and conditions (#150, G27)."""

from pydantic import BaseModel, ConfigDict

__all__ = ["TermsResponse"]


class TermsResponse(BaseModel):
    """The text a student accepts at registration and at every renewal, and its version.

    ``rules`` are plain sentences, shown as a list (never HTML). The terms page adds the link to
    the privacy notice (#103). A student accepts by sending ``terms_accepted=true`` with
    ``terms_version = version`` to ``POST /me/onboarding``.
    """

    model_config = ConfigDict(extra="forbid")

    version: str
    rules: list[str]
