"""
Minimal end-to-end tests — one per endpoint.
Assumes conftest handles DB setup/teardown.
"""
import pytest


class TestSetPreferences:
    def test_set_preferences(self, client):
        resp = client.post("/users/1/preferences", json={
            "preferred_cuisines": ["Italian", "Japanese"],
            "preferred_price_tiers": ["$$"],
            "dietary_restrictions": ["vegetarian"],
        })
        assert resp.status_code == 200
        data = resp.json()
        assert data["user_id"] == 1
        assert "Italian" in data["preferred_cuisines"]

    def test_set_preferences_user_not_found(self, client):
        resp = client.post("/users/999/preferences", json={
            "preferred_cuisines": ["Italian"],
        })
        assert resp.status_code == 404


class TestRecommendations:
    def test_recommendations(self, client):
        resp = client.get("/recommendations/1?lat=40.7580&lon=-73.9855&limit=5")
        assert resp.status_code == 200
        data = resp.json()
        assert isinstance(data, list)
        if data:  # if there are nearby restaurants
            assert "id" in data[0]
            assert "name" in data[0]
            assert "score" in data[0]

    def test_recommendations_without_location(self, client):
        # Users have stored locations in seed data, so the API falls back
        # to the user's stored lat/lon and returns 200.
        resp = client.get("/recommendations/1")
        assert resp.status_code == 200
        assert isinstance(resp.json(), list)

    def test_recommendations_user_not_found(self, client):
        resp = client.get("/recommendations/999")
        assert resp.status_code == 404


class TestSubmitRating:
    def test_submit_rating(self, client):
        resp = client.post("/ratings", json={
            "user_id": 1,
            "restaurant_id": 1,
            "rating": 4,
        })
        assert resp.status_code == 200
        assert resp.json()["message"] == "Rating recorded"

    def test_submit_rating_out_of_range(self, client):
        resp = client.post("/ratings", json={
            "user_id": 1,
            "restaurant_id": 1,
            "rating": 6,
        })
        assert resp.status_code == 422

    def test_submit_rating_invalid_user(self, client):
        resp = client.post("/ratings", json={
            "user_id": 999,
            "restaurant_id": 1,
            "rating": 3,
        })
        assert resp.status_code == 404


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
