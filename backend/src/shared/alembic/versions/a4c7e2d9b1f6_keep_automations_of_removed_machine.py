"""keep the automations of a removed machine

Revision ID: a4c7e2d9b1f6
Revises: e5b8c1d4a7f2
Branch Labels: None
Depends On: None

Create Date: 2026-12-27

"""

from typing import Sequence, Union

from sqlalchemy.dialects import postgresql

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "a4c7e2d9b1f6"
down_revision: Union[str, None] = "e5b8c1d4a7f2"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

_FK = "automations_machine_id_fkey"


def upgrade() -> None:
    op.alter_column(
        "automations",
        "machine_id",
        existing_type=postgresql.UUID(as_uuid=True),
        nullable=True,
    )
    op.drop_constraint(_FK, "automations", type_="foreignkey")
    op.create_foreign_key(
        _FK, "automations", "machines", ["machine_id"], ["id"], ondelete="SET NULL"
    )


def downgrade() -> None:
    # The column can't be NOT NULL again while automations without a machine exist.
    op.execute("DELETE FROM automations WHERE machine_id IS NULL")
    op.drop_constraint(_FK, "automations", type_="foreignkey")
    op.create_foreign_key(
        _FK, "automations", "machines", ["machine_id"], ["id"], ondelete="CASCADE"
    )
    op.alter_column(
        "automations",
        "machine_id",
        existing_type=postgresql.UUID(as_uuid=True),
        nullable=False,
    )
