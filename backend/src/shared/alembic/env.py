import os
from logging.config import fileConfig

from sqlalchemy import engine_from_config
from sqlalchemy import pool

from alembic import context

# Import our models and settings
from shared.database.models import Base

# Imported for the side effect of registering the tracker tables on
# Base.metadata — without it autogenerate can't see projects / tasks /
# task_labels / project_directories and proposes dropping them all.
from shared.database import task_models as _task_models  # noqa: F401

# Same side-effect import for the automations / automation_runs tables.
from shared.database import automation_models as _automation_models  # noqa: F401

# Same again for agent_profiles (collaboration P1) — the named provider+model
# presets the UI calls "Agents". Not to be confused with `agent_types`.
from shared.database import agent_profile_models as _agent_profile_models  # noqa: F401
from shared.database import agent_chat_models as _agent_chat_models  # noqa: F401

# Same again for teams / team_members / team_invites / project_grants
# (collaboration P3 — the project-anchored access core).
from shared.database import collab_models as _collab_models  # noqa: F401

# Same again for share_links (collaboration P4 — public share links).
from shared.database import share_models as _share_models  # noqa: F401

# Same again for the built-in auth provider's user_credentials /
# auth_email_codes tables (empty in a Supabase-backed deployment).
from shared.database import auth_models as _auth_models  # noqa: F401

# Billing tables (subscriptions / billing_events / superwall_orphan_events) live
# in the closed ``cloud`` overlay. Import them when present so autogenerate sees
# them and does NOT propose dropping the tables. In the open-source build the
# overlay is absent and these tables come from the retained historical
# migrations (their models are simply not tracked for autogenerate there).
try:
    from cloud.billing import models as _billing_models  # noqa: F401  # pyright: ignore[reportMissingImports]
except ImportError:
    pass

from shared.config.settings import settings

# this is the Alembic Config object, which provides
# access to the values within the .ini file in use.
config = context.config

# Set the database URL from our settings
config.set_main_option("sqlalchemy.url", settings.database_url)

# Interpret the config file for Python logging.
# This line sets up loggers basically.
if config.config_file_name is not None:
    fileConfig(config.config_file_name)

# add your model's MetaData object here
# for 'autogenerate' support
target_metadata = Base.metadata

# other values from the config, defined by the needs of env.py,
# can be acquired:
# my_important_option = config.get_main_option("my_important_option")
# ... etc.


def run_migrations_offline() -> None:
    """Run migrations in 'offline' mode.

    This configures the context with just a URL
    and not an Engine, though an Engine is acceptable
    here as well.  By skipping the Engine creation
    we don't even need a DBAPI to be available.

    Calls to context.execute() here emit the given string to the
    script output.

    """
    url = config.get_main_option("sqlalchemy.url")
    context.configure(
        url=url,
        target_metadata=target_metadata,
        literal_binds=True,
        dialect_opts={"paramstyle": "named"},
    )

    with context.begin_transaction():
        context.run_migrations()


def run_migrations_online() -> None:
    """Run migrations in 'online' mode.

    In this scenario we need to create an Engine
    and associate a connection with the context.

    """
    # A migration waits at most this long for a lock, then fails. DDL that
    # queues for a lock blocks every later query on that table, plain reads
    # included, until it gets the lock: one long transaction elsewhere would
    # otherwise stall the whole API for as long as it stays open, and a
    # migration abandoned mid-wait keeps queueing after its process is gone.
    # Failing fails the deploy's release step, and the running version stays
    # up. Set MIGRATION_LOCK_TIMEOUT in the process environment to change it
    # ("0" waits forever).
    lock_timeout = os.environ.get("MIGRATION_LOCK_TIMEOUT", "5s")
    connectable = engine_from_config(
        config.get_section(config.config_ini_section, {}),
        prefix="sqlalchemy.",
        poolclass=pool.NullPool,
        connect_args={"options": f"-c lock_timeout={lock_timeout}"},
    )

    with connectable.connect() as connection:
        context.configure(connection=connection, target_metadata=target_metadata)

        with context.begin_transaction():
            context.run_migrations()


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
