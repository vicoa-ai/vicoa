"""What the signed-in user has done: profile activity and onboarding progress.

`GET /activity` — daily counts of the user's own (user-sent) messages plus
all-time session and message totals, for the desktop Settings -> Profile page.
`daily` (user messages per UTC day) drives the heatmap/streak;
`total_user_messages` is the "Messages" tile, `total_messages` (user + agent)
is the "Total messages" tile.

`GET /onboarding` — which steps of the dashboard's onboarding checklist are
done. Cheap existence checks, deliberately not derived from `/activity`: those
all-time totals scan the account's whole message history.

Everything is scoped to the user's own sessions, tasks and automations.

Lives in the `backend` app (backend.main), which serves api.vicoa.ai — the host
the web/desktop REST client targets. The queries are in backend.db.
"""

from datetime import datetime, timezone
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session

from shared.database.models import User
from shared.database.session import get_db

from ..auth.dependencies import get_current_user
from ..db import get_onboarding_status, get_user_activity
from ..models import ActivityResponse, OnboardingStatusResponse

router = APIRouter(tags=["activity"])


@router.get("/activity", response_model=ActivityResponse)
def get_activity(
    current_user: Annotated[User, Depends(get_current_user)],
    since: str | None = None,
    db: Session = Depends(get_db),
) -> ActivityResponse:
    """Return the user's daily activity + totals.

    `since` (a UTC `YYYY-MM-DD` day) limits `daily` to that day onward so the
    client can sync incrementally; totals stay all-time.
    """
    since_dt: datetime | None = None
    if since is not None:
        try:
            # Naive midnight — matches the naive-UTC created_at column.
            since_dt = datetime.strptime(since, "%Y-%m-%d")
        except ValueError:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="`since` must be a YYYY-MM-DD date",
            )

    activity = get_user_activity(db, current_user.id, since_dt)
    return ActivityResponse(**activity, as_of=datetime.now(timezone.utc).isoformat())


@router.get("/onboarding", response_model=OnboardingStatusResponse)
def get_onboarding(
    current_user: Annotated[User, Depends(get_current_user)],
    db: Session = Depends(get_db),
) -> OnboardingStatusResponse:
    """Return which onboarding checklist steps the user has completed."""
    return OnboardingStatusResponse(**get_onboarding_status(db, current_user.id))
