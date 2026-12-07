import numpy as np
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.metrics.pairwise import cosine_similarity

from app.models import Restaurant, UserPreference

DIETARY_TAXONOMY = [
    "vegetarian", "vegan", "gluten-free", "dairy-free",
    "keto", "halal", "kosher", "nut-free",
]


def _build_restaurant_feature_text(restaurant: Restaurant) -> str:
    parts = [
        restaurant.cuisine_type,
        restaurant.price_tier,
        restaurant.description or "",
    ]
    if restaurant.dietary_tags:
        parts.extend(tag for tag in restaurant.dietary_tags if tag in DIETARY_TAXONOMY)
    return " ".join(parts).lower()


def _build_preference_query_text(prefs: UserPreference) -> str:
    parts = []
    if prefs.preferred_cuisines:
        parts.extend(prefs.preferred_cuisines)
    if prefs.preferred_price_tiers:
        parts.extend(prefs.preferred_price_tiers)
    if prefs.dietary_restrictions:
        parts.extend(r for r in prefs.dietary_restrictions if r in DIETARY_TAXONOMY)
    return " ".join(parts).lower()


def compute_similarity_scores(
    restaurants: list[Restaurant],
    prefs: UserPreference | None = None,
) -> dict[int, float]:
    """Return {restaurant_id: cosine_similarity} for all restaurants.

    If *prefs* is provided, similarity is measured against the user's stated
    preferences.  Otherwise a uniform score of 1.0 is returned for every
    restaurant (neutral content signal).
    """
    if not restaurants:
        return {}

    if prefs is None:
        return {r.id: 1.0 for r in restaurants}

    restaurant_texts = [_build_restaurant_feature_text(r) for r in restaurants]
    query_text = _build_preference_query_text(prefs)

    if not query_text.strip():
        return {r.id: 1.0 for r in restaurants}

    all_texts = restaurant_texts + [query_text]
    vectorizer = TfidfVectorizer(stop_words="english")
    tfidf_matrix = vectorizer.fit_transform(all_texts)

    restaurant_vectors = tfidf_matrix[:-1]
    query_vector = tfidf_matrix[-1:]

    sims = cosine_similarity(query_vector, restaurant_vectors).flatten()
    return {r.id: float(sim) for r, sim in zip(restaurants, sims)}
