from app.config import COLLAB_WEIGHT, CONTENT_WEIGHT, COLD_START_MIN_RATINGS
from sqlalchemy.orm import Session
from app.models import Rating
from app.database import SessionLocal


class HybridScorer:
    """Combine collaborative + content-based scores into a single ranking.

    For cold-start users (fewer than *cold_start_min_ratings* ratings) the
    collaborative weight is set to 0, falling back to pure content-based.
    """

    def __init__(
        self,
        collab_weight: float = COLLAB_WEIGHT,
        content_weight: float = CONTENT_WEIGHT,
        cold_start_min_ratings: int = COLD_START_MIN_RATINGS,
    ):
        self.collab_weight = collab_weight
        self.content_weight = content_weight
        self.cold_start_min_ratings = cold_start_min_ratings

    def is_cold_start(self, user_id: int, db: Session) -> bool:
        count = db.query(Rating).filter(Rating.user_id == user_id).count()
        return count < self.cold_start_min_ratings

    def score(
        self,
        user_id: int,
        restaurant_ids: list[int],
        collab_scores: dict[int, float],   # raw predicted ratings (1–5)
        content_scores: dict[int, float],  # cosine similarities [0, 1]
        is_cold: bool,
    ) -> list[tuple[int, float]]:
        """Return list of (restaurant_id, hybrid_score) sorted descending."""
        results: list[tuple[int, float]] = []
        for rid in restaurant_ids:
            norm_collab = collab_scores.get(rid, 3.0) / 5.0   # [0, 1]
            sim = content_scores.get(rid, 0.0)

            cw = 0.0 if is_cold else self.collab_weight
            ctw = 1.0 if is_cold else self.content_weight

            final = cw * norm_collab + ctw * sim
            results.append((rid, final))

        results.sort(key=lambda x: x[1], reverse=True)
        return results
