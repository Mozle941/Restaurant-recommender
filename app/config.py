import os
from dotenv import load_dotenv

load_dotenv()

DATABASE_URL: str = os.getenv(
    "DATABASE_URL",
    "postgresql://postgres:MozarSQL18@127.0.0.1:5432/restaurant_recommender",
)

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

MAX_DISTANCE_KM: float = float(os.getenv("MAX_DISTANCE_KM", "25.0"))
DEFAULT_LAT: float = float(os.getenv("DEFAULT_LAT", "-1.2833"))
DEFAULT_LON: float = float(os.getenv("DEFAULT_LON", "36.8167"))
