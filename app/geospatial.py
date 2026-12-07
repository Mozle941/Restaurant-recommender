import math
from app.config import MAX_DISTANCE_KM

EARTH_RADIUS_KM = 6371.0


def haversine_km(
    lat1: float, lon1: float,
    lat2: float, lon2: float,
) -> float:
    """Great-circle distance in kilometres between two points."""
    dlat = math.radians(lat2 - lat1)
    dlon = math.radians(lon2 - lon1)
    a = (
        math.sin(dlat / 2) ** 2
        + math.cos(math.radians(lat1))
        * math.cos(math.radians(lat2))
        * math.sin(dlon / 2) ** 2
    )
    return EARTH_RADIUS_KM * 2.0 * math.atan2(math.sqrt(a), math.sqrt(1 - a))


def filter_by_distance(
    restaurants: list,
    user_lat: float,
    user_lon: float,
    max_km: float = MAX_DISTANCE_KM,
) -> list:
    """Return only restaurants within *max_km* of the user.

    Each restaurant must have ``.latitude`` and ``.longitude`` attributes.
    """
    filtered: list = []
    for r in restaurants:
        dist = haversine_km(user_lat, user_lon, r.latitude, r.longitude)
        if dist <= max_km:
            filtered.append(r)
    return filtered
