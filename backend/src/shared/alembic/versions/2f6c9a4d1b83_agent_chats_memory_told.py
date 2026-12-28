"""which version of its memory a chat's agent knows

Revision ID: 2f6c9a4d1b83
Revises: 5b8d3e1f6a27
Create Date: 2026-12-28 18:00:00.000000

"""

from typing import Sequence, Union

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "2f6c9a4d1b83"
down_revision: Union[str, None] = "5b8d3e1f6a27"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "agent_chats",
        sa.Column(
            "memory_told",
            sa.Integer(),
            server_default=sa.text("0"),
            nullable=False,
        ),
    )


def downgrade() -> None:
    op.drop_column("agent_chats", "memory_told")
