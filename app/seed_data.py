"""
SYNTHETIC SEED DATA — for local testing / development only.
Do not use in production.
"""
import math
import random
from datetime import datetime, timezone

from sqlalchemy import func
from sqlalchemy.orm import Session
from app.database import SessionLocal, engine, Base
from app.auth import hash_password, verify_password
from app.models import User, UserSession, Restaurant, Rating, UserPreference, PasswordResetToken

# Every seeded person gets this password so the login page works locally.
DEMO_PASSWORD = "flavormatch123"
DEMO_NAMES = ("Alice", "Bob", "Charlie", "Diana", "Eve", "Frank", "Grace", "Hank")
DEMO_EMAILS = tuple(f"{name.lower()}@example.com" for name in DEMO_NAMES)
DEMO_EMAIL = DEMO_EMAILS[0]

random.seed(42)

CUISINES = [
    "Italian", "Mexican", "Japanese", "Chinese", "Indian",
    "Thai", "French", "American", "Greek", "Korean",
    "Vietnamese", "Middle Eastern", "Spanish", "Brazilian", "Caribbean",
]

PRICE_TIERS = ["$", "$$", "$$$", "$$$$"]

DIETARY_TAGS = [
    "vegetarian", "vegan", "gluten-free", "dairy-free",
    "keto", "halal", "kosher", "nut-free",
]

RESTAURANT_NAMES = [
    "Golden Spoon", "Pasta Paradiso", "Sakura Sushi", "Dragon Wok",
    "Tandoori Flame", "Mango Tree", "Le Bistro", "Burger Barn",
    "Olive Grove", "Seoul BBQ", "Pho Heaven", "Falafel King",
    "Tapas Bar", "Rio Grill", "Caribbean Spice",
]

# Central Nairobi coordinates
LAT_CENTER, LON_CENTER = -1.2921, 36.8219

# Restaurants sit in three rings around the centre, so each distance band
# (5 km, 10 km, 25 km) keeps a different set of them.
DISTANCE_RINGS = [(1.0, 4.5), (6.0, 9.0), (11.0, 24.0)]
RING_SIZES = (7, 5, 3)


def _ring_point(min_km: float, max_km: float) -> tuple[float, float]:
    distance = random.uniform(min_km, max_km)
    bearing = random.uniform(0, 2 * math.pi)
    dlat = math.cos(bearing) * distance / 111.32
    dlon = math.sin(bearing) * distance / (111.32 * math.cos(math.radians(LAT_CENTER)))
    return round(LAT_CENTER + dlat, 6), round(LON_CENTER + dlon, 6)


def init_db():
    Base.metadata.create_all(bind=engine)


def create_seed_data():
    db = SessionLocal()
    try:
        _create_users(db)
        _create_restaurants(db)
        _create_ratings(db)
        _create_preferences(db)
        db.commit()
    finally:
        db.close()


def _create_users(db: Session):
    if db.query(User).count() > 0:
        return
    for name, email in zip(DEMO_NAMES, DEMO_EMAILS):
        lat, lon = _ring_point(0.5, 2.0)
        db.add(User(
            name=name,
            email=email,
            password_hash=hash_password(DEMO_PASSWORD),
            latitude=lat,
            longitude=lon,
        ))


def remove_demo_accounts() -> int:
    """Delete the seed people when demo mode is off.

    A seed account is removed only when its email is a demo email and its
    password is still the demo password, so a real account is never touched.
    """
    db = SessionLocal()
    removed = 0
    try:
        users = db.query(User).filter(func.lower(User.email).in_(DEMO_EMAILS)).all()
        for user in users:
            if not verify_password(DEMO_PASSWORD, user.password_hash or ""):
                continue
            db.query(Rating).filter(Rating.user_id == user.id).delete(synchronize_session=False)
            db.query(UserPreference).filter(UserPreference.user_id == user.id).delete(synchronize_session=False)
            db.query(UserSession).filter(UserSession.user_id == user.id).delete(synchronize_session=False)
            db.query(PasswordResetToken).filter(PasswordResetToken.user_id == user.id).delete(synchronize_session=False)
            db.delete(user)
            removed += 1
        db.commit()
    finally:
        db.close()
    return removed


def _create_restaurants(db: Session):
    if db.query(Restaurant).count() > 0:
        return
    for i, name in enumerate(RESTAURANT_NAMES):
        cuisine = CUISINES[i % len(CUISINES)]
        price = random.choice(PRICE_TIERS)
        tags = random.sample(DIETARY_TAGS, k=random.randint(0, 3))
        ring = 0 if i < RING_SIZES[0] else 1 if i < sum(RING_SIZES[:2]) else 2
        lat, lon = _ring_point(*DISTANCE_RINGS[ring])
        db.add(Restaurant(
            name=name,
            description=f"A lovely {cuisine.lower()} restaurant offering an authentic dining experience.",
            cuisine_type=cuisine,
            price_tier=price,
            dietary_tags=tags,
            latitude=lat,
            longitude=lon,
        ))


def _create_ratings(db: Session):
    if db.query(Rating).count() > 0:
        return
    users = db.query(User).all()
    restaurants = db.query(Restaurant).all()
    for user in users:
        sampled = random.sample(restaurants, k=random.randint(3, len(restaurants)))
        for rest in sampled:
            db.add(Rating(
                user_id=user.id,
                restaurant_id=rest.id,
                rating=random.randint(1, 5),
            ))


def _create_preferences(db: Session):
    if db.query(UserPreference).count() > 0:
        return
    users = db.query(User).all()
    for user in users:
        cuisines = random.sample(CUISINES, k=random.randint(1, 3))
        tiers = random.sample(PRICE_TIERS, k=random.randint(1, 2))
        diets = random.sample(DIETARY_TAGS, k=random.randint(0, 2))
        db.add(UserPreference(
            user_id=user.id,
            preferred_cuisines=cuisines,
            preferred_price_tiers=tiers,
            dietary_restrictions=diets,
        ))


if __name__ == "__main__":
    print("Initializing database schema...")
    init_db()
    print("Creating seed data...")
    create_seed_data()
    print("Done.")
