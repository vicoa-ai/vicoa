"""agents tidy up their memory after a chat

Revision ID: 4e1a7c5d9b38
Revises: 7d4b9e2c6f15
Create Date: 2026-12-28 23:00:00.000000

"""

from typing import Sequence, Union

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "4e1a7c5d9b38"
down_revision: Union[str, None] = "7d4b9e2c6f15"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

_UUID = postgresql.UUID(as_uuid=True)
_ACTION_CHECK = "ck_agent_memory_revisions_action"


def upgrade() -> None:
    op.add_column(
        "agent_profiles",
        sa.Column(
            "tidies_memory",
            sa.Boolean(),
            server_default=sa.text("true"),
            nullable=False,
        ),
    )
    op.create_table(
        "agent_chat_tidy_ups",
        sa.Column("agent_instance_id", _UUID, nullable=False),
        sa.Column("user_id", _UUID, nullable=False),
        sa.Column("agent_profile_id", _UUID, nullable=False),
        sa.Column("read_until", sa.DateTime(), nullable=True),
        sa.Column("title", sa.String(length=255), nullable=True),
        sa.Column("replaced_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("given_name", sa.String(length=255), nullable=True),
        sa.Column("claimed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "failures", sa.Integer(), server_default=sa.text("0"), nullable=False
        ),
        sa.Column("retry_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(
            ["agent_instance_id"], ["agent_instances.id"], ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(
            ["agent_profile_id"], ["agent_profiles.id"], ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("agent_instance_id"),
    )
    op.create_index(
        "ix_agent_chat_tidy_ups_agent_profile",
        "agent_chat_tidy_ups",
        ["agent_profile_id"],
    )
    op.create_index("ix_agent_chat_tidy_ups_user", "agent_chat_tidy_ups", ["user_id"])
    op.drop_constraint(_ACTION_CHECK, "agent_memory_revisions", type_="check")
    op.create_check_constraint(
        _ACTION_CHECK,
        "agent_memory_revisions",
        "action IN ('remember','forget','edit','restore','tidy')",
    )


def downgrade() -> None:
    op.drop_constraint(_ACTION_CHECK, "agent_memory_revisions", type_="check")
    op.execute(
        "UPDATE agent_memory_revisions SET action = 'edit' WHERE action = 'tidy'"
    )
    op.create_check_constraint(
        _ACTION_CHECK,
        "agent_memory_revisions",
        "action IN ('remember','forget','edit','restore')",
    )
    op.drop_table("agent_chat_tidy_ups")
    op.drop_column("agent_profiles", "tidies_memory")
