"""add machine_agent_models.probe

Revision ID: e5b8c1d4a7f2
Revises: dff56b49db31
Branch Labels: None
Depends On: None

Create Date: 2026-12-11

Nullable JSONB marker (`{"source", "fingerprint", "probed_at"}`) recording that
the daemon asked the agent CLI itself for the row's model list. A marked row is
the authority on what the machine has: a session's report then only adds to it
instead of replacing it. NULL for every existing row (written by sessions or by
an older daemon), which keeps today's replace-on-report behaviour for them.
"""

from typing import Sequence, Union

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "e5b8c1d4a7f2"
down_revision: Union[str, None] = "dff56b49db31"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "machine_agent_models",
        sa.Column("probe", JSONB(), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("machine_agent_models", "probe")
