"""a new chat with an agent carries nothing over

Revision ID: 7d4b9e2c6f15
Revises: 2f6c9a4d1b83
Create Date: 2026-12-28 21:00:00.000000

"""

from typing import Sequence, Union

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "7d4b9e2c6f15"
down_revision: Union[str, None] = "2f6c9a4d1b83"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.drop_column("agent_chats", "fresh_context")


def downgrade() -> None:
    op.add_column("agent_chats", sa.Column("fresh_context", sa.Text(), nullable=True))
