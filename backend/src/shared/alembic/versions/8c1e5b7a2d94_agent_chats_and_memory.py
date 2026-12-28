"""agent chats and memory

Revision ID: 8c1e5b7a2d94
Revises: 3f9a6d2b8c04
Create Date: 2026-12-28 12:00:00.000000

"""

from typing import Sequence, Union

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "8c1e5b7a2d94"
down_revision: Union[str, None] = "3f9a6d2b8c04"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

_UUID = postgresql.UUID(as_uuid=True)


def upgrade() -> None:
    op.add_column(
        "agent_profiles", sa.Column("character", sa.String(length=32), nullable=True)
    )
    op.create_table(
        "agent_chats",
        sa.Column("user_id", _UUID, nullable=False),
        sa.Column("agent_profile_id", _UUID, nullable=False),
        sa.Column("agent_instance_id", _UUID, nullable=True),
        sa.Column("home_name", sa.String(length=64), nullable=False),
        sa.Column("paused_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("fresh_context", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(
            ["agent_profile_id"], ["agent_profiles.id"], ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("user_id", "agent_profile_id"),
    )
    op.create_index(
        "uq_agent_chats_user_home", "agent_chats", ["user_id", "home_name"], unique=True
    )
    op.create_index("ix_agent_chats_agent_profile", "agent_chats", ["agent_profile_id"])
    op.create_index(
        "ix_agent_chats_agent_instance", "agent_chats", ["agent_instance_id"]
    )
    op.create_table(
        "agent_memories",
        sa.Column("agent_profile_id", _UUID, nullable=False),
        sa.Column("content", sa.Text(), server_default=sa.text("''"), nullable=False),
        sa.Column(
            "revision", sa.Integer(), server_default=sa.text("0"), nullable=False
        ),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(
            ["agent_profile_id"], ["agent_profiles.id"], ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("agent_profile_id"),
    )
    op.create_table(
        "agent_memory_revisions",
        sa.Column("id", _UUID, nullable=False),
        sa.Column("agent_profile_id", _UUID, nullable=False),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("content", sa.Text(), nullable=False),
        sa.Column("action", sa.String(length=16), nullable=False),
        sa.Column("line", sa.Text(), nullable=True),
        sa.Column("author_user_id", _UUID, nullable=True),
        sa.Column("agent_instance_id", _UUID, nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint(
            "action IN ('remember','forget','edit','restore')",
            name="ck_agent_memory_revisions_action",
        ),
        sa.ForeignKeyConstraint(
            ["agent_profile_id"], ["agent_profiles.id"], ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(["author_user_id"], ["users.id"], ondelete="SET NULL"),
        sa.ForeignKeyConstraint(
            ["agent_instance_id"], ["agent_instances.id"], ondelete="SET NULL"
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "uq_agent_memory_revisions_revision",
        "agent_memory_revisions",
        ["agent_profile_id", "revision"],
        unique=True,
    )
    op.create_index(
        "ix_agent_memory_revisions_agent_instance",
        "agent_memory_revisions",
        ["agent_instance_id"],
    )


def downgrade() -> None:
    op.drop_table("agent_memory_revisions")
    op.drop_table("agent_memories")
    op.drop_table("agent_chats")
    op.drop_column("agent_profiles", "character")
