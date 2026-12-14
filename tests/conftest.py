"""
Pytest fixtures — in-memory SQLite for testing.
JSON columns ensure cross-DB compatibility with PostgreSQL.
"""
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app import ratelimit
from app.database import Base, get_db
from app.seed_data import (
    DEMO_PASSWORD,
    _create_users,
    _create_restaurants,
    _create_ratings,
    _create_preferences,
)

TEST_ENGINE = create_engine(
    "sqlite:///:memory:",
    connect_args={"check_same_thread": False},
    poolclass=StaticPool,
    echo=False,
)
TestSessionLocal = sessionmaker(bind=TEST_ENGINE, autoflush=False)


def _override_get_db():
    db = TestSessionLocal()
    try:
        yield db
    finally:
        db.close()


@pytest.fixture(autouse=True)
def setup_db():
    """Create tables and seed data before each test."""
    ratelimit.reset()
    Base.metadata.create_all(bind=TEST_ENGINE)
    db = TestSessionLocal()
    _create_users(db)
    _create_restaurants(db)
    _create_ratings(db)
    _create_preferences(db)
    db.commit()
    db.close()
    yield
    Base.metadata.drop_all(bind=TEST_ENGINE)


@pytest.fixture
def db():
    """A session on the same in-memory database the app uses."""
    session = TestSessionLocal()
    try:
        yield session
    finally:
        session.close()


@pytest.fixture
def client():
    from app.main import app
    from app.database import get_db as original_get_db
    app.dependency_overrides[original_get_db] = _override_get_db
    with TestClient(app) as c:
        yield c


@pytest.fixture
def auth(client):
    """Headers for the first seeded person (Alice, id 1)."""
    resp = client.post(
        "/auth/login",
        json={"email": "alice@example.com", "password": DEMO_PASSWORD},
    )
    assert resp.status_code == 200
    return {"Authorization": f"Bearer {resp.json()['token']}"}
