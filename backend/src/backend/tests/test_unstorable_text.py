"""Text Postgres can't store, sent to the dashboard API.

Two things a JSON string can carry don't fit in a Postgres text column: a lone
UTF-16 surrogate (`"\\udc80"`), which can't be encoded as UTF-8, and NUL
(`"\\u0000"`), which Postgres refuses in text. Either one used to end the
request as a 500 (the insert failed, or FastAPI's 422 handler failed to encode
the refused input it echoes back), and clients retry a 500.

Message content, task titles, descriptions and comments now arrive with each
one replaced by U+FFFD. A field that refuses the text instead (a label name,
which has a length limit) answers with a 422 whose body can be sent.

The bodies are sent as raw JSON text because httpx encodes `json=` to UTF-8
itself and would fail on the surrogate before the request left the test.
"""

import json

import pytest

from backend.models import CreateTaskCommentRequest, UserMessageRequest
from shared.database.models import Message
from shared.database.task_models import TaskComment

REPLACEMENT = "�"
JSON_HEADERS = {"Content-Type": "application/json"}


def _raw(payload: str) -> dict:
    """Keyword arguments for a request whose JSON body is `payload` verbatim."""
    json.loads(payload)  # the test's own body must at least be valid JSON
    return {"content": payload, "headers": JSON_HEADERS}


class TestModels:
    def test_nul_becomes_a_replacement_character(self):
        assert UserMessageRequest(content="a\x00b").content == f"a{REPLACEMENT}b"
        assert (
            CreateTaskCommentRequest(body="a\x00\x00b").body
            == f"a{REPLACEMENT}{REPLACEMENT}b"
        )

    def test_message_content_lone_surrogate(self):
        assert UserMessageRequest(content="a\udc80b").content == f"a{REPLACEMENT}b"

    def test_valid_text_is_unchanged(self):
        text = "plain, tab\there, accents é, CJK 待办, emoji 😀"
        assert UserMessageRequest(content=text).content == text


class TestUserMessage:
    @pytest.mark.parametrize(
        "escaped",
        ["\\udc80", "\\u0000"],
        ids=["lone-surrogate", "nul"],
    )
    def test_is_stored_with_a_replacement_character(
        self, authenticated_client, test_db, test_agent_instance, escaped
    ):
        resp = authenticated_client.post(
            f"/api/v1/agent-instances/{test_agent_instance.id}/messages",
            **_raw(f'{{"content": "before {escaped} after"}}'),
        )

        assert resp.status_code == 200, resp.text
        expected = f"before {REPLACEMENT} after"
        assert resp.json()["content"] == expected
        test_db.expire_all()
        stored = (
            test_db.query(Message)
            .filter(Message.agent_instance_id == test_agent_instance.id)
            .one()
        )
        assert stored.content == expected


class TestTaskComment:
    def test_nul_is_stored_with_a_replacement_character(
        self, authenticated_client, test_db
    ):
        task = authenticated_client.post("/api/v1/tasks", json={"title": "Ship it"})
        assert task.status_code == 201, task.text

        resp = authenticated_client.post(
            f"/api/v1/tasks/{task.json()['id']}/comments",
            **_raw('{"body": "binary tail: PK\\u0003\\u0004\\u0000 end"}'),
        )

        assert resp.status_code == 201, resp.text
        expected = f"binary tail: PK\x03\x04{REPLACEMENT} end"
        assert [c["body"] for c in resp.json()["comments"]] == [expected]
        test_db.expire_all()
        assert [c.body for c in test_db.query(TaskComment).all()] == [expected]


class TestRefusedText:
    """A field with a length limit refuses a lone surrogate (pydantic's
    `string_unicode`): the refusal is a 422, never a 500."""

    def test_label_name_with_a_lone_surrogate_is_a_422(self, authenticated_client):
        resp = authenticated_client.post(
            "/api/v1/task-labels",
            **_raw('{"name": "bug \\udc80", "color": "#ec4899"}'),
        )

        assert resp.status_code == 422, resp.text
        (error,) = resp.json()["detail"]
        assert error["loc"] == ["body", "name"]
        assert error["input"] == f"bug {REPLACEMENT}"

    def test_a_nested_refused_input_is_a_422(self, authenticated_client):
        """The whole refused body is echoed when it is not an object, so the
        surrogate sits inside a list in the error."""
        resp = authenticated_client.post(
            "/api/v1/task-labels", **_raw('["\\udc80", {"\\udc80": "\\ud800"}]')
        )

        assert resp.status_code == 422, resp.text
        (error,) = resp.json()["detail"]
        assert error["input"] == [REPLACEMENT, {REPLACEMENT: REPLACEMENT}]

    def test_an_ordinary_refusal_keeps_fastapis_shape(self, authenticated_client):
        resp = authenticated_client.post(
            "/api/v1/task-labels", json={"name": "", "color": "#ec4899"}
        )

        assert resp.status_code == 422, resp.text
        (error,) = resp.json()["detail"]
        assert error["type"] == "string_too_short"
        assert error["loc"] == ["body", "name"]
        assert error["input"] == ""
        assert error["ctx"] == {"min_length": 1}
