"""Transactional email: provider plumbing + the unbranded support forward.

The provider modules (:mod:`backend.resend_service`, :mod:`backend.mailgun_service`)
only know how to put a message on the wire. :func:`_send` picks the provider;
call sites import from here, never from a provider module directly.

Mailgun is the primary sender: whenever it is configured (``MAILGUN_API_KEY``,
``MAILGUN_DOMAIN`` and ``MAILGUN_FROM_EMAIL``) everything goes out over Mailgun.
Resend stays wired up as a dormant fallback and only sends when Mailgun is left
unconfigured. Production runs on Mailgun.
"""

from __future__ import annotations

import html
import logging

from backend import mailgun_service, resend_service
from shared.config import settings

logger = logging.getLogger(__name__)


async def _send(
    to_email: str,
    subject: str,
    body_html: str,
    *,
    bcc_email: str | None = None,
    reply_to: str | None = None,
) -> bool:
    """Deliver one email through whichever provider is configured."""
    if mailgun_service.mailgun_is_configured():
        return await mailgun_service.send_email(
            to_email, subject, body_html, bcc_email=bcc_email, reply_to=reply_to
        )
    return await resend_service.send_email(
        to_email, subject, body_html, bcc_email=bcc_email, reply_to=reply_to
    )


async def send_support_issue_email(
    to_email: str,
    from_user_email: str,
    from_user_name: str,
    message: str,
) -> bool:
    """Send a user-submitted issue report to the support inbox."""
    display_name = from_user_name.strip() if from_user_name.strip() else from_user_email
    subject = f"Issue report from {display_name}"
    body_html = (
        "<div style=\"font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;\">"
        f"<p><strong>From:</strong> {display_name} ({from_user_email})</p>"
        "<p><strong>Message:</strong></p>"
        f'<p style="white-space: pre-wrap;">{message}</p>'
        "</div>"
    )
    return await _send(to_email, subject, body_html, reply_to=from_user_email)


def email_is_configured() -> bool:
    """Whether any transport is wired up. False -> callers must degrade, not fail."""
    return (
        mailgun_service.mailgun_is_configured() or resend_service.resend_is_configured()
    )


async def send_auth_code_email(to_email: str, code: str, purpose: str) -> bool:
    """Send a one-time code for the built-in auth provider.

    Deliberately unbranded: this is open-core code that any self-hosted
    deployment sends from its own domain.
    """
    action = (
        "confirm your email address"
        if purpose == "verify_email"
        else "reset your password"
    )
    subject = f"Your verification code: {code}"
    body_html = (
        "<div style=\"font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;\">"
        f"<p>Use this code to {action}:</p>"
        f'<p style="font-size: 28px; letter-spacing: 4px;"><strong>{code}</strong></p>'
        "<p>It expires in 15 minutes. If you did not request it, you can ignore this email.</p>"
        "</div>"
    )
    return await _send(to_email, subject, body_html)


def web_url(path: str) -> str:
    """An absolute link into the dashboard, for emails and for clients that
    show a link to copy. `WEB_APP_URL`, else the first configured frontend."""
    base = (settings.web_app_url or (settings.frontend_urls or [""])[0]).rstrip("/")
    return f"{base}{path}"


def _invite_body(headline: str, detail: str, cta_label: str, cta_url: str) -> str:
    """The one layout both invite emails share. Unbranded, like the auth-code
    email: a self-hosted deployment sends this from its own domain. Every
    interpolated value is escaped — names are user-controlled."""
    return (
        "<div style=\"font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;\">"
        f'<p style="font-size: 16px;">{html.escape(headline)}</p>'
        f"<p>{html.escape(detail)}</p>"
        f'<p><a href="{html.escape(cta_url, quote=True)}" '
        'style="display: inline-block; padding: 10px 16px; border-radius: 6px; '
        'background: #111; color: #fff; text-decoration: none;">'
        f"{html.escape(cta_label)}</a></p>"
        f'<p style="color: #666; font-size: 12px;">Or open {html.escape(cta_url)}</p>'
        '<p style="color: #666; font-size: 12px;">If you weren\'t expecting this, you can ignore this email.</p>'
        "</div>"
    )


def _one_line(value: str) -> str:
    """Names go into a subject header; a newline there is header injection."""
    return " ".join((value or "").split())


async def send_team_invite_email(
    to_email: str, inviter_name: str, team_name: str, role: str, join_url: str
) -> bool:
    """Tell someone they were invited to a team. Joining is still an explicit
    accept on the page the link opens (Settings → Teams, once signed in with
    this address)."""
    inviter = _one_line(inviter_name) or "Someone"
    team = _one_line(team_name)
    subject = f"{inviter} invited you to join {team}"
    body = _invite_body(
        f"{inviter} invited you to join the team {team} as {role}.",
        "Sign in with this email address to accept or decline the invitation.",
        "View invitation",
        join_url,
    )
    return await _send(to_email, subject, body)


async def send_project_invite_email(
    to_email: str,
    inviter_name: str,
    project_name: str,
    role: str,
    open_url: str,
    *,
    can_file_sessions: bool = False,
) -> bool:
    """Tell someone a project was shared with them. Unlike a team there is no
    accept step for access: the project is already in their "Shared with me"
    list, or will be the moment they sign up with this address. Their own
    sessions are only filed into it once they follow it ("Add to sidebar"),
    which `can_file_sessions` (an editor-or-above grant covering sessions)
    tells them about."""
    inviter = _one_line(inviter_name) or "Someone"
    project = _one_line(project_name)
    subject = f"{inviter} shared {project} with you"
    detail = (
        "Sign in with this email address to open it. It is listed under Shared with me."
    )
    if can_file_sessions:
        detail += (
            " Choose Add to sidebar from its menu to have your own sessions in"
            " this repository filed under it."
        )
    body = _invite_body(
        f"{inviter} shared the project {project} with you as {role}.",
        detail,
        "Open project",
        open_url,
    )
    return await _send(to_email, subject, body)


async def send_download_link_email(to_email: str, download_url: str) -> bool:
    body = _invite_body(
        "Install Vicoa on your computer",
        "Open this link on your computer, install Vicoa, and sign in with the same"
        " account. Your agents run there, and you can use them from your phone.",
        "Download Vicoa",
        download_url,
    )
    return await _send(to_email, "Your Vicoa download link", body)
