"""The ID decision emails from the real producers to the rendered message (#76).

Approve (#39), reject (#40) and bulk approve (#41) each queue the email in their own transaction;
these tests render what was queued with the real renderers, so a payload the producer stores and
the template that reads it can never drift apart.
"""

import re
import uuid
from datetime import date
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import EmailOutbox, User
from app.models.enums import EmailTemplate, RejectionCode, Role, VerificationStatus
from app.services.email import templates as _templates  # noqa: F401  (registers the renderers)
from app.services.email.formatting import format_date
from app.services.email.render import RenderedEmail, render
from app.services.verification import DEFAULT_REJECTION_MESSAGES
from tests.conftest import ClientAs
from tests.factories import accept_current_terms, make_settings, make_staff, make_student

pytestmark = pytest.mark.db

S = VerificationStatus
NO_REPLY = "Please don't reply to this email. Visit the sports office if you need help."


@pytest.fixture(autouse=True)
async def _settings(db_session: AsyncSession) -> None:
    await make_settings(db_session, verification_validity_months=6)


def _url(user: User | uuid.UUID) -> str:
    user_id = user.id if isinstance(user, User) else user
    return f"/api/v1/admin/users/{user_id}/status"


async def _emails(db: AsyncSession, student: User) -> list[EmailOutbox]:
    stmt = select(EmailOutbox).where(EmailOutbox.to_email == student.email)
    return list((await db.scalars(stmt.order_by(EmailOutbox.created_at))).all())


async def _only_email(db: AsyncSession, student: User) -> tuple[EmailOutbox, RenderedEmail]:
    (row,) = await _emails(db, student)
    return row, render(row.template, row.payload)


async def _approve(client_as: ClientAs, admin: User, student: User, **body: Any) -> Any:
    resp = await client_as(admin).patch(
        _url(student), json={"status": "APPROVED", "expected_status": "PENDING", **body}
    )
    assert resp.status_code == 200, resp.text
    return resp.json()


async def _reject(client_as: ClientAs, admin: User, student: User, **body: Any) -> Any:
    resp = await client_as(admin).patch(_url(student), json={"status": "REVOKED", **body})
    assert resp.status_code == 200, resp.text
    return resp.json()


async def test_an_approval_queues_the_approved_email_with_the_stored_date(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session, full_name="Ravi Kumar")
    student = await make_student(db_session, status=S.PENDING, full_name="Asha Rao")

    item = await _approve(client_as, admin, student, verified_until="2027-06-30")

    row, mail = await _only_email(db_session, student)
    assert row.template == EmailTemplate.VERIFICATION_APPROVED
    assert row.payload == {"full_name": "Asha Rao", "verified_until": item["verified_until"]}
    assert mail.subject == "You can now book sports courts at Ahmedabad University"
    assert mail.text.startswith("Hi Asha,\n")
    assert f"Your access lasts until {format_date(date(2027, 6, 30))}." in mail.text
    assert mail.text.rstrip().endswith(NO_REPLY)
    for part in (mail.text, mail.html or ""):
        assert "Rao" not in part and "Ravi" not in part and student.email not in part


async def test_a_rejection_queues_the_reason_the_student_sees_on_me(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session, full_name="Ravi Kumar")
    student = await make_student(db_session, status=S.PENDING, full_name="Asha Rao")

    await _reject(
        client_as,
        admin,
        student,
        reason_code="PHOTO_UNCLEAR",
        reason="  The photo\nis too dark.\u202e  ",
    )

    me = (await client_as(student).get("/api/v1/me")).json()
    message = me["rejection"]["message"]
    assert message == "The photo is too dark."
    row, mail = await _only_email(db_session, student)
    assert row.payload == {
        "full_name": "Asha Rao",
        "reason": message,
        "reason_code": "PHOTO_UNCLEAR",
        "reupload_path": "/onboarding/photos",
        "kind": "id_rejected",
        "allow_reupload": True,
    }
    assert mail.subject == "Please send your ID card photos again"
    assert f'Message from the sports office:\n"{message}"' in mail.text
    assert "Fit all 4 corners" in mail.text
    assert "/onboarding/photos\n" in mail.text
    assert "Ravi" not in mail.text and "PHOTO_UNCLEAR" not in mail.text


@pytest.mark.parametrize("code", [c for c in RejectionCode if c != RejectionCode.OTHER])
async def test_a_rejection_with_the_suggested_sentence_quotes_it(
    db_session: AsyncSession, client_as: ClientAs, code: RejectionCode
) -> None:
    """R1: the reason is always sent; the page sends the code's suggested sentence it showed."""
    admin = await make_staff(db_session)
    student = await make_student(db_session, status=S.PENDING)

    await _reject(
        client_as, admin, student, reason_code=code.value, reason=DEFAULT_REJECTION_MESSAGES[code]
    )

    _, mail = await _only_email(db_session, student)
    assert f'"{DEFAULT_REJECTION_MESSAGES[code]}"' in mail.text
    assert 'Message from the sports office:\n""' not in mail.text


async def test_markup_in_the_reason_is_plain_text_in_the_email(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    student = await make_student(db_session, status=S.PENDING)

    await _reject(client_as, admin, student, reason="<script>alert(1)</script> retake")

    _, mail = await _only_email(db_session, student)
    assert '"<script>alert(1)</script> retake"' in mail.text
    assert mail.html is not None and "<script>" not in mail.html
    assert "&lt;script&gt;alert(1)&lt;/script&gt; retake" in mail.html


@pytest.mark.parametrize(
    ("full_name", "greeting"),
    [
        (
            "\u0aa8\u0aae\u0acd\u200d\u0ab0\u0aa4\u0abe \u0ab6\u0abe\u0ab9",
            "Hi \u0aa8\u0aae\u0acd\u200d\u0ab0\u0aa4\u0abe,",
        ),
        (
            "\u0905\u0930\u094d\u091c\u0941\u0928 \u0915\u0941\u092e\u093e\u0930",
            "Hi \u0905\u0930\u094d\u091c\u0941\u0928,",
        ),
        (None, "Hi there,"),
        ("X" * 200, "Hi " + "X" * 200 + ","),
    ],
)
async def test_any_stored_name_greets_by_first_name(
    db_session: AsyncSession, client_as: ClientAs, full_name: str | None, greeting: str
) -> None:
    admin = await make_staff(db_session)
    student = await make_student(db_session, status=S.PENDING, full_name=full_name)

    await _approve(client_as, admin, student)

    _, mail = await _only_email(db_session, student)
    assert mail.text.startswith(greeting + "\n")


async def test_a_double_approval_sends_one_email(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    student = await make_student(db_session, status=S.PENDING)
    await _approve(client_as, admin, student)

    again = await client_as(admin).patch(
        _url(student), json={"status": "APPROVED", "expected_status": "PENDING"}
    )
    blind = await client_as(admin).patch(_url(student), json={"status": "APPROVED"})

    assert (again.status_code, blind.status_code) == (409, 409)
    assert len(await _emails(db_session, student)) == 1


async def test_reject_then_approve_sends_both_decisions_in_order(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    student = await make_student(db_session, status=S.PENDING)
    await _reject(client_as, admin, student, reason="Please retake the photo.")
    await _approve(client_as, admin, student, expected_status="REVOKED")

    rows = await _emails(db_session, student)
    assert [r.template for r in rows] == [
        EmailTemplate.VERIFICATION_REVOKED,
        EmailTemplate.VERIFICATION_APPROVED,
    ]


async def test_refused_actions_queue_nothing(db_session: AsyncSession, client_as: ClientAs) -> None:
    admin = await make_staff(db_session)
    other_student = await make_student(db_session, status=S.APPROVED)
    staff_target = await make_staff(db_session, role=Role.ADMIN)
    incomplete = await make_student(db_session, status=S.PENDING, with_id_card=False)
    pending = await make_student(db_session, status=S.PENDING)

    responses = [
        await client_as(admin).patch(_url(staff_target), json={"status": "APPROVED"}),
        await client_as(admin).patch(_url(incomplete), json={"status": "APPROVED"}),
        await client_as(admin).patch(
            _url(incomplete), json={"status": "REVOKED", "reason": "Retake please."}
        ),
        await client_as(other_student).patch(_url(pending), json={"status": "APPROVED"}),
        await client_as(admin).patch(
            _url(pending), json={"status": "REVOKED", "reason": "\u200b" * 9}
        ),
    ]

    assert [r.status_code for r in responses] == [404, 400, 400, 403, 422]
    assert (await db_session.scalar(select(EmailOutbox.id).limit(1))) is None


async def test_a_bulk_approval_emails_each_approved_student_by_their_own_name(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    names = ["Asha Rao", "\u0aa8\u0aae\u0acd\u200d\u0ab0\u0aa4\u0abe \u0ab6\u0abe\u0ab9", None]
    students = [await make_student(db_session, status=S.PENDING, full_name=n) for n in names]
    skipped = await make_student(db_session, status=S.PENDING, with_id_card=False)

    resp = await client_as(admin).post(
        "/api/v1/admin/users/bulk-approve",
        json={
            "students": [
                {
                    "user_id": str(s.id),
                    "expected_id_card_uploaded_at": (
                        s.id_card_uploaded_at.isoformat()
                        if s.id_card_uploaded_at
                        else "2026-01-01T00:00:00+00:00"
                    ),
                }
                for s in [*students, skipped]
            ]
        },
    )

    assert resp.status_code == 200, resp.text
    assert resp.json()["approved_count"] == 3
    greetings = []
    for student in students:
        _, mail = await _only_email(db_session, student)
        greetings.append(mail.text.split("\n", 1)[0])
    assert greetings == ["Hi Asha,", "Hi \u0aa8\u0aae\u0acd\u200d\u0ab0\u0aa4\u0abe,", "Hi there,"]
    assert await _emails(db_session, skipped) == []


# --- #42: stop access and Extend access (wired to the #76 builders) ---------------------------


@pytest.mark.parametrize("allow", [None, True, False], ids=["default", "allowed", "refused"])
async def test_stopping_access_queues_the_access_stopped_email(
    db_session: AsyncSession, client_as: ClientAs, allow: bool | None
) -> None:
    admin = await make_staff(db_session, full_name="Ravi Kumar")
    student = await make_student(db_session, status=S.APPROVED, full_name="Asha Rao")
    body: dict[str, Any] = {"reason": "You have left the university."}
    if allow is not None:
        body["allow_reupload"] = allow

    await _reject(client_as, admin, student, **body)

    (row,) = [e for e in await _emails(db_session, student) if e.template == "VERIFICATION_REVOKED"]
    expected = bool(allow)  # stop access defaults to no new photos (H16)
    assert row.payload == {
        "full_name": "Asha Rao",
        "reason": "You have left the university.",
        "reason_code": "OTHER",
        "reupload_path": "/onboarding/photos",
        "kind": "access_revoked",
        "allow_reupload": expected,
    }
    mail = render(row.template, row.payload)
    assert mail.subject == "Your sports booking access at Ahmedabad University has been stopped"
    assert '"You have left the university."' in mail.text
    assert ("send new ID photos" in mail.text) is expected
    assert ("To get your access back, please visit the sports office." in mail.text) is not expected
    assert "Ravi" not in mail.text and "Rao" not in mail.text


async def test_a_rejection_that_refuses_new_photos_says_so_in_the_email(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    student = await make_student(db_session, status=S.PENDING)

    await _reject(
        client_as, admin, student, reason="Please bring your ID card to us.", allow_reupload=False
    )

    row, _mail = await _only_email(db_session, student)
    assert (row.payload["kind"], row.payload["allow_reupload"]) == ("id_rejected", False)


# The reject sheet's one-tap quick reasons (open item 22, 19 Dec 2026), read from the frontend so
# the sentences the page fills in are exactly the ones tested here.
_MODEL_TS = (
    Path(__file__).resolve().parents[3]
    / "frontend"
    / "src"
    / "features"
    / "verifications"
    / "verificationModel.ts"
)
_QUICK_REASON = re.compile(
    r"code: '(?P<code>\w+)',\s*label: (?P<lq>['\"]).*?(?P=lq),\s*"
    r"message:\s*(?P<q>['\"])(?P<text>.*?)(?P=q),",
    re.DOTALL,
)


def _quick_reasons() -> list[tuple[str, str]]:
    source = _MODEL_TS.read_text(encoding="utf-8")
    block = source[source.index("export const QUICK_REASONS") :]
    block = block[: block.index("];")]
    return [(m["code"], m["text"]) for m in _QUICK_REASON.finditer(block)]


def test_the_page_offers_three_or_four_quick_reasons_the_api_accepts() -> None:
    reasons = _quick_reasons()
    assert 3 <= len(reasons) <= 4
    assert {code for code, _ in reasons} <= {c.value for c in RejectionCode}
    for code, text in reasons:
        if code != RejectionCode.OTHER:
            assert text == DEFAULT_REJECTION_MESSAGES[RejectionCode(code)]


@pytest.mark.parametrize("allow_reupload", [True, False], ids=["send-again", "visit-office"])
@pytest.mark.parametrize(("code", "text"), _quick_reasons(), ids=lambda v: str(v)[:24])
async def test_every_quick_reason_emails_the_rejected_student_once(
    db_session: AsyncSession, client_as: ClientAs, code: str, text: str, allow_reupload: bool
) -> None:
    """Open item 22: single rejection only, and it emails the student, in both variants."""
    admin = await make_staff(db_session, role=Role.ADMIN)
    student = await make_student(db_session, status=S.PENDING, full_name="Isha Patel")
    bystander = await make_student(db_session, status=S.PENDING)

    await _reject(
        client_as,
        admin,
        student,
        reason_code=code,
        reason=text,
        expected_status="PENDING",
        allow_reupload=allow_reupload,
    )

    row, mail = await _only_email(db_session, student)
    assert row.template == EmailTemplate.VERIFICATION_REVOKED
    assert row.payload["reason"] == text
    assert (row.payload["reason_code"], row.payload["allow_reupload"]) == (code, allow_reupload)
    assert f'Message from the sports office:\n"{text}"' in mail.text
    if allow_reupload:
        assert mail.subject == "Please send your ID card photos again"
        assert "Please visit the sports office" not in mail.text
    else:
        assert mail.subject == "The sports office couldn't accept your ID card photos"
        assert "Please visit the sports office to sort this out." in mail.text
    assert await _emails(db_session, bystander) == []


async def test_extending_an_expired_student_queues_the_approved_email(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    student = await make_student(db_session, status=S.EXPIRED, full_name="Asha Rao")
    await accept_current_terms(client_as(student))  # the renewal starts with the rules (ADR-014)

    resp = await client_as(admin).patch(
        f"/api/v1/admin/users/{student.id}/verification", json={"verified_until": "2027-06-30"}
    )

    assert resp.status_code == 200, resp.text
    row, mail = await _only_email(db_session, student)
    assert row.template == EmailTemplate.VERIFICATION_APPROVED
    assert row.payload == {"full_name": "Asha Rao", "verified_until": "2027-06-30"}
    assert f"Your access lasts until {format_date(date(2027, 6, 30))}." in mail.text


async def test_moving_an_approved_students_date_sends_no_approved_email(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    student = await make_student(db_session, status=S.APPROVED)

    resp = await client_as(admin).patch(
        f"/api/v1/admin/users/{student.id}/verification", json={"verified_until": "2027-12-31"}
    )

    assert resp.status_code == 200, resp.text
    assert await _emails(db_session, student) == []
