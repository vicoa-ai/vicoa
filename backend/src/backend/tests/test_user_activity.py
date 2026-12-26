"""`get_user_activity`: what the profile page counts, and what keeps it cheap."""

import re
from datetime import datetime, timezone
from uuid import uuid4

from sqlalchemy import event

from backend.db import get_user_activity
from shared.database.enums import AgentStatus, SenderType
from shared.database.models import AgentInstance, AgentType, Message, User

NOV_2_10AM = datetime(2026, 11, 2, 10, 0)
NOV_2_LATE = datetime(2026, 11, 2, 23, 30)
NOV_3_9AM = datetime(2026, 11, 3, 9, 0)


def _message(instance: AgentInstance, sender: SenderType, at: datetime) -> Message:
    return Message(
        id=uuid4(),
        agent_instance_id=instance.id,
        sender_type=sender,
        content="x",
        created_at=at,
    )


def _seed(test_db, test_agent_type: AgentType, instance: AgentInstance) -> None:
    """Three user messages over two days, agent output between them, and a
    user message in someone else's session that must not count."""
    other = User(id=uuid4(), email="other@example.com", display_name="Other")
    test_db.add(other)
    test_db.flush()
    others_session = AgentInstance(
        id=uuid4(),
        agent_type_id=test_agent_type.id,
        user_id=other.id,
        status=AgentStatus.ACTIVE,
        started_at=datetime.now(timezone.utc),
    )
    test_db.add(others_session)
    test_db.flush()
    test_db.add_all(
        [
            _message(instance, SenderType.USER, NOV_2_10AM),
            _message(instance, SenderType.AGENT, NOV_2_10AM),
            _message(instance, SenderType.AGENT, NOV_2_10AM),
            _message(instance, SenderType.USER, NOV_2_LATE),
            _message(instance, SenderType.USER, NOV_3_9AM),
            _message(instance, SenderType.AGENT, NOV_3_9AM),
            _message(others_session, SenderType.USER, NOV_2_10AM),
        ]
    )
    test_db.commit()


def test_counts_only_the_users_own_messages(
    test_db, test_user, test_agent_type, test_agent_instance
):
    _seed(test_db, test_agent_type, test_agent_instance)

    activity = get_user_activity(test_db, test_user.id)

    assert activity == {
        "daily": {"2026-11-02": 2, "2026-11-03": 1},
        "total_user_messages": 3,
        "total_sessions": 1,
    }


def test_leaves_out_messages_another_session_wrote(
    test_db, test_user, test_agent_type, test_agent_instance
):
    _seed(test_db, test_agent_type, test_agent_instance)
    for at in (NOV_2_10AM, datetime(2026, 11, 7)):
        report = _message(test_agent_instance, SenderType.USER, at)
        report.message_metadata = {"from_session_id": str(uuid4())}
        test_db.add(report)
    test_db.commit()

    activity = get_user_activity(test_db, test_user.id)

    assert activity["daily"] == {"2026-11-02": 2, "2026-11-03": 1}
    assert activity["total_user_messages"] == 3


def test_since_limits_the_days_but_not_the_total(
    test_db, test_user, test_agent_type, test_agent_instance
):
    _seed(test_db, test_agent_type, test_agent_instance)

    activity = get_user_activity(test_db, test_user.id, datetime(2026, 11, 3))

    assert activity["daily"] == {"2026-11-03": 1}
    assert activity["total_user_messages"] == 3


def test_message_counts_are_answered_from_the_user_message_index(
    test_db, test_user, test_agent_type, test_agent_instance
):
    """The message queries must stay index-only on the partial indexes.

    On a large account, reading the table row behind each index entry is the
    difference between milliseconds and a statement timeout, and it takes one
    innocent edit to bring it back (`count(Message.id)` instead of
    `count(*)`, or any column the index lacks).

    The other indexes on `messages` are dropped because, given a choice, the
    planner prices plans from whatever statistics earlier tests and autovacuum
    left, and some of those favour `idx_messages_instance_created`.
    `enable_indexscan = off` can't replace the drop: it turns off index-only
    scans too.
    """
    _seed(test_db, test_agent_type, test_agent_instance)
    message_queries: list[tuple[str, object]] = []

    def _record(conn, cursor, statement, parameters, context, executemany):
        if "FROM messages" in statement:
            message_queries.append((statement, parameters))

    event.listen(test_db.bind, "before_cursor_execute", _record)
    try:
        get_user_activity(test_db, test_user.id, datetime(2026, 11, 1))
    finally:
        event.remove(test_db.bind, "before_cursor_execute", _record)

    # The daily counts and the total, each once for every message and once for
    # the ones another session wrote.
    assert len(message_queries) == 4
    connection = test_db.connection()
    connection.exec_driver_sql("SET LOCAL enable_seqscan = off")
    connection.exec_driver_sql("SET LOCAL enable_bitmapscan = off")
    savepoint = connection.begin_nested()
    try:
        other_indexes = connection.exec_driver_sql(
            "SELECT indexrelid::regclass::text FROM pg_index"
            " WHERE indrelid = 'messages'::regclass"
            " AND indexrelid <> ALL (ARRAY["
            "'ix_messages_user_instance_created'::regclass,"
            "'ix_messages_from_session_instance_created'::regclass])"
            " AND NOT EXISTS"
            " (SELECT 1 FROM pg_constraint WHERE conindid = indexrelid)"
        ).scalars()
        for index in list(other_indexes):
            connection.exec_driver_sql(f"DROP INDEX {index}")
        plans = [
            "\n".join(
                row[0]
                for row in connection.exec_driver_sql(
                    f"EXPLAIN {statement}",
                    parameters,
                )
            )
            for statement, parameters in message_queries
        ]
    finally:
        savepoint.rollback()

    used = [
        match[1]
        for plan in plans
        if (match := re.search(r"Index Only Scan using (ix_messages_\w+)", plan))
    ]
    assert used == [
        "ix_messages_from_session_instance_created",
        "ix_messages_user_instance_created",
        "ix_messages_user_instance_created",
        "ix_messages_from_session_instance_created",
    ], "\n\n".join(plans)
