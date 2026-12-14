"""Counts recent tries for each key, so a script cannot guess a password.

The counts live in the memory of one server process.
"""
import threading
import time

# The store keeps at most this many keys. The oldest key goes first.
MAX_KEYS = 10_000

_lock = threading.Lock()
_events: dict[str, list[float]] = {}


def _recent(key: str, window_seconds: float) -> list[float]:
    """Drop the times older than the window. Call with the lock held."""
    now = time.monotonic()
    times = [t for t in _events.get(key, []) if now - t < window_seconds]
    if times:
        _events[key] = times
    else:
        _events.pop(key, None)
    return times


def is_limited(key: str, limit: int, window_seconds: float) -> bool:
    with _lock:
        return len(_recent(key, window_seconds)) >= limit


def retry_after(key: str, window_seconds: float) -> int:
    """Seconds until the oldest counted try leaves the window."""
    with _lock:
        times = _recent(key, window_seconds)
        if not times:
            return 1
        return max(1, int(times[0] + window_seconds - time.monotonic()) + 1)


def note(key: str) -> None:
    """Count one more try."""
    with _lock:
        _events[key] = _events.pop(key, [])
        _events[key].append(time.monotonic())
        while len(_events) > MAX_KEYS:
            _events.pop(next(iter(_events)))


def clear(key: str) -> None:
    with _lock:
        _events.pop(key, None)


def reset() -> None:
    """Forget every count. Tests use this between runs."""
    with _lock:
        _events.clear()
