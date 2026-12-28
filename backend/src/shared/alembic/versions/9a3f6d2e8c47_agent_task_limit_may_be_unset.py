"""an agent's task limit may be left to the default

The 2 that every agent was given when it was made stays for now: the servers
running until this release is out can't read a NULL. A later migration clears it.

Revision ID: 9a3f6d2e8c47
Revises: 4e1a7c5d9b38
Create Date: 2026-12-28 23:30:00.000000

"""

from typing import Sequence, Union

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "9a3f6d2e8c47"
down_revision: Union[str, None] = "4e1a7c5d9b38"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.alter_column(
        "agent_profiles", "max_concurrent_sessions", nullable=True, server_default=None
    )


def downgrade() -> None:
    op.execute(
        "UPDATE agent_profiles SET max_concurrent_sessions = 2 "
        "WHERE max_concurrent_sessions IS NULL"
    )
    op.alter_column(
        "agent_profiles",
        "max_concurrent_sessions",
        nullable=False,
        server_default=sa.text("2"),
    )
