"""Which Google accounts may sign in and keep a session (auth.md, ADR-017).

Everyone signs in with a verified ``@ahduni.edu.in`` Google account (the email's domain and the
``hd`` claim). The one exception (product owner, 19 Dec 2026): an address listed in the
deploy-time ``SUPER_ADMIN_EMAILS`` setting may be a personal ``@gmail.com`` account, and it is
then only ever a Super admin. Only ``gmail.com``: Google is authoritative for those addresses, so
``email_verified`` proves the person owns the mailbox; for other domains it does not (Google's
"Authenticate with a backend server" guidance on ``email``, ``email_verified`` and ``hd``).

The list is read from the deployment, never from the database: Staff & roles and the
``grant-super-admin`` CLI still accept only ``@ahduni.edu.in`` addresses.

Pure functions, no database or settings access, so ``app.auth.dependencies`` (every request),
``app.services.auth`` (sign-in) and ``app.services.staff`` share one definition.
"""

from collections.abc import Collection
from typing import Final

from app.models.enums import Role

__all__ = [
    "AU_EMAIL_DOMAIN",
    "PERSONAL_ACCOUNT_BOOKING_MESSAGE",
    "PERSONAL_EMAIL_DOMAIN",
    "is_au_account",
    "is_au_email",
    "is_listed_personal_account",
    "may_book_as_staff",
    "session_account_allowed",
]

AU_EMAIL_DOMAIN: Final = "ahduni.edu.in"
# The only domain a personal Super admin address may use (see the module docstring).
PERSONAL_EMAIL_DOMAIN: Final = "gmail.com"

PERSONAL_ACCOUNT_BOOKING_MESSAGE: Final = (
    "Please sign in with your @ahduni.edu.in account to book courts."
)


def _well_formed(email: str) -> bool:
    """Exactly one ``@``, a non-empty local part, only printable ASCII and no whitespace.

    AU Workspace and Gmail usernames are ASCII; anything else (a Kelvin sign that lowercases to
    ``k``, a zero-width or control character, a lone surrogate) is refused, so it can never be
    folded onto another person's address.
    """
    return (
        email.count("@") == 1
        and email.isascii()
        and email.isprintable()
        and not any(char.isspace() for char in email)
        and bool(email.partition("@")[0])
    )


def is_au_account(email: str, hosted_domain: str | None) -> bool:
    """True only for ``<local>@ahduni.edu.in`` (any case) with ``hd`` exactly ``ahduni.edu.in``.

    The email needs exactly one ``@``, a non-empty local part, only printable ASCII and no
    whitespace anywhere, and the domain ``ahduni.edu.in`` once lowercased. AU Workspace usernames
    are ASCII; anything else (for example the Kelvin sign, which lowercases to ``k``, so it would
    sign in to another person's row) is refused.
    ``x@ahduni.edu.in.evil.com``, ``x@sub.ahduni.edu.in``, ``x@evil.com@ahduni.edu.in``,
    ``" x@ahduni.edu.in"``, a NUL, control, zero-width or lone-surrogate character (PostgreSQL
    cannot store some of them), a missing or different ``hd`` and an empty local part all fail.
    """
    if not _well_formed(email):
        return False
    domain = email.partition("@")[2]
    return domain.lower() == AU_EMAIL_DOMAIN and hosted_domain == AU_EMAIL_DOMAIN


def is_listed_personal_account(
    email: str, hosted_domain: str | None, super_admin_emails: Collection[str]
) -> bool:
    """True for a personal ``@gmail.com`` account listed in ``SUPER_ADMIN_EMAILS``.

    Same character rules as ``is_au_account``; no ``hd`` claim (a Gmail account never has one);
    the domain is exactly ``gmail.com`` once lowercased; and the address, stripped and
    lowercased exactly as ``SUPER_ADMIN_EMAILS`` is parsed, is in the list. ``email_verified`` is
    checked by the caller first, as for every sign-in.
    """
    if not _well_formed(email) or hosted_domain is not None:
        return False
    normalized = email.lower()
    return (
        normalized.partition("@")[2] == PERSONAL_EMAIL_DOMAIN and normalized in super_admin_emails
    )


def is_au_email(email: str) -> bool:
    """Whether a stored (lowercase) ``users.email`` is an ``@ahduni.edu.in`` address."""
    local, at, domain = email.partition("@")
    return bool(local) and bool(at) and domain == AU_EMAIL_DOMAIN


def session_account_allowed(email: str, role: Role, super_admin_emails: Collection[str]) -> bool:
    """Whether the account behind a session may still use it (``get_current_user``).

    Every ``@ahduni.edu.in`` row may. Any other row may only while it is a Super admin **and** its
    address is still in ``SUPER_ADMIN_EMAILS``: taking it out of the list (a new deployment) or
    removing it on Staff & roles ends its sessions at their next request.
    """
    if is_au_email(email):
        return True
    return role == Role.SUPER_ADMIN and email in super_admin_emails


def may_book_as_staff(email: str) -> bool:
    """Staff book courts for themselves only with an ``@ahduni.edu.in`` account (ADR-017).

    A personal-account Super admin manages the app but does not play on AU courts.
    """
    return is_au_email(email)
