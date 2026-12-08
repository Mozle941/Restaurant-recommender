from sqlalchemy import create_engine
from sqlalchemy.engine import make_url
from sqlalchemy.orm import sessionmaker, declarative_base

from app.config import DATABASE_URL

database_url = make_url(DATABASE_URL)
# Some Supabase examples include `pgbouncer=true` for clients that use it as a
# mode hint. libpq/psycopg2 treats it as an unknown connection option; the
# Transaction Pooler is selected by its host and port, so remove only this flag.
if any(key.lower() == "pgbouncer" for key in database_url.query):
    database_url = database_url.set(
        query={
            key: value
            for key, value in database_url.query.items()
            if key.lower() != "pgbouncer"
        }
    )

engine = create_engine(database_url, pool_pre_ping=True)
SessionLocal = sessionmaker(bind=engine, autocommit=False, autoflush=False)
Base = declarative_base()


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
