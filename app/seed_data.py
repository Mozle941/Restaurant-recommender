"""
SYNTHETIC SEED DATA — for local testing / development only.
Do not use in production.
"""
import random
from datetime import datetime, timezone

from sqlalchemy.orm import Session
from app.database import SessionLocal, engine, Base
from app.models import User, Restaurant, Rating, UserPreference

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

# Roughly Manhattan / NYC coordinates
LAT_CENTER, LON_CENTER = 40.7580, -73.9855


def _jitter(base: float, spread: float = 0.025) -> float:
    return base + random.uniform(-spread, spread)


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
    names = ["Alice", "Bob", "Charlie", "Diana", "Eve", "Frank", "Grace", "Hank"]
    for i, name in enumerate(names):
        db.add(User(
            name=name,
            email=f"{name.lower()}@example.com",
            latitude=_jitter(LAT_CENTER),
            longitude=_jitter(LON_CENTER),
        ))


def _create_restaurants(db: Session):
    if db.query(Restaurant).count() > 0:
        return
    for i, name in enumerate(RESTAURANT_NAMES):
        cuisine = CUISINES[i % len(CUISINES)]
        price = random.choice(PRICE_TIERS)
        tags = random.sample(DIETARY_TAGS, k=random.randint(0, 3))
        db.add(Restaurant(
            name=name,
            description=f"A lovely {cuisine.lower()} restaurant offering an authentic dining experience.",
            cuisine_type=cuisine,
            price_tier=price,
            dietary_tags=tags,
            latitude=_jitter(LAT_CENTER),
            longitude=_jitter(LON_CENTER),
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
