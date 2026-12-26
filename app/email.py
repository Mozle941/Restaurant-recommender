"""Send password reset emails with the Resend HTTP API."""
import logging

import httpx

from app.config import APP_URL, EMAIL_FROM, RESEND_API_KEY

logger = logging.getLogger("flavormatch")

RESEND_URL = "https://api.resend.com/emails"


def reset_link(token: str) -> str:
    return f"{APP_URL.rstrip('/')}/?reset={token}"


def send_password_reset(to_email: str, token: str) -> None:
    link = reset_link(token)
    if not RESEND_API_KEY:
        logger.warning("RESEND_API_KEY is not set. Reset link for %s: %s", to_email, link)
        return
    try:
        resp = httpx.post(
            RESEND_URL,
            headers={"Authorization": f"Bearer {RESEND_API_KEY}"},
            json={
                "from": EMAIL_FROM,
                "to": [to_email],
                "subject": "Reset your FlavorMatch password",
                "text": (
                    "Someone asked to reset the password for this FlavorMatch account.\n\n"
                    f"Open this link to choose a new password:\n{link}\n\n"
                    "The link works once and ends soon. "
                    "If you did not ask for this, ignore this email."
                ),
            },
            timeout=10,
        )
        resp.raise_for_status()
    except httpx.HTTPError:
        logger.exception("Could not send the reset email to %s", to_email)
