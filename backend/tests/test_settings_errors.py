import pytest
from pydantic import ValidationError

from shared.config.settings import Settings

SECRET = "sk-invented-0123456789"


@pytest.mark.parametrize(
    ("line", "field"),
    [
        (f"SOME_TOOL_ONLY_KEY={SECRET}", "some_tool_only_key"),
        (
            f"LIVENESS_ONLINE_THRESHOLD_SECONDS={SECRET}",
            "liveness_online_threshold_seconds",
        ),
    ],
)
def test_a_rejected_env_file_value_is_named_not_printed(tmp_path, line, field):
    env_file = tmp_path / ".env"
    env_file.write_text(line + "\n")

    with pytest.raises(ValidationError) as caught:
        Settings(_env_file=env_file)

    assert field in str(caught.value)
    assert SECRET not in str(caught.value)
    assert SECRET not in repr(caught.value)
