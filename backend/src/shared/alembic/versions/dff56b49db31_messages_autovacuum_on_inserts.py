"""Vacuum messages after fewer inserts

The profile activity counts are answered from ix_messages_user_instance_created
without reading the table, but only for rows on pages the visibility map marks
all-visible. Every other row costs a table read, and only VACUUM sets those
marks. messages is almost insert-only, so autovacuum starts there on the insert
trigger, by default once inserts reach 20% of the table's rows. On a large
table that is weeks of messages, and the counts slow down again as the unmarked
share grows.

At 2% the insert-triggered vacuum runs about ten times as often, each run
covering a tenth of the new pages. Those runs only mark pages and freeze rows:
an insert-only stretch leaves nothing dead to remove, so they usually skip the
index cleanup pass.

log_autovacuum_min_duration makes the server log every autovacuum of messages
that takes over a second (by default only runs over ten minutes are logged), so
the cost of the extra runs can be read from the database log.

ALTER TABLE ... SET for these parameters takes a SHARE UPDATE EXCLUSIVE lock,
which reads and writes don't conflict with.

Revision ID: dff56b49db31
Revises: 7d2e4b9c1a35
Create Date: 2026-12-06 16:00:00.000000

"""

from typing import Sequence, Union

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "dff56b49db31"
down_revision: Union[str, None] = "7d2e4b9c1a35"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute(
        "ALTER TABLE messages SET ("
        "autovacuum_vacuum_insert_scale_factor = 0.02, "
        "log_autovacuum_min_duration = 1000)"
    )


def downgrade() -> None:
    op.execute(
        "ALTER TABLE messages RESET ("
        "autovacuum_vacuum_insert_scale_factor, "
        "log_autovacuum_min_duration)"
    )
