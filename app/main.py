import hashlib
import logging
import secrets
import threading
import time
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Optional

from fastapi import FastAPI, Depends, Header, HTTPException, Query, Request
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse
import httpx
from sqlalchemy.orm import Session
from sqlalchemy import func, or_

from app.auth import MIN_LENGTH as PASSWORD_MIN_LENGTH
from app.auth import hash_password, verify_password
from app.config import (
    DEMO_MODE,
    LOGIN_EMAIL_MAX_FAILURES,
    LOGIN_MAX_FAILURES,
    LOGIN_WINDOW_MINUTES,
    RESET_EMAIL_MAX_ATTEMPTS,
    RESET_MAX_ATTEMPTS,
    RESET_TTL_MINUTES,
    RESET_WINDOW_MINUTES,
    SESSION_TTL_HOURS,
    SIGNUP_MAX_ATTEMPTS,
    SIGNUP_WINDOW_MINUTES,
)
from app import ratelimit
from app import email as mail
from app.database import get_db, SessionLocal
from app.models import (
    User,
    Restaurant,
    Rating,
    UserPreference,
    UserSession,
    PasswordResetToken,
)
from app.content_based import compute_similarity_scores
from app.collaborative import train_svd, compute_all_predictions
from app.hybrid import HybridScorer
from app.geospatial import filter_by_distance
from app.seed_data import (
    DEMO_EMAIL,
    DEMO_PASSWORD,
    init_db,
    create_seed_data,
    remove_demo_accounts,
)

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("flavormatch")


@asynccontextmanager
async def lifespan(app: FastAPI):
    try:
        init_db()
        if DEMO_MODE:
            create_seed_data()
        else:
            removed = remove_demo_accounts()
            if removed:
                logger.info("Removed %s demo accounts", removed)
    except Exception as exc:
        import warnings
        warnings.warn(f"Database initialization skipped: {exc}")
    yield


app = FastAPI(title="Restaurant Recommender", version="0.1.0", lifespan=lifespan)


@app.exception_handler(Exception)
async def log_server_error(request: Request, exc: Exception):
    # A 500 leaves a full traceback in the server log, with the method and path.
    logger.exception("Server error on %s %s", request.method, request.url.path)
    return JSONResponse(
        status_code=500,
        content={"detail": "Server error. The server log has the details."},
    )

_scorer = HybridScorer()
_svd_cache: tuple = (None, None)


def _get_svd(db: Session):
    global _svd_cache
    count = db.query(func.count(Rating.id)).scalar()
    if _svd_cache[0] != count:
        _svd_cache = (count, train_svd(db))
    return _svd_cache[1]


STATIC_DIR = Path(__file__).resolve().parent / "static"
if STATIC_DIR.is_dir():
    app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")


@app.get("/")
def serve_index():
    index = STATIC_DIR / "index.html"
    if index.is_file():
        return FileResponse(str(index))
    raise HTTPException(404, "index.html not found")


@app.get("/welcome")
@app.get("/login")
def redirect_home():
    return RedirectResponse("/")


# ── Auth endpoint ──────────────────────────────────────────────────────────


@app.get("/auth/demo")
def demo_hint():
    if not DEMO_MODE:
        return {"enabled": False}
    return {"enabled": True, "email": DEMO_EMAIL, "password": DEMO_PASSWORD}


def _public_user(user: User) -> dict:
    return {
        "id": user.id,
        "name": user.name,
        "email": user.email,
        "latitude": user.latitude,
        "longitude": user.longitude,
    }


# Sessions are rows in the database, so a restart keeps people logged in.


def _bearer_token(authorization: Optional[str]) -> str:
    if not authorization:
        return ""
    scheme, _, value = authorization.partition(" ")
    return value.strip() if scheme.lower() == "bearer" else ""


def _hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def _client_key(request: Request, scope: str) -> str:
    """One counter for each client IP and scope."""
    host = request.client.host if request.client else "unknown"
    return f"{scope}:{host}"


def _too_many(db: Session, key: str, message: str, window_seconds: float) -> HTTPException:
    wait = ratelimit.retry_after(db, key, window_seconds)
    return HTTPException(
        429,
        f"{message} Try again in {wait} seconds.",
        headers={"Retry-After": str(wait)},
    )


def _session_cutoff() -> datetime:
    """Sessions that started before this time are over."""
    return datetime.now(timezone.utc) - timedelta(hours=SESSION_TTL_HOURS)


def _drop_expired_sessions(db: Session) -> None:
    db.query(UserSession).filter(
        UserSession.created_at <= _session_cutoff()
    ).delete(synchronize_session=False)


def current_user(
    authorization: Optional[str] = Header(default=None),
    db: Session = Depends(get_db),
) -> User:
    """Resolve the logged-in person from the session token only."""
    token = _bearer_token(authorization)
    user = None
    if token:
        user = (
            db.query(User)
            .join(UserSession, UserSession.user_id == User.id)
            .filter(UserSession.token_hash == _hash_token(token))
            .filter(UserSession.created_at > _session_cutoff())
            .first()
        )
    if not user:
        raise HTTPException(401, "Your session has ended; log in again")
    return user


def _own_user(user_id: int, user: User) -> User:
    if user_id != user.id:
        raise HTTPException(403, "You can only use your own account")
    return user


@app.post("/auth/login")
def login(request: Request, payload: dict, db: Session = Depends(get_db)):
    email = str(payload.get("email", "")).strip().lower()
    password = str(payload.get("password", ""))
    if not email or not password:
        raise HTTPException(400, "Email and password are required")

    # A failed try counts for the IP and for the email, so many IPs cannot
    # give many tries at one password.
    window = LOGIN_WINDOW_MINUTES * 60
    by_ip = _client_key(request, "login")
    by_email = f"login-email:{email}"
    if ratelimit.is_limited(db, by_ip, LOGIN_MAX_FAILURES, window):
        raise _too_many(db, by_ip, "Too many failed logins from this address.", window)
    if ratelimit.is_limited(db, by_email, LOGIN_EMAIL_MAX_FAILURES, window):
        raise _too_many(db, by_email, "Too many failed logins for this email.", window)

    user = db.query(User).filter(func.lower(User.email) == email).first()
    if not user or not verify_password(password, user.password_hash or ""):
        ratelimit.note(db, by_ip, window)
        ratelimit.note(db, by_email, window)
        raise HTTPException(401, "Email or password is not correct.")

    ratelimit.clear(db, by_ip)
    ratelimit.clear(db, by_email)

    # Old rows are cleared here, so the table does not grow without limit.
    _drop_expired_sessions(db)

    token = secrets.token_urlsafe(32)
    db.add(UserSession(token_hash=_hash_token(token), user_id=user.id))
    db.commit()
    logger.info("Login ok for user %s", user.id)
    return {"token": token, "user": _public_user(user)}


@app.post("/auth/logout")
def logout(
    authorization: Optional[str] = Header(default=None),
    db: Session = Depends(get_db),
):
    token = _bearer_token(authorization)
    if token:
        db.query(UserSession).filter(
            UserSession.token_hash == _hash_token(token)
        ).delete()
        db.commit()
    return {"message": "Logged out"}


@app.get("/auth/me")
def read_me(user: User = Depends(current_user)):
    return _public_user(user)


@app.post("/auth/forgot-password")
def forgot_password(request: Request, payload: dict, db: Session = Depends(get_db)):
    email = str(payload.get("email", "")).strip().lower()
    if not email:
        raise HTTPException(400, "Email is required")

    window = RESET_WINDOW_MINUTES * 60
    by_ip = _client_key(request, "reset")
    by_email = f"reset-email:{email}"
    if ratelimit.is_limited(db, by_ip, RESET_MAX_ATTEMPTS, window):
        raise _too_many(db, by_ip, "Too many reset requests from this address.", window)
    if ratelimit.is_limited(db, by_email, RESET_EMAIL_MAX_ATTEMPTS, window):
        raise _too_many(db, by_email, "Too many reset requests for this email.", window)
    ratelimit.note(db, by_ip, window)
    ratelimit.note(db, by_email, window)

    # Old links stop working at the same time, so the table stays small.
    cutoff = datetime.now(timezone.utc) - timedelta(minutes=RESET_TTL_MINUTES)
    db.query(PasswordResetToken).filter(
        PasswordResetToken.created_at <= cutoff
    ).delete(synchronize_session=False)

    user = db.query(User).filter(func.lower(User.email) == email).first()
    if user:
        db.query(PasswordResetToken).filter(
            PasswordResetToken.user_id == user.id
        ).delete(synchronize_session=False)
        token = secrets.token_urlsafe(32)
        db.add(PasswordResetToken(token_hash=_hash_token(token), user_id=user.id))
        db.commit()
        mail.send_password_reset(user.email, token)
    else:
        db.commit()

    # The same answer goes out for a real email and an unknown email,
    # so nobody can use this endpoint to find out who has an account.
    return {"message": "If this email has an account, a reset link is on its way."}


@app.post("/auth/reset-password")
def reset_password(payload: dict, db: Session = Depends(get_db)):
    token = str(payload.get("token", "")).strip()
    password = str(payload.get("password", ""))
    if not token:
        raise HTTPException(400, "Reset token is required")
    if len(password) < PASSWORD_MIN_LENGTH:
        raise HTTPException(422, f"password must be at least {PASSWORD_MIN_LENGTH} characters")

    cutoff = datetime.now(timezone.utc) - timedelta(minutes=RESET_TTL_MINUTES)
    record = (
        db.query(PasswordResetToken)
        .filter(PasswordResetToken.token_hash == _hash_token(token))
        .filter(PasswordResetToken.created_at > cutoff)
        .first()
    )
    user = None
    if record:
        user = db.query(User).filter(User.id == record.user_id).first()
    if not user:
        raise HTTPException(400, "This reset link is not valid or has expired")

    user.password_hash = hash_password(password)
    # The link works once, and every old login session ends.
    db.query(PasswordResetToken).filter(
        PasswordResetToken.user_id == user.id
    ).delete(synchronize_session=False)
    db.query(UserSession).filter(
        UserSession.user_id == user.id
    ).delete(synchronize_session=False)
    db.commit()
    logger.info("Password reset for user %s", user.id)
    return {"message": "Password changed. Log in with your new password."}


# ── User endpoints ─────────────────────────────────────────────────────────


@app.post("/users")
def create_user(request: Request, payload: dict, db: Session = Depends(get_db)):
    window = SIGNUP_WINDOW_MINUTES * 60
    by_ip = _client_key(request, "signup")
    if ratelimit.is_limited(db, by_ip, SIGNUP_MAX_ATTEMPTS, window):
        raise _too_many(db, by_ip, "Too many new accounts from here.", window)
    ratelimit.note(db, by_ip, window)

    name = payload.get("name", "").strip()
    email = payload.get("email", "").strip()
    if not name:
        raise HTTPException(400, "name is required")
    if not email:
        raise HTTPException(400, "email is required")

    existing = db.query(User).filter(User.email == email).first()
    if existing:
        raise HTTPException(409, "A user with this email already exists")

    password = str(payload.get("password", ""))
    if password and len(password) < PASSWORD_MIN_LENGTH:
        raise HTTPException(422, f"password must be at least {PASSWORD_MIN_LENGTH} characters")

    user = User(
        name=name,
        email=email,
        password_hash=hash_password(password) if password else "",
        latitude=payload.get("latitude"),
        longitude=payload.get("longitude"),
    )
    db.add(user)
    db.commit()
    db.refresh(user)
    return _public_user(user)


@app.get("/users")
def list_users(user: User = Depends(current_user)):
    return [_public_user(user)]


@app.get("/users/{user_id}/preferences")
def get_preferences(
    user_id: int,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    _own_user(user_id, user)
    prefs = db.query(UserPreference).filter(UserPreference.user_id == user_id).first()
    if not prefs:
        return {
            "user_id": user_id,
            "preferred_cuisines": [],
            "preferred_price_tiers": [],
            "dietary_restrictions": [],
        }
    return {
        "user_id": prefs.user_id,
        "preferred_cuisines": prefs.preferred_cuisines or [],
        "preferred_price_tiers": prefs.preferred_price_tiers or [],
        "dietary_restrictions": prefs.dietary_restrictions or [],
    }


@app.post("/users/{user_id}/preferences")
def set_preferences(
    user_id: int,
    prefs: dict,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    _own_user(user_id, user)

    record = db.query(UserPreference).filter(UserPreference.user_id == user_id).first()
    if record:
        for field in ("preferred_cuisines", "preferred_price_tiers", "dietary_restrictions"):
            if field in prefs:
                setattr(record, field, prefs[field])
    else:
        record = UserPreference(
            user_id=user_id,
            preferred_cuisines=prefs.get("preferred_cuisines", []),
            preferred_price_tiers=prefs.get("preferred_price_tiers", []),
            dietary_restrictions=prefs.get("dietary_restrictions", []),
        )
        db.add(record)
    db.commit()
    db.refresh(record)
    return {
        "user_id": record.user_id,
        "preferred_cuisines": record.preferred_cuisines or [],
        "preferred_price_tiers": record.preferred_price_tiers or [],
        "dietary_restrictions": record.dietary_restrictions or [],
    }


# ── Recommendation endpoint ────────────────────────────────────────────────


@app.get("/recommendations/{user_id}")
def get_recommendations(
    user_id: int,
    lat: Optional[float] = Query(None),
    lon: Optional[float] = Query(None),
    limit: int = Query(10, ge=1, le=100),
    offset: int = Query(0, ge=0),
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    _own_user(user_id, user)

    user_lat = lat if lat is not None else user.latitude
    user_lon = lon if lon is not None else user.longitude
    if user_lat is None or user_lon is None:
        raise HTTPException(400, "User location is not set; provide lat/lon query params")

    all_restaurants = db.query(Restaurant).all()
    if not all_restaurants:
        return []

    nearby = filter_by_distance(all_restaurants, user_lat, user_lon)

    prefs = db.query(UserPreference).filter(UserPreference.user_id == user_id).first()
    content_scores = compute_similarity_scores(nearby, prefs)

    is_cold = _scorer.is_cold_start(user_id, db)
    if not is_cold:
        svd = _get_svd(db)
        global_mean = db.query(func.avg(Rating.rating)).scalar() or 3.0
        collab_scores = compute_all_predictions(svd, user_id, [r.id for r in nearby], global_mean)
    else:
        collab_scores = {r.id: 3.0 for r in nearby}

    ranked = _scorer.score(
        user_id=user_id,
        restaurant_ids=[r.id for r in nearby],
        collab_scores=collab_scores,
        content_scores=content_scores,
        is_cold=is_cold,
    )

    page = ranked[offset:offset + limit]
    top_ids = [rid for rid, _ in page]
    results = db.query(Restaurant).filter(Restaurant.id.in_(top_ids)).all()
    order_map = {r.id: r for r in results}

    avg_ratings = dict(
        db.query(Rating.restaurant_id, func.avg(Rating.rating))
        .filter(Rating.restaurant_id.in_(top_ids))
        .group_by(Rating.restaurant_id)
        .all()
    )

    return [
        {
            "id": r.id,
            "name": r.name,
            "cuisine_type": r.cuisine_type,
            "price_tier": r.price_tier,
            "dietary_tags": r.dietary_tags,
            "latitude": r.latitude,
            "longitude": r.longitude,
            "description": r.description,
            "score": round(dict(page).get(r.id, 0), 4),
            "average_rating": round(float(avg_ratings.get(r.id, 0)), 2) if avg_ratings.get(r.id) else None,
        }
        for r in (order_map[rid] for rid in top_ids if rid in order_map)
    ]


# ── Rating endpoints ───────────────────────────────────────────────────────


@app.post("/ratings")
def submit_rating(
    payload: dict,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    user_id = payload.get("user_id")
    restaurant_id = payload.get("restaurant_id")
    rating_value = payload.get("rating")

    if not all([user_id, restaurant_id, rating_value]):
        raise HTTPException(400, "user_id, restaurant_id, and rating are required")

    _own_user(user_id, user)

    if not (1 <= rating_value <= 5):
        raise HTTPException(422, "rating must be between 1 and 5")

    restaurant = db.query(Restaurant).filter(Restaurant.id == restaurant_id).first()
    if not restaurant:
        raise HTTPException(404, "Restaurant not found")

    existing = db.query(Rating).filter(
        Rating.user_id == user_id,
        Rating.restaurant_id == restaurant_id,
    ).first()
    if existing:
        existing.rating = rating_value
    else:
        db.add(Rating(user_id=user_id, restaurant_id=restaurant_id, rating=rating_value))

    db.commit()
    return {"message": "Rating recorded"}


# ── Restaurant endpoint ────────────────────────────────────────────────────


@app.get("/restaurants")
def list_restaurants(
    offset: int = Query(0, ge=0),
    limit: int = Query(20, ge=1, le=100),
    q: Optional[str] = Query(None),
    db: Session = Depends(get_db),
):
    query = db.query(Restaurant)
    text = (q or "").strip()
    if text:
        escaped = text.lower().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        pattern = f"%{escaped}%"
        query = query.filter(or_(
            func.lower(Restaurant.name).like(pattern, escape="\\"),
            func.lower(Restaurant.cuisine_type).like(pattern, escape="\\"),
        ))
    restaurants = query.order_by(Restaurant.id).offset(offset).limit(limit).all()
    total = query.count()
    avg_ratings = dict(
        db.query(Rating.restaurant_id, func.avg(Rating.rating))
        .filter(Rating.restaurant_id.in_([r.id for r in restaurants]))
        .group_by(Rating.restaurant_id)
        .all()
    )
    return {
        "restaurants": [
        {
            "id": r.id,
            "name": r.name,
            "description": r.description,
            "cuisine_type": r.cuisine_type,
            "price_tier": r.price_tier,
            "dietary_tags": r.dietary_tags,
            "latitude": r.latitude,
            "longitude": r.longitude,
            "average_rating": round(float(avg_ratings.get(r.id, 0)), 2) if avg_ratings.get(r.id) else None,
        }
        for r in restaurants
    ],
    "total": total,
    "has_more": (offset + limit) < total,
}


_GEOCODE_CACHE: dict[tuple[str, str], Optional[str]] = {}
_GEOCODE_LOCK = threading.Lock()
_GEOCODE_LAST = 0.0
_GEOCODE_URL = "https://nominatim.openstreetmap.org/reverse"


def _place_from_address(data: object) -> Optional[str]:
    address = data.get("address") if isinstance(data, dict) else None
    if not isinstance(address, dict):
        return None
    for key in ("city", "town", "village", "municipality", "hamlet", "county", "state", "country"):
        value = str(address.get(key) or "").strip()
        if value and not value.lower().endswith(" ward"):
            return value
    return None


def _reverse_geocode(lat: float, lon: float) -> Optional[str]:
    """Look up a place name. One request per second, as OpenStreetMap asks."""
    global _GEOCODE_LAST
    key = (f"{lat:.3f}", f"{lon:.3f}")
    with _GEOCODE_LOCK:
        if key in _GEOCODE_CACHE:
            return _GEOCODE_CACHE[key]
        wait = 1.0 - (time.monotonic() - _GEOCODE_LAST)
        if wait > 0:
            time.sleep(wait)
        try:
            resp = httpx.get(
                _GEOCODE_URL,
                params={
                    "format": "jsonv2",
                    "lat": key[0],
                    "lon": key[1],
                    "zoom": 10,
                    "addressdetails": 1,
                },
                headers={"User-Agent": "FlavorMatch/1.0"},
                timeout=5.0,
            )
            if resp.status_code != 200:
                return None
            place = _place_from_address(resp.json())
        except Exception:
            return None
        finally:
            _GEOCODE_LAST = time.monotonic()
        if len(_GEOCODE_CACHE) >= 500:
            _GEOCODE_CACHE.clear()
        _GEOCODE_CACHE[key] = place
        return place


@app.get("/geocode")
def reverse_geocode(
    lat: float = Query(..., ge=-90, le=90),
    lon: float = Query(..., ge=-180, le=180),
    user: User = Depends(current_user),
):
    return {"place": _reverse_geocode(lat, lon)}


@app.get("/restaurants/{restaurant_id}")
def get_restaurant(restaurant_id: int, db: Session = Depends(get_db)):
    restaurant = db.query(Restaurant).filter(Restaurant.id == restaurant_id).first()
    if not restaurant:
        raise HTTPException(404, "Restaurant not found")

    avg_rating = db.query(func.avg(Rating.rating)).filter(
        Rating.restaurant_id == restaurant_id
    ).scalar()

    return {
        "id": restaurant.id,
        "name": restaurant.name,
        "description": restaurant.description,
        "cuisine_type": restaurant.cuisine_type,
        "price_tier": restaurant.price_tier,
        "dietary_tags": restaurant.dietary_tags,
        "latitude": restaurant.latitude,
        "longitude": restaurant.longitude,
        "average_rating": round(float(avg_rating), 2) if avg_rating else None,
    }
