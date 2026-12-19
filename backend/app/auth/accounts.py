"""Which Google accounts may sign in and keep a session (auth.md, ADR-017).

Everyone signs in with a verified ``@ahduni.edu.in`` Google account (the email's domain and the
``hd`` claim). The one exception (product owner, 19 Dec 2026): an address listed in the
deploy-time ``SUPER_ADMIN_EMAILS`` setting may be a personal account on a domain in
``SUPER_ADMIN_PERSONAL_DOMAINS`` (default ``gmail.com``; open item 37, 19 Dec 2026: another
domain is added in the deploy settings, not in code), and it is then only ever a Super admin.
Google is authoritative for ``gmail.com`` addresses, so ``email_verified`` proves the person
owns the mailbox; for other domains it is weaker (Google's "Authenticate with a backend server"
guidance on ``email``, ``email_verified`` and ``hd``), which is why the default lists only
``gmail.com`` and each address must still be listed one by one.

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
    "DEFAULT_PERSONAL_DOMAINS",
    "PERSONAL_ACCOUNT_BOOKING_MESSAGE",
    "is_au_account",
    "is_au_email",
    "is_listed_personal_account",
    "may_book_as_staff",
    "session_account_allowed",
]

AU_EMAIL_DOMAIN: Final = "ahduni.edu.in"
# SUPER_ADMIN_PERSONAL_DOMAINS when it is not set (see the module docstring).
DEFAULT_PERSONAL_DOMAINS: Final = ("gmail.com",)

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


def _personal_domain_allowed(domain: str, personal_domains: Collection[str]) -> bool:
    """``domain`` (lowercase) is in ``SUPER_ADMIN_PERSONAL_DOMAINS`` and is not AU's own."""
    return domain != AU_EMAIL_DOMAIN and domain in personal_domains


def is_listed_personal_account(
    email: str,
    hosted_domain: str | None,
    super_admin_emails: Collection[str],
    personal_domains: Collection[str] = DEFAULT_PERSONAL_DOMAINS,
) -> bool:
    """True for a personal account listed in ``SUPER_ADMIN_EMAILS``.

    Same character rules as ``is_au_account``; no ``hd`` claim (a consumer Google account never
    has one); the domain, lowercased, is exactly one of ``personal_domains``
    (``SUPER_ADMIN_PERSONAL_DOMAINS``, never ``ahduni.edu.in``); and the address, lowercased
    exactly as ``SUPER_ADMIN_EMAILS`` is parsed, is in the list. ``email_verified`` is checked by
    the caller first, as for every sign-in.
    """
    if not _well_formed(email) or hosted_domain is not None:
        return False
    normalized = email.lower()
    return (
        _personal_domain_allowed(normalized.partition("@")[2], personal_domains)
        and normalized in super_admin_emails
    )


def is_au_email(email: str) -> bool:
    """Whether a stored (lowercase) ``users.email`` is an ``@ahduni.edu.in`` address."""
    local, at, domain = email.partition("@")
    return bool(local) and bool(at) and domain == AU_EMAIL_DOMAIN


def session_account_allowed(
    email: str,
    role: Role,
    super_admin_emails: Collection[str],
    personal_domains: Collection[str] = DEFAULT_PERSONAL_DOMAINS,
) -> bool:
    """Whether the account behind a session may still use it (``get_current_user``).

    Every ``@ahduni.edu.in`` row may. Any other row may only while it is a Super admin, its
    address is still in ``SUPER_ADMIN_EMAILS`` **and** its domain is still in
    ``SUPER_ADMIN_PERSONAL_DOMAINS``: taking it out of either (a new deployment) or removing it on
    Staff & roles ends its sessions at their next request.
    """
    if is_au_email(email):
        return True
    return (
        role == Role.SUPER_ADMIN
        and email in super_admin_emails
        and _personal_domain_allowed(email.partition("@")[2], personal_domains)
    )


def may_book_as_staff(email: str) -> bool:
    """Staff book courts for themselves only with an ``@ahduni.edu.in`` account (ADR-017).

    A personal-account Super admin manages the app but does not play on AU courts.
    """
    return is_au_email(email)
