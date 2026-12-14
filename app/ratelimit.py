"""Counts recent tries per key, so a script cannot guess a password.

The counts live in the memory of one server process.
"""
import threading
import time

_lock = threading.Lock()
_events: dict[str, list[float]] = {}


def _now() -> float:
    return time.monotonic()


def _recent(key: str, window_seconds: float) -> list[float]:
    """Drop the times that are older than the window. Call with the lock held."""
    times = [t for t in _events.get(key, []) if _now() - t < window_seconds]
    if times:
        _events[key] = times
    else:
        _events.pop(key, None)
    return times


def count(key: str, window_seconds: float) -> int:
    with _lock:
        return len(_recent(key, window_seconds))


def is_limited(key: str, limit: int, window_seconds: float) -> bool:
    return count(key, window_seconds) >= limit


def retry_after(key: str, window_seconds: float) -> int:
    """Seconds until the oldest counted try leaves the window."""
    with _lock:
        times = _recent(key, window_seconds)
        if not times:
            return 1
        return max(1, int(window_seconds - (_now() - times[0])) + 1)


def note(key: str) -> None:
    """Count one more try for this key."""
    with _lock:
        _events.setdefault(key, []).append(_now())


def clear(key: str) -> None:
    with _lock:
        _events.pop(key, None)


def reset() -> None:
    """Forget every count. Tests use this between runs."""
    with _lock:
        _events.clear()
