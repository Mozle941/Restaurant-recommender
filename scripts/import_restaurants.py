"""Load restaurants from a CSV file into the database.

Usage:
    python scripts/import_restaurants.py path/to/restaurants.csv

The CSV needs these columns: name, cuisine_type, price_tier, latitude, longitude.
Optional columns: description, dietary_tags (separate tags with ";").
A row that matches an existing restaurant name and location is skipped.
If any row is not valid, the script adds nothing and prints the errors.
"""
import csv
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app.database import Base, SessionLocal, engine
from app.models import Restaurant

PRICE_TIERS = {"$", "$$", "$$$", "$$$$"}
REQUIRED_COLUMNS = ("name", "cuisine_type", "price_tier", "latitude", "longitude")


def _key(name: str, lat: float, lon: float) -> tuple:
    return name.strip().casefold(), round(lat, 5), round(lon, 5)


def _parse_row(row: dict, line: int) -> tuple:
    name = (row.get("name") or "").strip()
    if not name:
        return None, f"line {line}: name is empty"
    cuisine = (row.get("cuisine_type") or "").strip()
    if not cuisine:
        return None, f"line {line}: cuisine_type is empty"
    price = (row.get("price_tier") or "").strip()
    if price not in PRICE_TIERS:
        return None, f"line {line}: price_tier must be $, $$, $$$ or $$$$"
    try:
        lat = float((row.get("latitude") or "").strip())
        lon = float((row.get("longitude") or "").strip())
    except ValueError:
        return None, f"line {line}: latitude and longitude must be numbers"
    if not -90 <= lat <= 90 or not -180 <= lon <= 180:
        return None, f"line {line}: latitude or longitude is out of range"
    tags = [
        tag.strip().lower()
        for tag in (row.get("dietary_tags") or "").split(";")
        if tag.strip()
    ]
    return {
        "name": name,
        "description": (row.get("description") or "").strip() or None,
        "cuisine_type": cuisine,
        "price_tier": price,
        "dietary_tags": tags,
        "latitude": lat,
        "longitude": lon,
    }, None


def import_file(path: Path, db) -> tuple:
    with path.open(newline="", encoding="utf-8-sig") as f:
        reader = csv.DictReader(f)
        columns = set(reader.fieldnames or [])
        missing = [c for c in REQUIRED_COLUMNS if c not in columns]
        if missing:
            raise ValueError("CSV is missing columns: " + ", ".join(missing))
        seen = {
            _key(r.name, r.latitude, r.longitude)
            for r in db.query(Restaurant).all()
        }
        new_rows = []
        errors = []
        skipped = 0
        for row in reader:
            data, error = _parse_row(row, reader.line_num)
            if error:
                errors.append(error)
                continue
            key = _key(data["name"], data["latitude"], data["longitude"])
            if key in seen:
                skipped += 1
                continue
            seen.add(key)
            new_rows.append(data)
    if errors:
        raise ValueError("\n".join(errors))
    for data in new_rows:
        db.add(Restaurant(**data))
    return len(new_rows), skipped


def main() -> int:
    if len(sys.argv) != 2:
        print(
            "Usage: python scripts/import_restaurants.py restaurants.csv",
            file=sys.stderr,
        )
        return 1
    path = Path(sys.argv[1])
    if not path.is_file():
        print(f"File not found: {path}", file=sys.stderr)
        return 1
    Base.metadata.create_all(bind=engine)
    db = SessionLocal()
    try:
        added, skipped = import_file(path, db)
        db.commit()
    except ValueError as exc:
        db.rollback()
        print(str(exc), file=sys.stderr)
        return 1
    finally:
        db.close()
    print(f"Added {added} restaurants. Skipped {skipped} rows that already exist.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
