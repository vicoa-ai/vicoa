"""Partial index on the user's own messages

The profile activity (`GET /activity`) counts a user's own messages per day and
in total. sender_type is not in `idx_messages_instance_created`, so those counts
went through that index and then read every message row of the user's sessions,
agent output included, to check who sent it. Agents write far more messages
than people do, so on a long-lived account with many sessions that read ran
past the 30s statement timeout. USER rows are a small share of the table;
indexed on their own, the counts are answered from the index.

Built CONCURRENTLY so writes to the hot messages table are never blocked. The
build reads the whole table twice, which on a large database can take minutes,
longer than a deploy's release step should hold a connection open. There,
build the index out of band before deploying:

    CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_messages_user_instance_created
        ON messages (agent_instance_id, created_at) WHERE sender_type = 'USER';

This migration then finds it valid and does nothing. A CONCURRENTLY build that
was interrupted (a lock timeout, a dropped connection) leaves an INVALID index
behind; IF NOT EXISTS would skip that one, so it is dropped and built again.

Revision ID: 7d2e4b9c1a35
Revises: c9ab134d7518
Create Date: 2026-12-06 12:00:00.000000

"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "7d2e4b9c1a35"
down_revision: Union[str, None] = "c9ab134d7518"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

INDEX_NAME = "ix_messages_user_instance_created"


def upgrade() -> None:
    # CONCURRENTLY cannot run inside the migration's transaction.
    with op.get_context().autocommit_block():
        bind = op.get_bind()
        valid = bind.execute(
            sa.text(
                "SELECT indisvalid FROM pg_index WHERE indexrelid = to_regclass(:name)"
            ),
            {"name": INDEX_NAME},
        ).scalar()
        if valid:
            return
        if valid is not None:
            op.execute(f"DROP INDEX CONCURRENTLY IF EXISTS {INDEX_NAME}")
        # The build can outlast any statement timeout a role or database sets;
        # lock_timeout (env.py) still bounds every wait for a lock.
        op.execute("SET statement_timeout = 0")
        op.execute(
            f"CREATE INDEX CONCURRENTLY IF NOT EXISTS {INDEX_NAME} "
            "ON messages (agent_instance_id, created_at) "
            "WHERE sender_type = 'USER'"
        )
        op.execute("RESET statement_timeout")


def downgrade() -> None:
    with op.get_context().autocommit_block():
        op.execute(f"DROP INDEX CONCURRENTLY IF EXISTS {INDEX_NAME}")
