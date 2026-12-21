from __future__ import annotations

import asyncio
import json
import time
from collections.abc import AsyncIterator, Callable, Iterator
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from uuid import UUID, uuid4

import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.exc import OperationalError
from starlette.websockets import WebSocketDisconnect

from backend.api import agents
from backend.auth import builtin_routes
from backend.auth.dependencies import get_current_user
from servers.api import ws_handler
from servers.api.ws_handler import ws_router
from shared import sse_helpers
from shared.auth import agent_tokens, builtin_provider, provider
from shared.auth.base import TokenVerificationError
from shared.config import settings
from shared.database.auth_models import UserCredential
from shared.database.models import User
from shared.database.session import SessionLocal

pytestmark = pytest.mark.integration

_OLD = "first password"
_NEW = "second password"


@pytest.fixture(autouse=True)
def _builtin_provider(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    monkeypatch.setattr(
        settings,
        "jwt_private_key",
        key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.PKCS8,
            serialization.NoEncryption(),
        ).decode(),
    )
    monkeypatch.setattr(
        settings,
        "jwt_public_key",
        key.public_key()
        .public_bytes(
            serialization.Encoding.PEM,
            serialization.PublicFormat.SubjectPublicKeyInfo,
        )
        .decode(),
    )
    monkeypatch.setattr(settings, "auth_provider", "builtin")
    monkeypatch.setattr(settings, "builtin_allow_signup", True)
    monkeypatch.setattr(settings, "enforce_api_key_revocation", False)
    provider.reset_auth_provider()
    yield
    provider.reset_auth_provider()


@pytest.fixture
def closed_users() -> Iterator[list[str]]:
    closed: list[str] = []
    with patch(
        "backend.broadcast_bridge.post_close_user_sessions", side_effect=closed.append
    ):
        yield closed


@pytest.fixture
def api(closed_users: list[str]) -> Iterator[TestClient]:
    app = FastAPI()
    app.include_router(builtin_routes.router)

    @app.get("/whoami")
    def whoami(user: User = Depends(get_current_user)) -> dict[str, str]:
        return {"id": str(user.id)}

    with TestClient(app, raise_server_exceptions=False) as client:
        yield client


class _Account:
    def __init__(self, api: TestClient) -> None:
        self.api = api
        self.email = f"{uuid4()}@example.com"
        response = api.post(
            "/auth/builtin/sign-up", json={"email": self.email, "password": _OLD}
        )
        assert response.status_code == 200, response.text
        self.token: str = response.json()["access_token"]
        self.id = UUID(response.json()["user"]["id"])

    def sign_in(self, password: str) -> str:
        response = self.api.post(
            "/auth/builtin/sign-in", json={"email": self.email, "password": password}
        )
        assert response.status_code == 200, response.text
        return response.json()["access_token"]

    def status(self, token: str) -> int:
        return self.api.get(
            "/whoami", headers={"Authorization": f"Bearer {token}"}
        ).status_code

    def change(self, token: str, current: str = _OLD, new: str = _NEW):
        return self.api.post(
            "/auth/builtin/change-password",
            headers={"Authorization": f"Bearer {token}"},
            json={"current_password": current, "new_password": new},
        )

    def token_without_fingerprint(self, issued: datetime) -> str:
        return agent_tokens.create_signed_jwt(
            {
                "sub": str(self.id),
                agent_tokens.TOKEN_TYPE_CLAIM: agent_tokens.USER_TOKEN_TYPE,
                "iss": builtin_provider.BUILTIN_ISSUER,
                "aud": builtin_provider.BUILTIN_AUDIENCE,
                "email": self.email,
                "iat": int(issued.timestamp()),
                "exp": int(time.time()) + 3600,
            }
        )


@pytest.fixture
def accounts(api: TestClient) -> Iterator[tuple[_Account, _Account]]:
    pair = (_Account(api), _Account(api))
    yield pair
    with SessionLocal() as db:
        db.query(User).filter(User.id.in_([a.id for a in pair])).delete(
            synchronize_session=False
        )
        db.commit()


@pytest.fixture
def account(accounts: tuple[_Account, _Account]) -> _Account:
    return accounts[0]


def test_a_password_change_ends_every_other_session(
    accounts: tuple[_Account, _Account], closed_users: list[str]
) -> None:
    account, stranger = accounts
    elsewhere = account.sign_in(_OLD)

    response = account.change(account.token)

    assert response.status_code == 200, response.text
    assert response.json()["message"] == "Password updated"
    assert account.status(elsewhere) == 401
    assert account.status(account.token) == 401
    assert account.status(response.json()["access_token"]) == 200
    assert account.status(account.sign_in(_NEW)) == 200
    assert stranger.status(stranger.token) == 200
    assert closed_users == [str(account.id)]


def test_a_reset_with_the_emailed_code_ends_every_session(
    account: _Account, api: TestClient, closed_users: list[str]
) -> None:
    with SessionLocal() as db:
        code = builtin_provider.issue_email_code(db, account.id, "reset_password")

    response = api.post(
        "/auth/builtin/reset-password",
        json={"email": account.email, "code": code, "new_password": _NEW},
    )

    assert response.status_code == 200, response.text
    assert account.status(account.token) == 401
    assert account.status(account.sign_in(_NEW)) == 200
    assert closed_users == [str(account.id)]


def test_a_refused_change_ends_nothing(
    account: _Account, closed_users: list[str]
) -> None:
    wrong = account.change(account.token, current="not the password")
    short = account.change(account.token, new="short")

    assert (wrong.status_code, short.status_code) == (401, 400)
    assert account.status(account.token) == 200
    assert closed_users == []


def test_a_sign_in_that_overlaps_the_change_does_not_outlive_it(
    account: _Account,
) -> None:
    with SessionLocal() as db:
        user, matched = builtin_provider.authenticate_user(db, account.email, _OLD)
        assert account.change(account.token).status_code == 200
        token, _ = builtin_provider.create_session_token(user.id, matched, user.email)

    assert account.status(token) == 401


def test_verifying_the_email_and_signing_in_again_end_nothing(
    account: _Account, api: TestClient
) -> None:
    with SessionLocal() as db:
        code = builtin_provider.issue_email_code(db, account.id, "verify_email")
    verified = api.post(
        "/auth/builtin/verify-email", json={"email": account.email, "code": code}
    )
    account.sign_in(_OLD)

    assert verified.status_code == 200
    assert account.status(account.token) == 200


def test_a_token_from_before_the_claim_lasts_until_the_password_changes(
    account: _Account,
) -> None:
    now = datetime.now(timezone.utc)
    with SessionLocal() as db:
        db.query(UserCredential).filter(UserCredential.user_id == account.id).update(
            {"updated_at": now - timedelta(days=2)}
        )
        db.commit()
    token = account.token_without_fingerprint(now - timedelta(days=1))
    assert account.status(token) == 200

    assert account.change(account.token).status_code == 200

    assert account.status(token) == 401


def test_a_deleted_account_has_no_session(account: _Account) -> None:
    with SessionLocal() as db:
        db.query(User).filter(User.id == account.id).delete(synchronize_session=False)
        db.commit()

    with pytest.raises(TokenVerificationError, match="no longer exists"):
        provider.verify_user_token(account.token)


def test_a_database_outage_is_not_a_401(
    account: _Account, monkeypatch: pytest.MonkeyPatch
) -> None:
    def _down(_user_id: UUID) -> None:
        raise OperationalError("select", {}, Exception("server closed the connection"))

    monkeypatch.setattr(builtin_provider, "_stored_password", _down)

    assert account.status(account.token) >= 500


def test_an_agent_key_still_verifies(account: _Account) -> None:
    key = agent_tokens.create_agent_jwt(str(account.id))
    assert account.change(account.token).status_code == 200

    assert agent_tokens.verify_agent_token(key).user_id == account.id


# --- live connections ---------------------------------------------------------


@pytest.fixture
def relay(monkeypatch: pytest.MonkeyPatch) -> Iterator[TestClient]:
    monkeypatch.setattr(settings, "internal_broadcast_token", "secret-token")
    monkeypatch.setattr(ws_handler, "is_origin_allowed", lambda _origin, _allowed: True)
    app = FastAPI()
    app.include_router(ws_router)
    with TestClient(app) as client:
        yield client


def _connect(relay: TestClient, credential: str):
    return relay.websocket_connect("/ws", subprotocols=["vicoa-ws", credential])


def _close_sessions(relay: TestClient, user_id: UUID, token: str = "secret-token"):
    return relay.post(
        "/_internal/close_user_sessions",
        headers={"Authorization": f"Bearer {token}"},
        json={"user_id": str(user_id)},
    )


def test_only_the_users_browser_connections_are_closed(
    accounts: tuple[_Account, _Account], relay: TestClient
) -> None:
    account, stranger = accounts
    hello = {"type": "hello", "scope": "user-scoped"}
    key = agent_tokens.create_agent_jwt(str(account.id))
    machine_id = str(uuid4())

    with (
        patch.object(
            ws_handler, "_check_ownership_blocking", return_value=(True, True)
        ),
        _connect(relay, f"vicoa-supabase.{account.token}") as browser,
        _connect(relay, f"vicoa-supabase.{stranger.token}") as other,
        _connect(relay, f"vicoa-key.{key}") as daemon,
    ):
        browser.send_json(hello)
        other.send_json(hello)
        daemon.send_json(
            {"type": "hello", "scope": "machine-scoped", "machine_id": machine_id}
        )
        for socket in (browser, other, daemon):
            assert socket.receive_json()["type"] == "server_info"

        response = _close_sessions(relay, account.id)

        assert response.json() == {"ok": True, "closed": 1}
        with pytest.raises(WebSocketDisconnect) as closed:
            browser.receive_json()
        assert closed.value.code == 4401
        for socket in (other, daemon):
            socket.send_json(
                {"type": "fetch_instances_request", "request_id": "still here"}
            )
            assert socket.receive_json()["request_id"] == "still here"


def test_the_close_signal_needs_the_internal_token(relay: TestClient) -> None:
    assert _close_sessions(relay, uuid4(), token="guess").status_code == 401


def test_a_handshake_with_an_ended_session_is_refused(
    account: _Account, relay: TestClient
) -> None:
    assert account.change(account.token).status_code == 200

    with pytest.raises(WebSocketDisconnect) as refused:
        with _connect(relay, f"vicoa-supabase.{account.token}"):
            pass

    assert refused.value.code == 4401


def test_a_handshake_under_way_during_the_change_is_closed(
    account: _Account, relay: TestClient
) -> None:
    with _connect(relay, f"vicoa-supabase.{account.token}") as socket:
        assert account.change(account.token).status_code == 200
        _close_sessions(relay, account.id)

        socket.send_json({"type": "hello", "scope": "user-scoped"})

        with pytest.raises(WebSocketDisconnect) as closed:
            socket.receive_json()
    assert closed.value.code == 4401


def test_a_connection_the_close_signal_missed_is_closed_at_the_next_ping(
    account: _Account, relay: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(ws_handler, "PING_INTERVAL_SECONDS", 0.5)
    with _connect(relay, f"vicoa-supabase.{account.token}") as socket:
        socket.send_json({"type": "hello", "scope": "user-scoped"})
        assert socket.receive_json()["type"] == "server_info"
        assert socket.receive_json()["type"] == "ping"
        socket.send_json({"type": "pong"})

        assert account.change(account.token).status_code == 200

        with pytest.raises(WebSocketDisconnect) as closed:
            for _ in range(3):
                assert socket.receive_json()["type"] == "ping"
                socket.send_json({"type": "pong"})
    assert closed.value.code == 4401


def test_a_failed_check_leaves_the_connection_open(
    account: _Account, relay: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    def _down(_token: str) -> bool:
        raise OperationalError("select", {}, Exception("server closed the connection"))

    monkeypatch.setattr(ws_handler, "PING_INTERVAL_SECONDS", 0.2)
    monkeypatch.setattr(provider.get_auth_provider(), "session_ended", _down)
    with _connect(relay, f"vicoa-supabase.{account.token}") as socket:
        socket.send_json({"type": "hello", "scope": "user-scoped"})
        assert socket.receive_json()["type"] == "server_info"
        for _ in range(2):
            assert socket.receive_json()["type"] == "ping"
            socket.send_json({"type": "pong"})


# --- event streams ------------------------------------------------------------


class _Hub:
    """A listener hub whose every wait runs `before_event`, then delivers one."""

    def __init__(self, before_event: Callable[[], None]) -> None:
        self._before_event = before_event

    @asynccontextmanager
    async def subscribe(self, _channel: str) -> AsyncIterator[tuple[object, object]]:
        async def _event() -> str:
            self._before_event()
            return json.dumps({"event_type": "secret"})

        yield (
            SimpleNamespace(wait_and_clear=_event),
            SimpleNamespace(get=_event, drain_nowait=lambda: []),
        )


@pytest.mark.parametrize("stream", ["instances", "messages"])
def test_an_open_event_stream_ends_with_the_session(
    account: _Account, monkeypatch: pytest.MonkeyPatch, stream: str
) -> None:
    waits = 0

    def _change_on_the_second_wait() -> None:
        nonlocal waits
        waits += 1
        assert waits <= 2, "the stream went on after the password change"
        if waits == 2:
            assert account.change(account.token).status_code == 200

    hub = _Hub(_change_on_the_second_wait)
    monkeypatch.setattr(sse_helpers, "get_hub", lambda: hub)
    monkeypatch.setattr(agents, "get_hub", lambda: hub)
    monkeypatch.setattr(agents, "get_agent_instance_detail", lambda *_args: {"id": "x"})
    monkeypatch.setattr(
        agents,
        "get_messages_after_id",
        lambda *_args: [{"id": str(uuid4()), "content": "secret"}] if waits else [],
    )
    request = SimpleNamespace(is_disconnected=AsyncMock(return_value=False))

    async def _read() -> list[str]:
        response = await (
            agents.stream_agent_instances(request, account.token)
            if stream == "instances"
            else agents.stream_messages(request, uuid4(), account.token, uuid4())
        )
        return [chunk async for chunk in response.body_iterator]

    chunks = asyncio.run(_read())

    assert chunks[0].startswith("event: connected")
    assert ["secret" in chunk for chunk in chunks[1:]] == [True]
