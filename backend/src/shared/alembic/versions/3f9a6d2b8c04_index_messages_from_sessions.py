"""Partial index on messages one agent session sent to another

Those are stored as USER messages marked in `message_metadata`, so every place
that counts what a person typed has to leave them out. The activity counts are
answered from `ix_messages_user_instance_created` alone; reading the metadata
there would read the table row behind every entry again. With the marked rows
indexed on their own, the counts subtract one index-only count from another.

Built CONCURRENTLY, like `ix_messages_user_instance_created` (migration
7d2e4b9c1a35), and for the same reason: writes to the hot messages table are
never blocked, but the build reads the whole table twice. On a large database,
build it out of band before deploying:

    CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_messages_from_session_instance_created
        ON messages (agent_instance_id, created_at)
        WHERE sender_type = 'USER' AND message_metadata ? 'from_session_id';

This migration then finds it valid and does nothing. A CONCURRENTLY build that
was interrupted leaves an INVALID index behind; IF NOT EXISTS would skip that
one, so it is dropped and built again.

Revision ID: 3f9a6d2b8c04
Revises: a4c7e2d9b1f6
Create Date: 2026-12-21 18:00:00.000000

"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "3f9a6d2b8c04"
down_revision: Union[str, None] = "a4c7e2d9b1f6"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

INDEX_NAME = "ix_messages_from_session_instance_created"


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
            "WHERE sender_type = 'USER' AND message_metadata ? 'from_session_id'"
        )
        op.execute("RESET statement_timeout")


def downgrade() -> None:
    with op.get_context().autocommit_block():
        op.execute(f"DROP INDEX CONCURRENTLY IF EXISTS {INDEX_NAME}")
