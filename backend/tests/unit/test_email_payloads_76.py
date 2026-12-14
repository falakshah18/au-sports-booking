"""The ID decision payloads are checked when queued, and built in one place (#76).

``enqueue_email`` validates ``VERIFICATION_APPROVED`` and ``VERIFICATION_REVOKED`` payloads so a
wrong call site fails in tests; ``enqueue_verification_approved`` and
``enqueue_verification_revoked`` (``app.services.notifications``) are the only builders.
"""

import uuid
from datetime import date
from typing import Any, cast

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.email_outbox import EmailOutbox
from app.models.enums import EmailTemplate, RejectionCode, Role, VerificationStatus
from app.models.user import User
from app.repositories.email_outbox import enqueue_email
from app.services.notifications import (
    REJECTED_PATH,
    REUPLOAD_PATH,
    enqueue_verification_approved,
    enqueue_verification_revoked,
)

SENSITIVE = "Secret Person"


class _StubSession:
    def __init__(self) -> None:
        self.added: list[object] = []
        self.flushes = 0

    def add(self, instance: object) -> None:
        self.added.append(instance)

    async def flush(self) -> None:
        self.flushes += 1


def _session(stub: _StubSession) -> AsyncSession:
    return cast(AsyncSession, stub)


def _student(**fields: Any) -> User:
    values: dict[str, Any] = {
        "id": uuid.uuid4(),
        "email": "asha.r@ahduni.edu.in",
        "full_name": "Asha Rao",
        "role": Role.STUDENT,
        "verification_status": VerificationStatus.PENDING,
    }
    values.update(fields)
    return User(**values)


@pytest.mark.parametrize(
    ("template", "payload"),
    [
        (EmailTemplate.VERIFICATION_APPROVED, {"verified_until": "2027-06-30"}),
        (EmailTemplate.VERIFICATION_APPROVED, {"full_name": SENSITIVE}),
        (EmailTemplate.VERIFICATION_APPROVED, {}),
        (
            EmailTemplate.VERIFICATION_APPROVED,
            {"full_name": SENSITIVE, "verified_until": "2027-06-30", "email": "x@y.z"},
        ),
        (
            EmailTemplate.VERIFICATION_REVOKED,
            {"reason": "Retake it.", "reason_code": "OTHER", "reupload_path": "/onboarding/photos"},
        ),
        (
            EmailTemplate.VERIFICATION_REVOKED,
            {
                "full_name": SENSITIVE,
                "reason": "  ​ ",
                "reason_code": "OTHER",
                "reupload_path": "/onboarding/photos",
            },
        ),
        (
            EmailTemplate.VERIFICATION_REVOKED,
            {
                "full_name": SENSITIVE,
                "reason": "Retake it.",
                "reason_code": "OTHER",
                "reupload_path": "/onboarding/photos",
                "allow_reupload": "false",
            },
        ),
    ],
)
async def test_enqueue_refuses_a_bad_id_decision_payload_without_echoing_it(
    template: EmailTemplate, payload: dict[str, object]
) -> None:
    stub = _StubSession()
    with pytest.raises(ValueError, match=f"Invalid payload for {template.value}") as caught:
        await enqueue_email(
            _session(stub), to_email="asha.r@ahduni.edu.in", template=template, payload=payload
        )
    assert SENSITIVE not in str(caught.value)
    assert stub.added == [] and stub.flushes == 0


async def test_the_approved_email_is_built_from_the_student() -> None:
    stub = _StubSession()
    student = _student(full_name=None)

    email = await enqueue_verification_approved(_session(stub), student, date(2027, 6, 30))

    assert stub.added == [email] and stub.flushes == 1
    assert isinstance(email, EmailOutbox)
    assert email.to_email == "asha.r@ahduni.edu.in"
    assert email.template is EmailTemplate.VERIFICATION_APPROVED
    assert email.payload == {"full_name": None, "verified_until": "2027-06-30"}


@pytest.mark.parametrize(
    ("kind", "allow", "stored_allow"),
    [
        ("id_rejected", None, True),
        ("id_rejected", False, False),
        ("access_revoked", None, False),
        ("access_revoked", True, True),
    ],
)
async def test_the_revoked_email_freezes_the_decision(
    kind: str, allow: bool | None, stored_allow: bool
) -> None:
    stub = _StubSession()

    email = await enqueue_verification_revoked(
        _session(stub),
        _student(),
        reason="The photo is too dark to read.",
        reason_code=RejectionCode.PHOTO_UNCLEAR,
        kind=kind,  # type: ignore[arg-type]
        allow_reupload=allow,
    )

    assert email.template is EmailTemplate.VERIFICATION_REVOKED
    assert email.payload == {
        "full_name": "Asha Rao",
        "reason": "The photo is too dark to read.",
        "reason_code": "PHOTO_UNCLEAR",
        "reupload_path": REUPLOAD_PATH,
        "kind": kind,
        "allow_reupload": stored_allow,
    }
    assert REUPLOAD_PATH == "/onboarding/photos" and REJECTED_PATH == "/rejected"


@pytest.mark.parametrize("role", [Role.SUPER_ADMIN, Role.RECEPTION_ADMIN, Role.VIEW_ONLY])
async def test_staff_are_never_sent_an_id_decision_email(role: Role) -> None:
    stub = _StubSession()
    staff = _student(role=role)
    with pytest.raises(ValueError, match="students only"):
        await enqueue_verification_approved(_session(stub), staff, date(2027, 6, 30))
    with pytest.raises(ValueError, match="students only"):
        await enqueue_verification_revoked(
            _session(stub), staff, reason="Retake it.", reason_code=RejectionCode.OTHER
        )
    assert stub.added == []


@pytest.mark.parametrize("reason", ["", "    ", "​​​​​", "abc"])
async def test_a_revoked_email_without_a_real_reason_is_never_queued(reason: str) -> None:
    stub = _StubSession()
    with pytest.raises(ValueError, match="Invalid payload for VERIFICATION_REVOKED"):
        await enqueue_verification_revoked(
            _session(stub), _student(), reason=reason, reason_code=RejectionCode.OTHER
        )
    assert stub.added == []
