"""Account directory and per-account storage for the existing training schema."""
from __future__ import annotations

from contextlib import closing, contextmanager
from contextvars import ContextVar
from pathlib import Path
import re
import sqlite3
import time

from fastapi import HTTPException

OWNER = ""
ACCOUNT_ID = re.compile(r"[0-9a-f]{32}")
ACCOUNT_TOKEN = re.compile(r"v1\.([0-9a-f]{32})\.[A-Za-z0-9_-]+")
LOGIN_NAME = re.compile(r"[A-Za-z0-9_.-]{2,40}")
current_account = ContextVar("training_account", default=OWNER)


@contextmanager
def use_account(account_id: str):
    context = current_account.set(account_id)
    try:
        yield
    finally:
        current_account.reset(context)


def directory_path(db_path: Path) -> Path:
    return db_path.with_suffix(".accounts.sqlite")


def account_directory(db_path: Path, account_id: str) -> Path:
    if not ACCOUNT_ID.fullmatch(account_id):
        raise ValueError("Invalid training account ID")
    return db_path.with_name(f"{db_path.stem}-accounts") / account_id


def login_name(value) -> str:
    if not isinstance(value, str) or not LOGIN_NAME.fullmatch(value):
        raise HTTPException(400, "Login może mieć od 2 do 40 liter, cyfr lub znaków . _ -.")
    return value


def token_account(token: str) -> str:
    if not token.startswith("v1."):
        return OWNER
    match = ACCOUNT_TOKEN.fullmatch(token)
    if not match:
        raise HTTPException(401, "Zaloguj się na konto Training.")
    return match[1]


def ensure_directory(db_path: Path, owner_login: str) -> None:
    with closing(sqlite3.connect(directory_path(db_path))) as db, db:
        db.execute("""CREATE TABLE IF NOT EXISTS accounts (
            account_id TEXT PRIMARY KEY, login_key TEXT NOT NULL UNIQUE
        )""")
        db.execute("""CREATE TABLE IF NOT EXISTS registration_attempts (
            client TEXT PRIMARY KEY, window_start INTEGER NOT NULL, attempts INTEGER NOT NULL
        )""")
        if owner_login:
            db.execute("INSERT INTO accounts(account_id, login_key) VALUES (?,?) ON CONFLICT(account_id) DO NOTHING",
                       (OWNER, owner_login.casefold()))


def find_account(db_path: Path, username: str) -> str | None:
    with closing(sqlite3.connect(directory_path(db_path))) as db:
        row = db.execute("SELECT account_id FROM accounts WHERE login_key=?", (username.casefold(),)).fetchone()
        return row[0] if row else None


def registered_accounts(db_path: Path) -> list[str]:
    path = directory_path(db_path)
    if not path.is_file():
        return []
    with closing(sqlite3.connect(path)) as db:
        return [row[0] for row in db.execute("SELECT account_id FROM accounts WHERE account_id != ?", (OWNER,))]


def admit_registration(db_path: Path, client: str) -> None:
    window = int(time.time()) // 600
    with closing(sqlite3.connect(directory_path(db_path))) as db, db:
        db.execute("DELETE FROM registration_attempts WHERE window_start < ?", (window - 1,))
        attempts = db.execute("""INSERT INTO registration_attempts(client,window_start,attempts) VALUES (?,?,1)
            ON CONFLICT(client) DO UPDATE SET attempts=CASE
                WHEN window_start = excluded.window_start THEN min(attempts + 1, 13) ELSE 1 END,
                window_start=excluded.window_start RETURNING attempts""", (client, window)).fetchone()[0]
    if attempts > 12:
        raise HTTPException(429, "Zbyt wiele prób rejestracji. Spróbuj ponownie za kilka minut.")


def set_login(db: sqlite3.Connection, account_id: str, username: str) -> None:
    try:
        db.execute("""INSERT INTO account_registry.accounts(account_id, login_key) VALUES (?,?)
            ON CONFLICT(account_id) DO UPDATE SET login_key=excluded.login_key""",
                   (account_id, username.casefold()))
    except sqlite3.IntegrityError as exc:
        raise HTTPException(409, "Ten login jest już zajęty.") from exc
