"""The title of the push a waiting or working agent sends to the phone."""

import asyncio
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest

from servers.shared.fcm_service import fcm_service
from servers.shared.notifications import push_service


@pytest.mark.parametrize("service", [fcm_service, push_service])
def test_titles_speak_for_the_users_agent(service, monkeypatch):
    send = AsyncMock(return_value=True)
    monkeypatch.setattr(service, "send_notification", send)
    common = {
        "db": MagicMock(),
        "user_id": uuid4(),
        "instance_id": "i-1",
        "agent_name": "my_agent",
    }

    asyncio.run(service.send_question_notification(**common, question_text="Proceed?"))
    asyncio.run(service.send_step_notification(**common, step_description="Built it"))

    question, step = (call.kwargs for call in send.await_args_list)
    assert (question["title"], question["body"]) == (
        "Your agent needs your input",
        "Proceed?",
    )
    assert (step["title"], step["body"]) == ("New step from your agent", "Built it")
