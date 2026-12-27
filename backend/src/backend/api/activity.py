"""What the signed-in user has done: profile activity and onboarding progress.

`GET /activity` — daily counts of the user's own (user-sent) messages plus
all-time session and message totals, for the desktop Settings -> Profile page.
`daily` (user messages per UTC day) drives the heatmap/streak;
`total_user_messages` is the "Messages" tile. `total_messages` is always null
now (see ActivityResponse).

`GET /onboarding` — which steps of the dashboard's onboarding checklist are
done. Cheap existence checks, deliberately not derived from `/activity`, which
counts every message the user has ever sent.

`/onboarding/download-link` — emails the desktop download link to the account's
own address, for someone who signed in on a phone.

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
from shared.ratelimit import TokenBucketLimiter

from ..auth.dependencies import get_current_user
from ..db import get_onboarding_status, get_user_activity
from ..email_service import email_is_configured, send_download_link_email, web_url
from ..models import (
    ActivityResponse,
    DownloadLinkResponse,
    OnboardingStatusResponse,
)

router = APIRouter(tags=["activity"])

# The burst lets someone ask again when delivery is slow.
download_link_limiter = TokenBucketLimiter(rate=1 / 600, burst=3)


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


@router.get("/onboarding/download-link", response_model=DownloadLinkResponse)
def get_download_link(
    current_user: Annotated[User, Depends(get_current_user)],
) -> DownloadLinkResponse:
    """Return the address the download link can be emailed to, if any."""
    return DownloadLinkResponse(
        email=current_user.email if email_is_configured() else None
    )


@router.post("/onboarding/download-link", status_code=status.HTTP_204_NO_CONTENT)
async def email_download_link(
    current_user: Annotated[User, Depends(get_current_user)],
) -> None:
    """Email the desktop download link to the caller's own address."""
    if not email_is_configured():
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="This server can't send email",
        )
    retry_in = download_link_limiter.acquire(str(current_user.id))
    if retry_in is not None:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="You've asked for this a few times. Try again in a few minutes.",
            headers={"Retry-After": str(max(1, int(retry_in + 0.999)))},
        )
    if not await send_download_link_email(current_user.email, web_url("/download")):
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="The email could not be sent",
        )
