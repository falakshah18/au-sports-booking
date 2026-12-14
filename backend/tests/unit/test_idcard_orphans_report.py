"""The ID card orphan check's output and arguments, without a database (#103)."""

import pytest

from scripts.idcard_orphans import LIST_LIMIT, Report, format_report, main

TOKEN = "ab" + "0" * 30


def test_counts_every_list_and_names_each_entry() -> None:
    out = format_report(Report([f"ab/{TOKEN}.webp"], [f"cd/{TOKEN}.webp"], ["notes.txt"]))
    assert out.splitlines() == [
        "Orphan files (older than 1 hour): 1",
        f"  ab/{TOKEN}.webp",
        "Missing files: 1",
        f"  cd/{TOKEN}.webp",
        "Unexpected entries (not written by the app, never followed): 1",
        "  notes.txt",
    ]


def test_a_clean_report_is_three_zero_counts() -> None:
    assert format_report(Report([], [], [])).splitlines() == [
        "Orphan files (older than 1 hour): 0",
        "Missing files: 0",
        "Unexpected entries (not written by the app, never followed): 0",
    ]


def test_a_huge_list_is_cut_but_the_count_stays_exact() -> None:
    names = [f"{i % 256:02x}/{i:032x}.webp" for i in range(LIST_LIMIT + 250)]
    lines = format_report(Report(names, [], [])).splitlines()
    assert lines[0] == f"Orphan files (older than 1 hour): {LIST_LIMIT + 250}"
    assert lines[1 : LIST_LIMIT + 1] == [f"  {n}" for n in names[:LIST_LIMIT]]
    assert lines[LIST_LIMIT + 1] == "  ... and 250 more"
    assert len(lines) == LIST_LIMIT + 4


@pytest.mark.parametrize(
    "name",
    [
        "evil\x1b[2J\x1b[31mname",  # terminal escape: would clear the operator's screen
        "line\nbreak",  # would fake an extra report line
        "bad-\udcff-bytes",  # a non-UTF-8 file name as os.scandir returns it
        "tab\there",
    ],
)
def test_a_foreign_file_name_is_printed_escaped(name: str) -> None:
    out = format_report(Report([], [], [name]))
    lines = out.splitlines()
    assert len(lines) == 4
    assert lines[3] == f"  {ascii(name)}"
    assert lines[3].isascii() and lines[3].isprintable()
    out.encode("ascii")  # never a UnicodeEncodeError on a plain terminal


def test_takes_no_arguments(capsys: pytest.CaptureFixture[str]) -> None:
    assert main(["--delete"]) == 2
    assert "takes no arguments" in capsys.readouterr().err
