from collections.abc import Iterator

import pytest
from fastapi.testclient import TestClient

from backend.api import activity
from shared.database import User

PATH = "/api/v1/onboarding/download-link"


@pytest.fixture(autouse=True)
def _fresh_limiter() -> Iterator[None]:
    activity.download_link_limiter.reset()
    yield
    activity.download_link_limiter.reset()


@pytest.fixture
def outbox(monkeypatch: pytest.MonkeyPatch) -> list[tuple[str, str]]:
    sent: list[tuple[str, str]] = []

    async def fake_send(to_email: str, download_url: str) -> bool:
        sent.append((to_email, download_url))
        return True

    monkeypatch.setattr(activity, "email_is_configured", lambda: True)
    monkeypatch.setattr(activity, "send_download_link_email", fake_send)
    return sent


def test_sends_to_the_callers_own_address(
    authenticated_client: TestClient, test_user: User, outbox: list[tuple[str, str]]
) -> None:
    assert authenticated_client.get(PATH).json() == {"email": test_user.email}
    assert outbox == []

    assert authenticated_client.post(PATH).status_code == 204
    ((to, url),) = outbox
    assert to == test_user.email
    assert url.endswith("/download")


def test_without_a_mail_transport_there_is_no_address(
    authenticated_client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(activity, "email_is_configured", lambda: False)
    assert authenticated_client.get(PATH).json() == {"email": None}
    assert authenticated_client.post(PATH).status_code == 503


def test_a_failed_send_is_reported(
    authenticated_client: TestClient,
    outbox: list[tuple[str, str]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def failing_send(to_email: str, download_url: str) -> bool:
        return False

    monkeypatch.setattr(activity, "send_download_link_email", failing_send)
    assert authenticated_client.post(PATH).status_code == 502


def test_repeated_requests_are_limited(
    authenticated_client: TestClient, outbox: list[tuple[str, str]]
) -> None:
    statuses = [authenticated_client.post(PATH).status_code for _ in range(4)]
    assert statuses == [204, 204, 204, 429]
    assert len(outbox) == 3


def test_requires_sign_in(client: TestClient) -> None:
    assert client.get(PATH).status_code == 401
    assert client.post(PATH).status_code == 401
