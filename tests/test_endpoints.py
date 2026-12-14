"""
Minimal end-to-end tests — one per endpoint.
Assumes conftest handles DB setup/teardown.
"""
from datetime import datetime, timedelta, timezone

import pytest

from fastapi.testclient import TestClient

from app import ratelimit
from app.config import (
    LOGIN_EMAIL_MAX_FAILURES,
    LOGIN_MAX_FAILURES,
    SESSION_TTL_HOURS,
    SIGNUP_MAX_ATTEMPTS,
)
from app.models import UserSession


class TestAuth:
    def test_login_returns_session_token(self, client):
        resp = client.post(
            "/auth/login",
            json={"email": "alice@example.com", "password": "flavormatch123"},
        )
        assert resp.status_code == 200
        data = resp.json()
        assert data["token"]
        assert data["user"]["name"] == "Alice"

    def test_login_wrong_password(self, client):
        resp = client.post(
            "/auth/login",
            json={"email": "alice@example.com", "password": "nope"},
        )
        assert resp.status_code == 401

    def test_me_without_token(self, client):
        assert client.get("/auth/me").status_code == 401

    def test_me_with_token(self, client, auth):
        resp = client.get("/auth/me", headers=auth)
        assert resp.status_code == 200
        assert resp.json()["email"] == "alice@example.com"

    def test_logout_ends_the_session(self, client, auth):
        assert client.post("/auth/logout", headers=auth).status_code == 200
        assert client.get("/auth/me", headers=auth).status_code == 401

    def test_expired_session_gets_401_and_next_login_deletes_it(self, client, auth, db):
        row = db.query(UserSession).one()
        row.created_at = datetime.now(timezone.utc) - timedelta(hours=SESSION_TTL_HOURS + 1)
        db.commit()

        assert client.get("/auth/me", headers=auth).status_code == 401

        resp = client.post(
            "/auth/login",
            json={"email": "alice@example.com", "password": "flavormatch123"},
        )
        assert resp.status_code == 200

        db.expire_all()
        cutoff = datetime.now(timezone.utc) - timedelta(hours=SESSION_TTL_HOURS)
        assert db.query(UserSession).filter(UserSession.created_at <= cutoff).count() == 0
        # The expired row is gone and the new login left one row behind.
        assert db.query(UserSession).count() == 1

    def test_repeated_failed_logins_are_blocked(self, client):
        wrong = {"email": "alice@example.com", "password": "nope"}
        for _ in range(LOGIN_MAX_FAILURES):
            assert client.post("/auth/login", json=wrong).status_code == 401

        # The right password does not get in while the IP is over the limit.
        resp = client.post(
            "/auth/login",
            json={"email": "alice@example.com", "password": "flavormatch123"},
        )
        assert resp.status_code == 429
        assert int(resp.headers["retry-after"]) > 0
        assert "Too many failed logins" in resp.json()["detail"]

    def test_login_limit_for_each_email_blocks_many_ips(self, client):
        from app.main import app

        def from_ip(host):
            return TestClient(app, client=(host, 50000))

        wrong = {"email": "alice@example.com", "password": "nope"}
        for index in range(LOGIN_EMAIL_MAX_FAILURES):
            # A new address each time, so only the email count grows.
            assert from_ip(f"10.0.0.{index}").post("/auth/login", json=wrong).status_code == 401

        fresh = from_ip("10.0.0.200")
        resp = fresh.post(
            "/auth/login",
            json={"email": "alice@example.com", "password": "flavormatch123"},
        )
        assert resp.status_code == 429
        assert "this email" in resp.json()["detail"]
        assert int(resp.headers["retry-after"]) > 0

    def test_good_login_clears_failed_logins(self, client):
        wrong = {"email": "alice@example.com", "password": "nope"}
        for _ in range(LOGIN_MAX_FAILURES - 1):
            assert client.post("/auth/login", json=wrong).status_code == 401
        assert client.post(
            "/auth/login",
            json={"email": "alice@example.com", "password": "flavormatch123"},
        ).status_code == 200

        # The count starts again, so the next try is still a plain 401.
        assert client.post("/auth/login", json=wrong).status_code == 401

    def test_users_returns_only_the_session_user(self, client, auth):
        resp = client.get("/users", headers=auth)
        assert resp.status_code == 200
        assert [u["email"] for u in resp.json()] == ["alice@example.com"]


class TestSetPreferences:
    def test_set_preferences(self, client, auth):
        resp = client.post("/users/1/preferences", headers=auth, json={
            "preferred_cuisines": ["Italian", "Japanese"],
            "preferred_price_tiers": ["$$"],
            "dietary_restrictions": ["vegetarian"],
        })
        assert resp.status_code == 200
        data = resp.json()
        assert data["user_id"] == 1
        assert "Italian" in data["preferred_cuisines"]

    def test_set_preferences_other_user_forbidden(self, client, auth):
        resp = client.post("/users/999/preferences", headers=auth, json={
            "preferred_cuisines": ["Italian"],
        })
        assert resp.status_code == 403

    def test_set_preferences_without_token(self, client):
        resp = client.post("/users/1/preferences", json={"preferred_cuisines": ["Italian"]})
        assert resp.status_code == 401


class TestRecommendations:
    def test_recommendations(self, client, auth):
        resp = client.get("/recommendations/1?lat=40.7580&lon=-73.9855&limit=5", headers=auth)
        assert resp.status_code == 200
        data = resp.json()
        assert isinstance(data, list)
        if data:  # if there are nearby restaurants
            assert "id" in data[0]
            assert "name" in data[0]
            assert "score" in data[0]

    def test_recommendations_without_location(self, client, auth):
        # Users have stored locations in seed data, so the API falls back
        # to the user's stored lat/lon and returns 200.
        resp = client.get("/recommendations/1", headers=auth)
        assert resp.status_code == 200
        assert isinstance(resp.json(), list)

    def test_recommendations_other_user_forbidden(self, client, auth):
        resp = client.get("/recommendations/999", headers=auth)
        assert resp.status_code == 403

    def test_recommendations_without_token(self, client):
        assert client.get("/recommendations/1").status_code == 401


class TestSubmitRating:
    def test_submit_rating(self, client, auth):
        resp = client.post("/ratings", headers=auth, json={
            "user_id": 1,
            "restaurant_id": 1,
            "rating": 4,
        })
        assert resp.status_code == 200
        assert resp.json()["message"] == "Rating recorded"

    def test_submit_rating_out_of_range(self, client, auth):
        resp = client.post("/ratings", headers=auth, json={
            "user_id": 1,
            "restaurant_id": 1,
            "rating": 6,
        })
        assert resp.status_code == 422

    def test_submit_rating_other_user_forbidden(self, client, auth):
        resp = client.post("/ratings", headers=auth, json={
            "user_id": 999,
            "restaurant_id": 1,
            "rating": 3,
        })
        assert resp.status_code == 403


class TestCreateUser:
    def test_create_user(self, client):
        resp = client.post("/users", json={
            "name": "Test User",
            "email": "testuser@example.com",
            "latitude": 40.7128,
            "longitude": -74.0060,
        })
        assert resp.status_code == 200
        data = resp.json()
        assert data["name"] == "Test User"
        assert data["email"] == "testuser@example.com"
        assert data["latitude"] == 40.7128
        assert "id" in data

    def test_create_user_missing_name(self, client):
        resp = client.post("/users", json={"email": "nobody@example.com"})
        assert resp.status_code == 400

    def test_create_user_duplicate_email(self, client):
        resp = client.post("/users", json={
            "name": "Alice Dup",
            "email": "alice@example.com",  # already exists in seed data
        })
        assert resp.status_code == 409

    def test_create_user_limit(self, client):
        for index in range(SIGNUP_MAX_ATTEMPTS):
            resp = client.post("/users", json={
                "name": f"New {index}",
                "email": f"new{index}@example.com",
            })
            assert resp.status_code == 200

        resp = client.post("/users", json={
            "name": "One More",
            "email": "onemore@example.com",
        })
        assert resp.status_code == 429
        assert int(resp.headers["retry-after"]) > 0


class TestGetRestaurant:
    def test_get_restaurant(self, client):
        resp = client.get("/restaurants/1")
        assert resp.status_code == 200
        data = resp.json()
        assert data["id"] == 1
        assert "name" in data
        assert "average_rating" in data

    def test_get_restaurant_not_found(self, client):
        resp = client.get("/restaurants/999")
        assert resp.status_code == 404


class TestRateLimitStore:
    def test_store_drops_the_oldest_keys_at_the_cap(self, monkeypatch):
        monkeypatch.setattr(ratelimit, "MAX_KEYS", 3)
        for index in range(5):
            ratelimit.note(f"ip:{index}")

        assert len(ratelimit._events) == 3
        assert "ip:4" in ratelimit._events
        assert "ip:0" not in ratelimit._events


class TestCollaborativeModel:
    def test_train_svd_from_database_ratings(self):
        from app.collaborative import predict_rating, train_svd
        from app.models import Rating
        from tests.conftest import TestSessionLocal

        db = TestSessionLocal()
        try:
            db.add_all([
                Rating(user_id=1, restaurant_id=1, rating=4),
                Rating(user_id=1, restaurant_id=2, rating=5),
            ])
            db.commit()
            model = train_svd(db)
            assert model is not None
            prediction = predict_rating(model, user_id=1, restaurant_id=1)
            assert 1 <= prediction <= 5
        finally:
            db.close()
