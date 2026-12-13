import pytest
from sqlalchemy import text

from shared.database.session import engine

pytestmark = pytest.mark.integration


def test_connections_run_in_utc_with_the_statement_timeout() -> None:
    with engine.connect() as conn:
        time_zone = conn.execute(text("SHOW TimeZone")).scalar_one()
        statement_timeout = conn.execute(text("SHOW statement_timeout")).scalar_one()

    assert (time_zone, statement_timeout) == ("UTC", "30s")
