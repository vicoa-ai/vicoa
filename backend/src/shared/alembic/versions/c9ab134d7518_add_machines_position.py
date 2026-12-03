"""machines.position: the owner's manual machine order

The sidebar's Machines view ordered its sections by session recency and by
whether each machine was online, so a section jumped whenever another machine
got a message or a laptop went to sleep. The owner can now drag them into
place; ``position`` is that rank (0-based), NULL for a machine never ranked.
A column rather than a per-viewer table like ``project_positions``: a machine
is never shared, so its owner is the only person who lists it.

Nullable with no default, so the ALTER is a catalog change only and rewrites
no rows.

Revision ID: c9ab134d7518
Revises: 3a21f6c91dc6
Create Date: 2026-12-03 18:00:00.000000

"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


# revision identifiers, used by Alembic.
revision: str = "c9ab134d7518"
down_revision: Union[str, None] = "3a21f6c91dc6"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("machines", sa.Column("position", sa.Integer(), nullable=True))


def downgrade() -> None:
    op.drop_column("machines", "position")
