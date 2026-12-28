"""agent instructions as one versioned document

An agent's description becomes the first paragraph of its instructions.

Revision ID: 5b8d3e1f6a27
Revises: 8c1e5b7a2d94
Create Date: 2026-12-28 15:00:00.000000

"""

from typing import Sequence, Union

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "5b8d3e1f6a27"
down_revision: Union[str, None] = "8c1e5b7a2d94"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

_UUID = postgresql.UUID(as_uuid=True)


def upgrade() -> None:
    op.add_column(
        "agent_profiles",
        sa.Column(
            "instructions_revision",
            sa.Integer(),
            server_default=sa.text("0"),
            nullable=False,
        ),
    )
    op.add_column(
        "agent_chats",
        sa.Column(
            "instructions_told",
            sa.Integer(),
            server_default=sa.text("0"),
            nullable=False,
        ),
    )
    op.create_table(
        "agent_instructions_revisions",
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
            name="ck_agent_instructions_revisions_action",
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
        "uq_agent_instructions_revisions_revision",
        "agent_instructions_revisions",
        ["agent_profile_id", "revision"],
        unique=True,
    )
    op.create_index(
        "ix_agent_instructions_revisions_agent_instance",
        "agent_instructions_revisions",
        ["agent_instance_id"],
    )
    op.execute(
        r"""
        UPDATE agent_profiles
        SET system_prompt = concat_ws(
                E'\n\n',
                nullif(btrim(description, E' \t\r\n'), ''),
                nullif(btrim(system_prompt, E' \t\r\n'), '')
            ),
            description = NULL,
            instructions_revision = 1
        WHERE btrim(concat(description, system_prompt), E' \t\r\n') <> ''
        """
    )
    op.execute(
        """
        INSERT INTO agent_instructions_revisions
            (id, agent_profile_id, revision, content, action, author_user_id,
             created_at)
        SELECT gen_random_uuid(), id, 1, system_prompt, 'edit', user_id, updated_at
        FROM agent_profiles
        WHERE instructions_revision = 1
        """
    )


def downgrade() -> None:
    op.drop_table("agent_instructions_revisions")
    op.drop_column("agent_chats", "instructions_told")
    op.drop_column("agent_profiles", "instructions_revision")
