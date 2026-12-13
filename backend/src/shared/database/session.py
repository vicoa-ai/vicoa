from collections.abc import Generator

from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker

from ..config.settings import settings
from .utils import json_dumps_without_nul

engine = create_engine(
    settings.database_url,
    # Every JSON/JSONB write goes through here; jsonb cannot hold U+0000.
    json_serializer=json_dumps_without_nul,
    pool_size=20,
    max_overflow=20,
    # Fail fast when the pool is exhausted. Every checkout happens on a
    # worker thread; a 30s wait pinned that thread (and, before the ingest
    # path moved off the loop, the loop itself) for the whole stall. A
    # request that cannot get a connection in 5s is better failed than
    # queued behind a saturated pool.
    pool_timeout=5,
    # Recycle every 5 min. Flycast drops idle TCP at 60s; keepalives below
    # keep connections alive in the meantime, and recycle ensures no
    # connection lives long enough to drift into trouble.
    pool_recycle=300,
    pool_pre_ping=True,
    connect_args={
        "connect_timeout": 10,
        # The time columns without a zone hold UTC, and Postgres converts an
        # aware value into them (and compares one with them) in the session's
        # TimeZone, so pin it whatever the server's default is.
        "options": "-c statement_timeout=30000 -c timezone=UTC",
        # Client-side TCP keepalives (libpq). Mirrors the server-side
        # settings on vicoa-backend-db so both ends detect dead sockets
        # within ~60s instead of the kernel default 2h.
        "keepalives": 1,
        "keepalives_idle": 30,
        "keepalives_interval": 10,
        "keepalives_count": 3,
    },
)
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)


def get_db() -> Generator[Session, None, None]:
    """Get database session"""
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
