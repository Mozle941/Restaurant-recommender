# Restaurant Recommendation System

Hybrid recommender engine combining collaborative filtering (Surprise SVD) and content-based scoring (TF-IDF + cosine similarity) over a PostgreSQL store, exposed via FastAPI.

## Stack

| Layer        | Technology                                    |
| ------------ | --------------------------------------------- |
| API          | FastAPI                                       |
| ML           | scikit-learn (content), Surprise (collab)     |
| Database     | PostgreSQL + SQLAlchemy                       |
| Python       | 3.11+                                         |

## Setup

**1. Clone / enter the project directory.**

**2. Create a virtual environment and install dependencies.**

```bash
python -m venv .venv
source .venv/bin/activate      # Linux/macOS
.venv\Scripts\activate         # Windows
pip install -r requirements.txt
```

**3. Create a PostgreSQL database.**

```sql
CREATE DATABASE restaurant_recommender;
```

**4. Configure environment variables.**

Copy `.env.example` to `.env` and adjust accordingly:

```bash
cp .env.example .env
```

Minimum required variable:

```
DATABASE_URL=postgresql://user:password@localhost:5432/restaurant_recommender
```

**5. Run the application.**

```bash
python -m uvicorn app.main:app --reload
```

The API is available at [http://localhost:8000](http://localhost:8000).  
Interactive docs at [http://localhost:8000/docs](http://localhost:8000/docs).

## Local development with Docker Compose

Docker Compose starts the FastAPI app and PostgreSQL, waits for the database healthcheck, and mounts the project into the app container for reload-on-change development. The Compose configuration supplies local development credentials; do not reuse them in production.

```bash
docker compose up --build
```

The API is available at [http://localhost:8000](http://localhost:8000), with interactive docs at [http://localhost:8000/docs](http://localhost:8000/docs). Stop the stack with `Ctrl+C`; run `docker compose down` to remove the containers. The PostgreSQL data volume is preserved. To delete that local database data as well, run `docker compose down -v`.

## Endpoints

| Method | Path                               | Description                           |
| ------ | ---------------------------------- | ------------------------------------- |
| POST   | `/users/{user_id}/preferences`     | Set or update user cuisine/price/diet |
| GET    | `/recommendations/{user_id}`       | Get ranked restaurant recommendations |
| POST   | `/ratings`                         | Submit a 1–5 rating for a restaurant  |
| GET    | `/restaurants/{id}`                | Get restaurant details + avg rating   |

## Configuration

| Env Variable           | Default       | Description                               |
| ---------------------- | ------------- | ----------------------------------------- |
| `COLLAB_WEIGHT`        | `0.6`         | Collaborative filtering weight in hybrid  |
| `CONTENT_WEIGHT`       | `0.4`         | Content-based weight in hybrid            |
| `COLD_START_MIN_RATINGS` | `2`         | Min ratings before collab kicks in        |
| `MAX_DISTANCE_KM`      | `25.0`        | Max restaurant distance from user (km)    |

## Testing

```bash
pytest tests/ -v
```

## Hybrid Scoring Formula

```
final_score = α × (collab_pred / 5.0) + β × content_sim
    α + β = 1.0   (default α=0.6, β=0.4)
```

Cold-start users (< 2 ratings) receive pure content-based scores (α=0, β=1).
