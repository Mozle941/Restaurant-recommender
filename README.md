# FlavorMatch — Restaurant Recommendation System

A small web app that suggests restaurants to a person. It combines collaborative filtering (Surprise SVD) with content-based scoring (TF-IDF + cosine similarity). The data lives in PostgreSQL. FastAPI serves both the API and the pages.

**Preview:** [Open FlavorMatch on Vercel](https://restaurant-recommender-liart.vercel.app/)

## What the app does today

- **Landing screen**: the first screen inside the app when nobody is logged in. It has a Get Started button at the bottom. A person who already has a token goes straight to the app.
- **Log in / Sign up**: both forms live in the app, with no page change. Log in takes email and password; sign up takes name, email and password. The app gives back a session token. The token stays valid after a server restart. Old `/welcome` and `/login` links now go to `/`. The Forgot password? link on the Log in form sends a reset link by email.
- **Browse** (`/`): a list of nearby restaurants. You can page through it.
- **Matches**: up to 7 recommendations for you, ranked by the hybrid score, with a map of the results.
- **Location**: after you log in, the app follows your live location with the browser and recommends restaurants near you. The app updates the picks when you move. If you say no, it uses the saved location of your account or Nairobi. If no restaurant is close to you, the matches screen says so.
- **Profile**: your cuisine, price and diet preferences, plus your distance setting.
- **Order** (demo only): a sample checkout. No payment is taken and no price is stored.

## Stack

| Layer        | Technology                                    |
| ------------ | --------------------------------------------- |
| App + API    | FastAPI (serves the API and the static pages) |
| ML           | scikit-learn (content), Surprise (collab)     |
| Database     | PostgreSQL + SQLAlchemy                       |
| Front end    | Plain HTML, CSS and JavaScript                |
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

Use `127.0.0.1` instead of `localhost` on Windows, or the password check can fail.

**5. Run the application.**

```bash
python -m uvicorn app.main:app --reload
```

The app is at [http://localhost:8000](http://localhost:8000). Interactive API docs are at [http://localhost:8000/docs](http://localhost:8000/docs).

On first start the app creates the tables. When `DEMO_MODE` is on, it also adds seed data: 8 people, 15 restaurants and a set of ratings. Later starts skip the seed step. Set `DEMO_MODE=true` in `.env` for local work.

## Load real restaurants

With `DEMO_MODE` off, the app adds no restaurants. Load your own restaurants from a CSV file:

```bash
python scripts/import_restaurants.py path/to/restaurants.csv
```

The script creates the tables if they do not exist yet. It uses the same `DATABASE_URL` as the app.

| Column | Required | Notes |
| ------ | -------- | ----- |
| `name` | Yes | Restaurant name |
| `cuisine_type` | Yes | For example `Italian` or `Thai` |
| `price_tier` | Yes | One of `$`, `$$`, `$$$` or `$$$$` |
| `latitude` | Yes | Number from -90 to 90 |
| `longitude` | Yes | Number from -180 to 180 |
| `description` | No | Short text about the restaurant |
| `dietary_tags` | No | Tags separated by `;`, for example `vegetarian;halal` |

Example file:

```csv
name,description,cuisine_type,price_tier,dietary_tags,latitude,longitude
Mama's Kitchen,Home style food,Kenyan,$$,vegetarian;halal,-1.2921,36.8219
```

A row that has the same name and location as a row in the database is skipped, so you can run the script again with the same file. If a row is not valid, the script adds nothing and prints the line number of each problem. You can also edit the CSV by hand.

## Demo accounts

All 8 seed people share one password:

```
flavormatch123
```

| Name    | Email                |
| ------- | -------------------- |
| Alice   | `alice@example.com`  |
| Bob     | `bob@example.com`    |
| Charlie | `charlie@example.com`|
| Diana   | `diana@example.com`  |
| Eve     | `eve@example.com`    |
| Frank   | `frank@example.com`  |
| Grace   | `grace@example.com`  |
| Hank    | `hank@example.com`   |

The log in form also shows this password when demo mode is on, so the demo works without this file. The seed data is synthetic and for local use only.

Demo mode is on only when `DEMO_MODE` is `true` in the environment. Leave it unset in production. When it is off:

- The app adds no seed data, and the log in form shows no hint. `GET /auth/demo` returns `{"enabled": false}` and sends no password.
- At start, the app deletes the 8 seed accounts that still use the demo password, with their sessions, ratings and preferences. A real account with another password is kept.

## Login and sessions

1. The person signs in on the Log in form inside the app. The app sends `POST /auth/login` with an email and a password.
2. The server compares the password with the stored hash. Passwords use PBKDF2-HMAC-SHA256 with 200,000 steps and a per-user salt. A password needs at least 8 characters.
3. On success the server makes a random token and saves only its SHA-256 hash in the `user_sessions` table. The plain token goes back to the browser.
4. The browser keeps the token in `localStorage` under `flavormatch.token`. Each API call sends it as `Authorization: Bearer <token>`.
5. The server finds your session row from the token hash, then gives you the matching user. A missing or unknown token gets `401`.
6. A session ends 168 hours (7 days) after the login. You can change this with `SESSION_TTL_HOURS`. An old token gets `401`, and the app shows the Log in form again with a short message.
7. Expired rows are deleted during the next login, so the table does not grow without limit.
8. Logout calls `POST /auth/logout` and deletes that session row. The token stops working at once.

Because sessions are rows in the database, a server restart keeps people signed in.

## Password reset

1. On the Log in form, the person clicks Forgot password? and types their email.
2. `POST /auth/forgot-password` makes a random token, stores only its SHA-256 hash in the `password_reset_tokens` table, and emails the link `APP_URL/?reset=<token>`. A new request replaces an old link for the same account.
3. The same answer goes out for an email that has an account and an email that does not, so nobody can use this form to find out who has an account.
4. The link opens the app on the Choose a new password form. `POST /auth/reset-password` sets the new password, deletes the token, and ends every old login session for the account. The link works once and ends after `RESET_TTL_MINUTES` (default 30 minutes).
5. The app goes back to the Log in form. The person signs in with the new password. A used or expired link gets `400`. A password with fewer than 8 characters gets `422`.

Email goes out through [Resend](https://resend.com) with the `RESEND_API_KEY` variable. The `EMAIL_FROM` sender must be on a domain that Resend verifies, or use the test sender `onboarding@resend.dev` for your own email address. For local work, set no `RESEND_API_KEY`: the server log then shows the reset link, and no email is sent.

Reset requests are limited for each client IP (`RESET_MAX_ATTEMPTS`, default 5) and for each email (`RESET_EMAIL_MAX_ATTEMPTS`, default 3) in `RESET_WINDOW_MINUTES` (default 15).

## Limits on login and sign-up

A script can guess passwords. To slow it down, the API counts tries for each client IP.

- A failed login counts, for the client IP and for the email address.
- After 5 failures from one IP in 15 minutes, `POST /auth/login` returns `429` with a `Retry-After` header.
- After 10 failures for one email in 15 minutes, `POST /auth/login` returns `429`, even from other IP addresses.
- The right password does not get in until the window passes. A correct login clears both counts.
- `POST /users` (sign-up) takes 10 tries in 60 minutes from one IP, then returns `429`.

Change the numbers with `LOGIN_MAX_FAILURES`, `LOGIN_EMAIL_MAX_FAILURES`, `LOGIN_WINDOW_MINUTES`, `SIGNUP_MAX_ATTEMPTS` and `SIGNUP_WINDOW_MINUTES`.

The counts are rows in the `rate_limit_hits` table, so every server process reads the same counts and a restart keeps them. A correct login deletes both rows for that person. Rows older than 24 hours are deleted during the next counted try, so the table stays small. The limit for each email can lock a person out for 15 minutes if someone else tries their address. The email limit is higher than the IP limit because of this.

You can only read or change your own account. A request for another `user_id` gets `403`.

### Session table

Table `user_sessions`:

| Column       | Type                     | Notes                                  |
| ------------ | ------------------------ | -------------------------------------- |
| `token_hash` | `VARCHAR(64)`, primary key | SHA-256 of the token, hex              |
| `user_id`    | `INTEGER`, not null      | Points to `users.id`; deleted with the user |
| `created_at` | `TIMESTAMPTZ`            | Server time of the login. The session ends `SESSION_TTL_HOURS` later |

### Rate limit table

Table `rate_limit_hits`:

| Column   | Type                     | Notes                                  |
| -------- | ------------------------ | -------------------------------------- |
| `id`     | `INTEGER`, primary key   |                                        |
| `key`    | `VARCHAR(320)`, not null | Counter name, for example `login:<ip>` |
| `hit_at` | `TIMESTAMPTZ`, not null  | Time of the counted try                |

## Endpoints

A token is needed where the table says "Token".

### Auth

| Method | Path            | Access | Description                                     |
| ------ | --------------- | ------ | ----------------------------------------------- |
| POST   | `/auth/login`   | Public | Email + password. Returns `{token, user}`        |
| POST   | `/auth/logout`  | Token  | Deletes the current session row                 |
| GET    | `/auth/me`      | Token  | Returns the signed-in person                    |
| POST   | `/auth/forgot-password` | Public | Send a reset email if the account exists |
| POST   | `/auth/reset-password`  | Public | Set a new password with a reset token    |

### Data

| Method | Path                               | Access | Description                                  |
| ------ | ---------------------------------- | ------ | -------------------------------------------- |
| POST   | `/users`                           | Public | Create an account (name, email, password)    |
| GET    | `/users`                           | Token  | Returns your own account                     |
| GET    | `/users/{user_id}/preferences`     | Token  | Get your cuisine, price and diet preferences |
| POST   | `/users/{user_id}/preferences`     | Token  | Set or update those preferences              |
| GET    | `/recommendations/{user_id}`       | Token  | Ranked recommendations                       |
| POST   | `/ratings`                         | Token  | Submit or change a 1–5 rating                |
| GET    | `/restaurants`                     | Public | Paged restaurant list                        |
| GET    | `/restaurants/{id}`                | Public | One restaurant with its average rating       |

Recommendations accept `lat`, `lon`, `limit` (1–100, default 10) and `offset`. If you send no coordinates, the server uses the saved location of the account.

### Example

```bash
# 1. Sign in and keep the token
TOKEN=$(curl -s -X POST http://localhost:8000/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"alice@example.com","password":"flavormatch123"}' \
  | python -c "import sys, json; print(json.load(sys.stdin)['token'])")

# 2. Find your own user id
ID=$(curl -s http://localhost:8000/auth/me \
  -H "Authorization: Bearer $TOKEN" \
  | python -c "import sys, json; print(json.load(sys.stdin)['id'])")

# 3. Ask for recommendations as that user
curl -s "http://localhost:8000/recommendations/$ID" \
  -H "Authorization: Bearer $TOKEN"
```

## Configuration

| Env Variable             | Default       | Description                               |
| ------------------------ | ------------- | ----------------------------------------- |
| `DATABASE_URL`           | —             | PostgreSQL connection string              |
| `SESSION_TTL_HOURS`      | `168`         | Hours a login session stays valid         |
| `DEMO_MODE`              | unset (off)   | Seed demo accounts and show the login hint. Keep it off in production |
| `COLLAB_WEIGHT`          | `0.6`         | Collaborative filtering weight in hybrid  |
| `CONTENT_WEIGHT`         | `0.4`         | Content-based weight in hybrid            |
| `COLD_START_MIN_RATINGS` | `2`           | Min ratings before collab kicks in        |
| `MAX_DISTANCE_KM`        | `25.0`        | Max restaurant distance from user (km)    |
| `RESEND_API_KEY`         | unset         | Resend API key for reset emails. When unset, the reset link goes to the server log |
| `EMAIL_FROM`             | `FlavorMatch <onboarding@resend.dev>` | Sender address of reset emails |
| `APP_URL`                | `http://localhost:8000` | Base URL in reset email links. Set it to the public site URL in production |
| `RESET_TTL_MINUTES`      | `30`          | Minutes a reset link stays valid          |

## Local development with Docker Compose

Docker Compose starts the FastAPI app and PostgreSQL, waits for the database healthcheck, and mounts the project into the app container for reload-on-change development. The Compose configuration supplies local development credentials; do not reuse them in production.

```bash
docker compose up --build
```

The app is at [http://localhost:8000](http://localhost:8000). Stop the stack with `Ctrl+C`; run `docker compose down` to remove the containers. The PostgreSQL data volume is preserved. To delete that local database data as well, run `docker compose down -v`.

## Testing

```bash
pytest tests/ -v
```

The suite trains an SVD model, so a full run takes several minutes.

## Hybrid Scoring Formula

```
final_score = α × (collab_pred / 5.0) + β × content_sim
    α + β = 1.0   (default α=0.6, β=0.4)
```

Cold-start users (< 2 ratings) receive pure content-based scores (α=0, β=1).

## Known limits

- Expired sessions are cleared on login only, not by a timer.
- `POST /users` and `GET /restaurants` need no token.
- The order screen is a demo with a fixed total. The database stores a price tier, not a price.
- Without `RESEND_API_KEY`, password reset emails are not sent. The reset link goes to the server log instead.
