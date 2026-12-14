import csv
import os
import tempfile

# scikit-surprise creates its built-in dataset directory during import. Vercel's
# function home is read-only, so direct its data folder to writable /tmp.
if os.environ.get("VERCEL") == "1" or os.environ.get("VERCEL_ENV"):
    os.environ.setdefault(
        "SURPRISE_DATA_FOLDER", os.path.join(tempfile.gettempdir(), "surprise_data")
    )

from surprise import Dataset, Reader, SVD

from sqlalchemy.orm import Session
from app.models import Rating
from app.database import SessionLocal


def _build_survey_data(ratings: list[Rating]) -> list[tuple[int, int, float]]:
    return [(r.user_id, r.restaurant_id, float(r.rating)) for r in ratings]


def train_svd(session: Session | None = None) -> SVD | None:
    """Train an SVD model on all ratings stored in the database."""
    db = session or SessionLocal()
    try:
        ratings = db.query(Rating).all()
    finally:
        if session is None:
            db.close()

    if len(ratings) < 2:
        return None

    data = _build_survey_data(ratings)
    reader = Reader(rating_scale=(1, 5), sep=",")

    handle, path = tempfile.mkstemp(suffix=".csv", text=True)
    try:
        with os.fdopen(handle, "w", newline="") as file:
            writer = csv.writer(file, lineterminator="\n")
            writer.writerows(data)
        dataset = Dataset.load_from_file(path, reader=reader)
        svd = SVD(n_factors=50, n_epochs=20, random_state=42)
        svd.fit(dataset.build_full_trainset())
        return svd
    finally:
        os.remove(path)


def predict_rating(svd: SVD | None, user_id: int, restaurant_id: int, global_mean: float = 3.0) -> float:
    """Return predicted rating (1–5) for a (user, restaurant) pair.

    Falls back to *global_mean* when no model is available.
    """
    if svd is None:
        return global_mean
    try:
        pred = svd.predict(uid=user_id, iid=restaurant_id, r_ui=None)
        return float(pred.est)
    except Exception:
        return global_mean


def compute_all_predictions(
    svd: SVD,
    user_id: int,
    restaurant_ids: list[int],
    global_mean: float = 3.0,
) -> dict[int, float]:
    """Return {restaurant_id: predicted_rating} for every given restaurant."""
    return {
        rid: predict_rating(svd, user_id, rid, global_mean)
        for rid in restaurant_ids
    }
