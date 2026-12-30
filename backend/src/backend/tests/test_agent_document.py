import pytest

from shared.agent_document import (
    LINE_MAX_CHARS,
    LineRefused,
    add_line,
    line_changes,
    merge,
    note_count,
    opening,
    remove_line,
    with_opening,
)

DOC = """\
- Answers in Chinese

## Reports
- One line per PR
- Skip drafts

## Repo
- Merges are squashed"""


class TestAddLine:
    def test_goes_to_the_end_of_its_section(self):
        assert add_line(DOC, "Links, not numbers", "reports") == DOC.replace(
            "- Skip drafts", "- Skip drafts\n- Links, not numbers"
        )

    def test_without_a_section_it_goes_above_the_first_heading(self):
        assert add_line(DOC, "* Works in Lisbon").startswith(
            "- Answers in Chinese\n- Works in Lisbon\n\n## Reports"
        )

    def test_a_new_section_is_made(self):
        assert add_line(DOC, "Nick", "## People").endswith("\n\n## People\n- Nick")

    def test_into_an_empty_memory(self):
        assert add_line("", "First\nthing") == "- First thing"
        assert add_line("", "First", "Reports") == "## Reports\n- First"

    def test_what_it_already_has_is_not_added_again(self):
        assert add_line(DOC, "skip drafts", "Repo") == DOC

    def test_a_document_that_starts_with_a_heading(self):
        assert add_line("## Repo\n- a", "b") == "- b\n\n## Repo\n- a"

    @pytest.mark.parametrize("note", ["  ", "- ", "x" * (LINE_MAX_CHARS + 1)])
    def test_refused(self, note):
        with pytest.raises(LineRefused):
            add_line(DOC, note)

    @pytest.mark.parametrize(
        ("content", "expected"),
        [
            ("", "- Ask first"),
            ("Reviews PRs.", "Reviews PRs.\n\n- Ask first"),
            ("Reviews PRs.\n\n- Be brief", "Reviews PRs.\n\n- Be brief\n- Ask first"),
        ],
    )
    def test_at_the_end_of_prose(self, content, expected):
        assert add_line(content, "Ask first", at_end=True) == expected


class TestOpening:
    TEXT = "# Scout\n\nKeeps the queue\nshort.\n- Be brief"

    def test_is_the_first_paragraph(self):
        assert opening(self.TEXT) == "Keeps the queue short."
        assert opening("- Be brief\n- Ask") == "Be brief"
        assert (opening(""), opening("# Scout")) == (None, None)

    def test_is_replaced_alone(self):
        assert with_opening(self.TEXT, "Reviews PRs.") == (
            "# Scout\n\nReviews PRs.\n- Be brief"
        )
        assert with_opening(self.TEXT, None) == "# Scout\n\n- Be brief"

    @pytest.mark.parametrize(("content", "expected"), [("", "A"), ("# B", "# B\n\nA")])
    def test_is_added_where_there_is_none(self, content, expected):
        assert with_opening(content, "A") == expected


class TestRemoveLine:
    def test_only_items_of_a_list(self):
        text = "Reviews PRs and keeps the queue short.\n\n- Skip PRs in draft"
        content, _ = remove_line(text, "PRs", bullets_only=True)
        assert content == "Reviews PRs and keeps the queue short."

    def test_by_a_part_of_it(self):
        content, dropped = remove_line(DOC, "drafts")
        assert dropped == "Skip drafts"
        assert content == DOC.replace("\n- Skip drafts", "")

    def test_an_emptied_section_loses_its_heading(self):
        content, _ = remove_line(DOC, "Merges are squashed")
        assert content == DOC.split("\n\n## Repo\n")[0]

    def test_an_exact_line_wins_over_lines_that_contain_it(self):
        content, _ = remove_line("- tea\n- tea with milk", "tea")
        assert content == "- tea with milk"

    @pytest.mark.parametrize("note", ["", "coffee", "e"])
    def test_none_or_several(self, note):
        with pytest.raises(LineRefused):
            remove_line(DOC, note)


class TestMerge:
    def test_what_was_added_meanwhile_is_kept(self):
        current = add_line(DOC, "Links, not numbers", "Reports")
        edited = DOC.replace("Answers in Chinese", "Answers in Chinese, briefly")
        assert merge(DOC, current, edited) == current.replace(
            "Answers in Chinese", "Answers in Chinese, briefly"
        )

    def test_what_was_dropped_meanwhile_stays_dropped(self):
        current, _ = remove_line(DOC, "Skip drafts")
        edited = add_line(DOC, "Tabs", "Repo")
        merged = merge(DOC, current, edited)
        assert "Skip drafts" not in merged
        assert "- Tabs" in merged

    def test_undoing_an_older_change_keeps_the_newer_one(self):
        """What the dashboard's Undo does: the document before a change, taken as
        an edit of the document after it."""
        after = add_line(DOC, "Works in Lisbon")
        now = add_line(after, "Tabs", "Repo")
        assert merge(after, now, DOC) == add_line(DOC, "Tabs", "Repo")


def test_counts():
    assert note_count(DOC) == 4
    assert note_count("") == 0
    assert line_changes(DOC, add_line(DOC, "Tabs", "Repo")) == (["- Tabs"], [])
    added, removed = line_changes(DOC, DOC.replace("Skip", "List"))
    assert (len(added), len(removed)) == (1, 1)
    added, removed = line_changes("", DOC)
    assert (len(added), len(removed)) == (6, 0)
