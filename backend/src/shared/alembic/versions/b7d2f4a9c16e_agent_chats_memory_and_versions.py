"""agents: a standing chat, a memory, and versions of what they go by

An agent's description becomes the first paragraph of its instructions
(`agent_profiles.system_prompt`). The column keeps its text for the servers that
run until this release is out, and goes with a later migration.

`max_concurrent_sessions` may be NULL, for the default. The 2 that every agent was
given when it was made stays for now, since those servers can't read a NULL.

Revision ID: b7d2f4a9c16e
Revises: 3f9a6d2b8c04
Create Date: 2026-12-29 01:30:00.000000

"""

from typing import Sequence, Union

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "b7d2f4a9c16e"
down_revision: Union[str, None] = "3f9a6d2b8c04"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

_UUID = postgresql.UUID(as_uuid=True)


def upgrade() -> None:
    op.add_column(
        "agent_profiles", sa.Column("character", sa.String(length=32), nullable=True)
    )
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
        "agent_profiles",
        sa.Column(
            "tidies_memory",
            sa.Boolean(),
            server_default=sa.text("true"),
            nullable=False,
        ),
    )
    op.alter_column(
        "agent_profiles", "max_concurrent_sessions", nullable=True, server_default=None
    )

    op.create_table(
        "agent_chats",
        sa.Column("user_id", _UUID, nullable=False),
        sa.Column("agent_profile_id", _UUID, nullable=False),
        sa.Column("agent_instance_id", _UUID, nullable=True),
        sa.Column("home_name", sa.String(length=64), nullable=False),
        sa.Column("paused_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "instructions_told",
            sa.Integer(),
            server_default=sa.text("0"),
            nullable=False,
        ),
        sa.Column(
            "memory_told", sa.Integer(), server_default=sa.text("0"), nullable=False
        ),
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
        "agent_context_revisions",
        sa.Column("id", _UUID, nullable=False),
        sa.Column("agent_profile_id", _UUID, nullable=False),
        sa.Column("kind", sa.String(length=16), nullable=False),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("content", sa.Text(), nullable=False),
        sa.Column("action", sa.String(length=16), nullable=False),
        sa.Column("line", sa.Text(), nullable=True),
        sa.Column("author_user_id", _UUID, nullable=True),
        sa.Column("agent_instance_id", _UUID, nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint(
            "kind IN ('instructions','memory')", name="ck_agent_context_revisions_kind"
        ),
        sa.CheckConstraint(
            "action IN ('remember','forget','edit','restore','tidy')",
            name="ck_agent_context_revisions_action",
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
        "uq_agent_context_revisions_revision",
        "agent_context_revisions",
        ["agent_profile_id", "kind", "revision"],
        unique=True,
    )
    op.create_index(
        "ix_agent_context_revisions_agent_instance",
        "agent_context_revisions",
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
            instructions_revision = 1
        WHERE btrim(concat(description, system_prompt), E' \t\r\n') <> ''
        """
    )
    op.execute(
        """
        INSERT INTO agent_context_revisions
            (id, agent_profile_id, kind, revision, content, action, author_user_id,
             created_at)
        SELECT gen_random_uuid(), id, 'instructions', 1, system_prompt, 'edit',
               user_id, updated_at
        FROM agent_profiles
        WHERE instructions_revision = 1
        """
    )


def downgrade() -> None:
    # Takes the description back out of the instructions where they still open
    # with it.
    op.execute(
        r"""
        UPDATE agent_profiles
        SET system_prompt = nullif(
            btrim(
                substr(system_prompt, length(btrim(description, E' \t\r\n')) + 1),
                E' \t\r\n'
            ),
            ''
        )
        WHERE btrim(description, E' \t\r\n') <> ''
          AND starts_with(system_prompt, btrim(description, E' \t\r\n'))
        """
    )
    op.drop_table("agent_context_revisions")
    op.drop_table("agent_memories")
    op.drop_table("agent_chat_tidy_ups")
    op.drop_table("agent_chats")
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
    op.drop_column("agent_profiles", "tidies_memory")
    op.drop_column("agent_profiles", "instructions_revision")
    op.drop_column("agent_profiles", "character")
