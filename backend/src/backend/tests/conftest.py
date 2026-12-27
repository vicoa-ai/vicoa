"""Pytest configuration and fixtures for backend tests."""

import os
import pytest
from datetime import datetime, timedelta, timezone
from uuid import UUID, uuid4
from unittest.mock import Mock

from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from testcontainers.postgres import PostgresContainer

from shared.config import settings
from shared.database.models import Base, User, AgentType, AgentInstance
from shared.database.enums import AgentStatus
from shared.database.utils import json_dumps_without_nul
from shared.database.testing import (
    COMMITTED_DB_MARKER,
    committed_session,
    session_factory_for,
    transactional_session,
)
from backend.main import app
from backend.auth.dependencies import (
    get_current_claims,
    get_current_user,
    get_optional_current_user,
)
from shared.auth.tokens import TokenClaims
from shared.database.session import get_db


@pytest.fixture(scope="session")
def postgres_container():
    """Create a PostgreSQL container for testing - shared across all tests."""
    with PostgresContainer("postgres:16-alpine") as postgres:
        yield postgres


@pytest.fixture(scope="session")
def test_engine(postgres_container):
    """One engine, and one `create_all`, for the whole run."""
    engine = create_engine(
        postgres_container.get_connection_url(),
        # Same as the app engine (`shared/database/session.py`).
        json_serializer=json_dumps_without_nul,
    )
    Base.metadata.create_all(bind=engine)
    yield engine
    engine.dispose()


@pytest.fixture
def test_db(request, test_engine):
    """A database session that leaves nothing behind.

    By default the test runs inside one transaction that is rolled back at the
    end (commits become savepoints; see `shared.database.testing`). A test that
    needs real commits — a second connection or a thread must see the rows —
    opts in with `@pytest.mark.committed_db` and gets its tables truncated
    afterwards instead.
    """
    if request.node.get_closest_marker(COMMITTED_DB_MARKER):
        with committed_session(test_engine, Base.metadata) as session:
            yield session
    else:
        with transactional_session(test_engine) as session:
            yield session


@pytest.fixture
def db_session_factory(test_db):
    """A `SessionLocal` stand-in for code that opens its own session.

    Monkeypatch the module under test's `SessionLocal` with this; sessions it
    hands out see the same data as `test_db`.
    """
    return session_factory_for(test_db)


@pytest.fixture
def test_user(test_db):
    """Create a test user."""
    user = User(
        id=uuid4(),
        email="test@example.com",
        display_name="Test User",
        created_at=datetime.now(timezone.utc),
        updated_at=datetime.now(timezone.utc),
    )
    test_db.add(user)
    test_db.commit()
    return user


@pytest.fixture
def test_agent_type(test_db, test_user):
    """Create a test agent type."""
    agent_type = AgentType(
        id=uuid4(),
        user_id=test_user.id,
        name="claude code",  # Lowercase as per the actual implementation
        is_active=True,
        created_at=datetime.now(timezone.utc),
        updated_at=datetime.now(timezone.utc),
    )
    test_db.add(agent_type)
    test_db.commit()
    return agent_type


@pytest.fixture
def test_agent_instance(test_db, test_user, test_agent_type):
    """Create a test agent instance."""
    instance = AgentInstance(
        id=uuid4(),
        agent_type_id=test_agent_type.id,
        user_id=test_user.id,
        status=AgentStatus.ACTIVE,
        started_at=datetime.now(timezone.utc),
    )
    test_db.add(instance)
    test_db.commit()
    return instance


@pytest.fixture
def client(test_db):
    """Create a test client with database override."""

    def override_get_db():
        try:
            yield test_db
        finally:
            pass

    app.dependency_overrides[get_db] = override_get_db

    with TestClient(app) as test_client:
        yield test_client

    app.dependency_overrides.clear()


@pytest.fixture
def authenticated_client(client, test_user):
    """Create a test client with authentication."""

    def override_get_current_user():
        return test_user

    def override_get_optional_current_user():
        return test_user

    def override_get_current_claims():
        return TokenClaims(
            user_id=test_user.id,
            email=test_user.email,
            display_name=test_user.display_name,
        )

    app.dependency_overrides[get_current_user] = override_get_current_user
    app.dependency_overrides[get_optional_current_user] = (
        override_get_optional_current_user
    )
    app.dependency_overrides[get_current_claims] = override_get_current_claims

    yield client

    # Clear only the auth overrides, keep the db override
    if get_current_user in app.dependency_overrides:
        del app.dependency_overrides[get_current_user]
    if get_optional_current_user in app.dependency_overrides:
        del app.dependency_overrides[get_optional_current_user]
    if get_current_claims in app.dependency_overrides:
        del app.dependency_overrides[get_current_claims]


@pytest.fixture
def mock_supabase_client():
    """Mock Supabase client for auth tests."""
    mock = Mock()
    mock.auth = Mock()
    mock.auth.get_user = Mock()
    return mock


@pytest.fixture(autouse=True)
def reset_env():
    """Reset environment variables for each test."""
    original_env = os.environ.copy()
    yield
    os.environ.clear()
    os.environ.update(original_env)


@pytest.fixture(autouse=True)
def _block_real_email_providers(monkeypatch):
    """Prevent tests from accidentally hitting a production email service.

    `.env` carries production Mailgun, Resend *and* Listmonk credentials for local
    backend runs, and `settings` reads them at import time — so any test that
    exercises an email code path without mocking it would send a real email, and
    any test that reaches the signup hook would subscribe a fake address to the
    live marketing list. Clearing every provider's fields makes
    `mailgun_is_configured()`, `resend_is_configured()` and
    `listmonk_is_configured()` short-circuit, so nothing leaves the process.
    Tests that want to inspect those flows monkeypatch the transport directly
    and are unaffected.
    """
    monkeypatch.setattr(settings, "mailgun_api_key", "")
    monkeypatch.setattr(settings, "mailgun_domain", "")
    monkeypatch.setattr(settings, "mailgun_from_email", "")
    monkeypatch.setattr(settings, "resend_api_key", "")
    monkeypatch.setattr(settings, "resend_from_email", "")
    monkeypatch.setattr(settings, "listmonk_url", "")
    monkeypatch.setattr(settings, "listmonk_api_user", "")
    monkeypatch.setattr(settings, "listmonk_api_token", "")


@pytest.fixture
def add_session(test_db, test_user, test_agent_type):
    """Adds a session, started by another one when given that."""
    earlier = datetime.now(timezone.utc) - timedelta(hours=1)

    def _add(
        starter: AgentInstance | None = None,
        *,
        status: AgentStatus = AgentStatus.ACTIVE,
        user_id: UUID | None = None,
    ) -> AgentInstance:
        session = AgentInstance(
            id=uuid4(),
            agent_type_id=test_agent_type.id,
            user_id=user_id or test_user.id,
            status=status,
            started_at=starter.started_at + timedelta(minutes=1)
            if starter
            else earlier,
            instance_metadata={"started_by_session_id": str(starter.id)}
            if starter
            else None,
        )
        test_db.add(session)
        test_db.commit()
        return session

    return _add
