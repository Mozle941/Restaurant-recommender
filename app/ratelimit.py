"""Counts recent tries for each key, so a script cannot guess a password.

The counts are rows in the database, so every server process shares them
and a restart keeps them.
"""
from datetime import datetime, timedelta, timezone

from sqlalchemy.orm import Session

from app.models import RateLimitHit

# Rows older than this are deleted during note(). No limit window is this long.
MAX_AGE_SECONDS = 24 * 60 * 60


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _recent(db: Session, key: str, window_seconds: float):
    cutoff = _now() - timedelta(seconds=window_seconds)
    return db.query(RateLimitHit).filter(
        RateLimitHit.key == key,
        RateLimitHit.hit_at > cutoff,
    )


def is_limited(db: Session, key: str, limit: int, window_seconds: float) -> bool:
    return _recent(db, key, window_seconds).count() >= limit


def retry_after(db: Session, key: str, window_seconds: float) -> int:
    """Seconds until the oldest counted try leaves the window."""
    oldest = _recent(db, key, window_seconds).order_by(RateLimitHit.hit_at).first()
    if not oldest:
        return 1
    hit_at = oldest.hit_at
    if hit_at.tzinfo is None:
        hit_at = hit_at.replace(tzinfo=timezone.utc)
    left = hit_at + timedelta(seconds=window_seconds) - _now()
    return max(1, int(left.total_seconds()) + 1)


def note(db: Session, key: str, window_seconds: float) -> None:
    """Count one more try."""
    now = _now()
    db.query(RateLimitHit).filter(
        RateLimitHit.hit_at <= now - timedelta(seconds=MAX_AGE_SECONDS)
    ).delete(synchronize_session=False)
    db.add(RateLimitHit(key=key, hit_at=now))
    db.commit()


def clear(db: Session, key: str) -> None:
    db.query(RateLimitHit).filter(RateLimitHit.key == key).delete(
        synchronize_session=False
    )
    db.commit()
