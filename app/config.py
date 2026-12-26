import os
from dotenv import load_dotenv

load_dotenv()

DATABASE_URL: str = os.getenv(
    "DATABASE_URL",
    "postgresql://postgres:MozarSQL18@127.0.0.1:5432/restaurant_recommender",
)

# Demo mode adds the seed accounts, the seed data and the login hint.
# Leave it unset in production.
DEMO_MODE: bool = os.getenv("DEMO_MODE", "").strip().lower() in ("1", "true")

COLLAB_WEIGHT: float = float(os.getenv("COLLAB_WEIGHT", "0.6"))
CONTENT_WEIGHT: float = float(os.getenv("CONTENT_WEIGHT", "0.4"))
_COLLAB_WEIGHT_SUM = COLLAB_WEIGHT + CONTENT_WEIGHT
if abs(_COLLAB_WEIGHT_SUM - 1.0) > 1e-6:
    raise ValueError(
        f"COLLAB_WEIGHT + CONTENT_WEIGHT must equal 1.0, got {_COLLAB_WEIGHT_SUM}"
    )

COLD_START_MIN_RATINGS: int = int(os.getenv("COLD_START_MIN_RATINGS", "2"))

# A login session ends this many hours after the person signed in.
SESSION_TTL_HOURS: float = float(os.getenv("SESSION_TTL_HOURS", "168"))

# Failed logins and new accounts are limited for each client IP.
LOGIN_MAX_FAILURES: int = int(os.getenv("LOGIN_MAX_FAILURES", "5"))
LOGIN_EMAIL_MAX_FAILURES: int = int(os.getenv("LOGIN_EMAIL_MAX_FAILURES", "10"))
LOGIN_WINDOW_MINUTES: float = float(os.getenv("LOGIN_WINDOW_MINUTES", "15"))
SIGNUP_MAX_ATTEMPTS: int = int(os.getenv("SIGNUP_MAX_ATTEMPTS", "10"))
SIGNUP_WINDOW_MINUTES: float = float(os.getenv("SIGNUP_WINDOW_MINUTES", "60"))

MAX_DISTANCE_KM: float = float(os.getenv("MAX_DISTANCE_KM", "25.0"))
DEFAULT_LAT: float = float(os.getenv("DEFAULT_LAT", "-1.2833"))
DEFAULT_LON: float = float(os.getenv("DEFAULT_LON", "36.8167"))

# Password reset email. Without RESEND_API_KEY the reset link goes to the server log.
RESEND_API_KEY: str = os.getenv("RESEND_API_KEY", "")
EMAIL_FROM: str = os.getenv("EMAIL_FROM", "FlavorMatch <onboarding@resend.dev>")
APP_URL: str = os.getenv("APP_URL", "http://localhost:8000")

# A reset link works once and ends this many minutes after it is sent.
RESET_TTL_MINUTES: float = float(os.getenv("RESET_TTL_MINUTES", "30"))

# Reset requests allowed from one IP, and for one email, in the window.
RESET_MAX_ATTEMPTS: int = int(os.getenv("RESET_MAX_ATTEMPTS", "5"))
RESET_EMAIL_MAX_ATTEMPTS: int = int(os.getenv("RESET_EMAIL_MAX_ATTEMPTS", "3"))
RESET_WINDOW_MINUTES: float = float(os.getenv("RESET_WINDOW_MINUTES", "15"))
