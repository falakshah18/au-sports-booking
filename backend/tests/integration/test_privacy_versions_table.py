"""privacy_versions table (migration 0027, 21 Dec 2026): constraints, defaults, the publisher FK.

The table starts empty (the app shows its built-in notice); each publication is a row and the
highest ``id`` is current. Rows survive their publisher's account: the foreign key is ``SET NULL``.
"""

import pytest
from sqlalchemy import delete, inspect, select, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.privacy_version import PrivacyVersion
from app.models.user import User
from app.repositories import privacy_versions as privacy_repo
from app.services import admin_privacy
from tests.factories import make_staff
from tests.integration.helpers import expect_violation

pytestmark = pytest.mark.db

CHECK = "ck_privacy_versions_body_not_empty"


async def test_a_fresh_database_has_no_version(db_session: AsyncSession) -> None:
    assert (await db_session.scalars(select(PrivacyVersion))).all() == []
    assert await privacy_repo.latest(db_session) is None
    notice = await admin_privacy.get_privacy(db_session)
    assert (notice.version, notice.body, notice.published_at) == ("built-in", None, None)


async def test_the_table_has_exactly_the_documented_columns_and_constraints(
    db_session: AsyncSession,
) -> None:
    def describe(sync_session: object) -> dict[str, object]:
        inspector = inspect(sync_session.connection())  # type: ignore[attr-defined]
        return {
            "columns": {c["name"]: c for c in inspector.get_columns("privacy_versions")},
            "checks": {str(c["name"]) for c in inspector.get_check_constraints("privacy_versions")},
            "uniques": {
                str(c["name"]) for c in inspector.get_unique_constraints("privacy_versions")
            },
            "fks": inspector.get_foreign_keys("privacy_versions"),
        }

    found = await db_session.run_sync(describe)

    columns = found["columns"]
    assert isinstance(columns, dict)
    assert set(columns) == {"id", "version", "body", "published_at", "published_by"}
    assert [name for name, c in columns.items() if c["nullable"]] == ["published_by"]
    assert columns["version"]["type"].length == 20
    assert columns["published_at"]["type"].timezone is True
    assert found["checks"] == {CHECK}
    assert found["uniques"] == {"uq_privacy_versions_version"}
    fks = found["fks"]
    assert isinstance(fks, list) and len(fks) == 1
    fk = fks[0]
    assert fk["name"] == "fk_privacy_versions_published_by_users"
    assert (fk["referred_table"], fk["referred_columns"]) == ("users", ["id"])
    assert fk["options"].get("ondelete") == "SET NULL"


@pytest.mark.parametrize("body", ["", " ", "     "])
async def test_an_empty_or_space_only_body_is_refused_by_the_database(
    db_session: AsyncSession, body: str
) -> None:
    """A backstop behind the request cleaning, like ``admin_blocks.reason_not_blank``."""
    async with expect_violation(db_session, CHECK):
        db_session.add(PrivacyVersion(version="2026-12-22", body=body))


async def test_the_backstop_only_trims_spaces_so_the_api_refuses_blank_lines(
    db_session: AsyncSession,
) -> None:
    """``btrim`` strips spaces only (the project's convention for these checks): a body of
    newlines passes the database, which is why ``clean_body`` refuses it before any write
    (tests/integration/test_admin_privacy.py, "only-blank-lines")."""
    db_session.add(PrivacyVersion(version="2026-12-22", body="\n\n"))
    await db_session.flush()
    await db_session.rollback()


async def test_a_version_cannot_repeat(db_session: AsyncSession) -> None:
    db_session.add(PrivacyVersion(version="2026-12-22", body="One."))
    await db_session.flush()

    async with expect_violation(db_session, "uq_privacy_versions_version"):
        db_session.add(PrivacyVersion(version="2026-12-22", body="Two."))


async def test_a_version_longer_than_twenty_characters_is_refused(db_session: AsyncSession) -> None:
    with pytest.raises(DBAPIError):
        async with db_session.begin_nested():
            db_session.add(PrivacyVersion(version="2026-12-22." + "9" * 10, body="Text."))
            await db_session.flush()


async def test_a_raw_insert_gets_the_published_at_default(db_session: AsyncSession) -> None:
    await db_session.execute(
        text("INSERT INTO privacy_versions (version, body) VALUES ('2026-12-22', 'Text.')")
    )

    row = (await db_session.scalars(select(PrivacyVersion))).one()
    assert row.published_at is not None
    assert row.published_at.tzinfo is not None
    assert row.published_by is None


async def test_the_highest_id_is_current(db_session: AsyncSession) -> None:
    # Inserted out of version order on purpose: "current" is the newest row, not the max text.
    for version in ("2026-12-23", "2026-12-22.2"):
        db_session.add(PrivacyVersion(version=version, body=f"Notice {version}."))
        await db_session.flush()

    latest = await privacy_repo.latest(db_session)

    assert latest is not None
    assert latest.version == "2026-12-22.2"
    assert await privacy_repo.all_versions(db_session) == {"2026-12-23", "2026-12-22.2"}


async def test_removing_the_publishers_account_keeps_the_version(db_session: AsyncSession) -> None:
    """SET NULL: the notice stays published; the editor shows no publisher name."""
    publisher = await make_staff(db_session, full_name="Sonia Mehta")
    row = PrivacyVersion(version="2026-12-22", body="Text.", published_by=publisher.id)
    db_session.add(row)
    await db_session.flush()
    assert await privacy_repo.publisher_name(db_session, row) == "Sonia Mehta"

    await db_session.execute(delete(User).where(User.id == publisher.id))
    await db_session.refresh(row)

    assert row.published_by is None
    assert row.body == "Text."
    view = await admin_privacy.get_admin_privacy(db_session)
    assert (view.version, view.body, view.published_by_name) == ("2026-12-22", "Text.", None)


async def test_a_publisher_with_no_name_yet_reads_as_none(db_session: AsyncSession) -> None:
    publisher = await make_staff(db_session, full_name=None)
    row = PrivacyVersion(version="2026-12-22", body="Text.", published_by=publisher.id)
    db_session.add(row)
    await db_session.flush()

    assert await privacy_repo.publisher_name(db_session, row) is None
