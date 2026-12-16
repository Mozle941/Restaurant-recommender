"""Password hashing with the Python standard library (PBKDF2-HMAC-SHA256)."""
import hashlib
import hmac
import secrets

ALGORITHM = "pbkdf2_sha256"
ITERATIONS = 200_000
MIN_LENGTH = 8


def hash_password(password: str) -> str:
    salt = secrets.token_hex(16)
    digest = hashlib.pbkdf2_hmac(
        "sha256", password.encode(), salt.encode(), ITERATIONS
    ).hex()
    return f"{ALGORITHM}${ITERATIONS}${salt}${digest}"


def verify_password(password: str, stored: str) -> bool:
    if not stored:
        return False
    parts = stored.split("$")
    if len(parts) != 4:
        return False
    algorithm, iterations, salt, digest = parts
    if algorithm != ALGORITHM:
        return False
    try:
        steps = int(iterations)
        candidate = hashlib.pbkdf2_hmac(
            "sha256", password.encode(), salt.encode(), steps
        ).hex()
        return hmac.compare_digest(candidate, digest)
    except (ValueError, TypeError):
        return False
