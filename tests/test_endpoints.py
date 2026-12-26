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
    RESET_TTL_MINUTES,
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
    def test_hits_live_in_the_database_and_clear(self, db):
        ratelimit.note(db, "ip:1", 60)
        ratelimit.note(db, "ip:1", 60)
        assert ratelimit.is_limited(db, "ip:1", 2, 60)
        assert ratelimit.retry_after(db, "ip:1", 60) > 0

        ratelimit.clear(db, "ip:1")
        assert not ratelimit.is_limited(db, "ip:1", 2, 60)

    def test_old_hits_are_ignored_and_deleted(self, db):
        from app.models import RateLimitHit

        old = RateLimitHit(
            key="ip:old",
            hit_at=datetime.now(timezone.utc) - timedelta(hours=25),
        )
        db.add(old)
        db.commit()
        assert not ratelimit.is_limited(db, "ip:old", 1, 60)

        ratelimit.note(db, "ip:new", 60)
        db.expire_all()
        assert db.query(RateLimitHit).filter(RateLimitHit.key == "ip:old").count() == 0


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


class TestPasswordReset:
    def _request_link(self, client, monkeypatch, email="alice@example.com"):
        sent = []
        monkeypatch.setattr(
            "app.email.send_password_reset",
            lambda to, token: sent.append((to, token)),
        )
        resp = client.post("/auth/forgot-password", json={"email": email})
        assert resp.status_code == 200
        return resp, sent

    def test_unknown_email_gets_the_same_answer_and_no_email(self, client, monkeypatch):
        resp, sent = self._request_link(client, monkeypatch, "nobody@example.com")
        assert resp.json() == {
            "message": "If this email has an account, a reset link is on its way."
        }
        assert sent == []

    def test_reset_changes_the_password_and_the_link_works_once(self, client, monkeypatch):
        _, sent = self._request_link(client, monkeypatch)
        assert len(sent) == 1
        to, token = sent[0]
        assert to == "alice@example.com"

        resp = client.post(
            "/auth/reset-password", json={"token": token, "password": "newpassword1"}
        )
        assert resp.status_code == 200

        old = client.post(
            "/auth/login", json={"email": "alice@example.com", "password": "flavormatch123"}
        )
        assert old.status_code == 401
        new = client.post(
            "/auth/login", json={"email": "alice@example.com", "password": "newpassword1"}
        )
        assert new.status_code == 200

        again = client.post(
            "/auth/reset-password", json={"token": token, "password": "anotherpass1"}
        )
        assert again.status_code == 400

    def test_reset_ends_old_sessions(self, client, auth, monkeypatch):
        assert client.get("/auth/me", headers=auth).status_code == 200
        _, sent = self._request_link(client, monkeypatch)
        token = sent[0][1]
        resp = client.post(
            "/auth/reset-password", json={"token": token, "password": "newpassword1"}
        )
        assert resp.status_code == 200
        assert client.get("/auth/me", headers=auth).status_code == 401

    def test_expired_link_and_short_password_are_refused(self, client, db, monkeypatch):
        from app.models import PasswordResetToken

        _, sent = self._request_link(client, monkeypatch)
        token = sent[0][1]
        short = client.post(
            "/auth/reset-password", json={"token": token, "password": "short"}
        )
        assert short.status_code == 422

        row = db.query(PasswordResetToken).one()
        row.created_at = datetime.now(timezone.utc) - timedelta(minutes=RESET_TTL_MINUTES + 1)
        db.commit()
        expired = client.post(
            "/auth/reset-password", json={"token": token, "password": "newpassword1"}
        )
        assert expired.status_code == 400
