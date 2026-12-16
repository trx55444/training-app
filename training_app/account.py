"""Profile, measured body history and revocable sessions for one account database."""
from __future__ import annotations

import datetime as dt
import hashlib
import hmac
import json
import math
import re
import secrets
import time

from fastapi import HTTPException

ITERATIONS = 600000
SESSION_SECONDS = 30 * 86400
AVATARS = {"user", "barbell", "run", "bike", "swim", "ball", "bolt", "mountain"}
COLORS = {"teal", "blue", "red", "violet", "orange", "gray"}


def password_hash(password: str) -> str:
    salt = secrets.token_hex(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt), ITERATIONS).hex()
    return f"pbkdf2_sha256${ITERATIONS}${salt}${digest}"


def password_matches(password, encoded: str) -> bool:
    if not isinstance(password, str) or not 1 <= len(password) <= 128:
        return False
    algorithm, iterations, salt, digest = encoded.split("$")
    if algorithm != "pbkdf2_sha256":
        return False
    actual = hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt), int(iterations)).hex()
    return hmac.compare_digest(actual, digest)


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def ensure_schema(db, username: str | None, password: str | None):
    db.execute("""CREATE TABLE IF NOT EXISTS user_account (
        id INTEGER PRIMARY KEY CHECK(id=1), username TEXT NOT NULL,
        password_hash TEXT NOT NULL, display_name TEXT NOT NULL DEFAULT '',
        birth_date TEXT, sex TEXT NOT NULL DEFAULT '', avatar TEXT NOT NULL DEFAULT 'user',
        avatar_color TEXT NOT NULL DEFAULT 'teal', revision INTEGER NOT NULL DEFAULT 1,
        legacy_enabled INTEGER NOT NULL DEFAULT 1, failures INTEGER NOT NULL DEFAULT 0,
        locked_until INTEGER NOT NULL DEFAULT 0)""")
    if username is not None and password is not None and not db.execute("SELECT 1 FROM user_account WHERE id=1").fetchone():
        db.execute("INSERT INTO user_account(id,username,password_hash) VALUES(1,?,?)", (username, password_hash(password)))
    db.execute("""CREATE TABLE IF NOT EXISTS auth_sessions (
        token_hash TEXT PRIMARY KEY, expires_at INTEGER NOT NULL)""")
    db.execute("""CREATE TABLE IF NOT EXISTS body_measurements (
        id INTEGER PRIMARY KEY AUTOINCREMENT, measured_on TEXT NOT NULL UNIQUE,
        weight_kg REAL, height_cm REAL, waist_cm REAL, note TEXT NOT NULL DEFAULT '',
        revision INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL)""")
    db.execute("""CREATE TABLE IF NOT EXISTS measurement_requests (
        request_id TEXT PRIMARY KEY, request_hash TEXT NOT NULL, measurement_id INTEGER NOT NULL)""")


def authenticate(db, authorization, legacy_token: str):
    if not isinstance(authorization, str) or not authorization.startswith("Bearer ") or len(authorization) > 256:
        raise HTTPException(401, "Unauthorized")
    token = authorization[7:]
    row = db.execute("SELECT legacy_enabled FROM user_account WHERE id=1").fetchone()
    if legacy_token and row and row["legacy_enabled"] and hmac.compare_digest(token.encode(), legacy_token.encode()):
        return {"legacy": True, "tokenHash": None}
    digest = token_hash(token)
    session = db.execute("SELECT expires_at FROM auth_sessions WHERE token_hash=?", (digest,)).fetchone()
    if not session or session["expires_at"] <= int(time.time()):
        raise HTTPException(401, "Unauthorized")
    return {"legacy": False, "tokenHash": digest}


def verify_credentials(db, username, password):
    row = db.execute("SELECT * FROM user_account WHERE id=1").fetchone()
    now = int(time.time())
    if row["locked_until"] > now:
        raise HTTPException(429, "Zbyt wiele prob. Sprobuj ponownie za 5 minut.")
    matched = password_matches(password, row["password_hash"])
    if not isinstance(username, str) or username.casefold() != row["username"].casefold() or not matched:
        count = row["failures"] + 1 if row["locked_until"] == 0 else 1
        db.execute("UPDATE user_account SET failures=?,locked_until=? WHERE id=1", (count, now + 300 if count >= 10 else 0))
        # Failed attempts must persist even though the request raises an error.
        db.commit()
        raise HTTPException(401, "Nieprawidlowy login lub haslo.")
    db.execute("UPDATE user_account SET failures=0,locked_until=0 WHERE id=1")
    return row


def issue_session(db, account_id: str = ""):
    now = int(time.time())
    db.execute("DELETE FROM auth_sessions WHERE expires_at<=?", (now,))
    token = secrets.token_urlsafe(32)
    if account_id:
        token = f"v1.{account_id}.{token}"
    db.execute("INSERT INTO auth_sessions(token_hash,expires_at) VALUES(?,?)", (token_hash(token), now + SESSION_SECONDS))
    return {"access_token": token, "token": token}


def public_profile(db, today: dt.date):
    row = db.execute("SELECT * FROM user_account WHERE id=1").fetchone()
    birth = dt.date.fromisoformat(row["birth_date"]) if row["birth_date"] else None
    age = today.year - birth.year - ((today.month, today.day) < (birth.month, birth.day)) if birth else None
    measurements = [dict(row) for row in db.execute("SELECT * FROM body_measurements ORDER BY measured_on DESC,id DESC LIMIT 2000")]
    latest = {}
    for field in ("weight_kg", "height_cm", "waist_cm"):
        entry = db.execute(f"SELECT {field},measured_on FROM body_measurements WHERE {field} IS NOT NULL ORDER BY measured_on DESC,id DESC LIMIT 1").fetchone()
        latest[field] = {"value": entry[field], "date": entry["measured_on"]} if entry else None
    return {"username": row["username"], "displayName": row["display_name"], "birthDate": row["birth_date"],
            "age": age, "sex": row["sex"], "avatar": row["avatar"], "avatarColor": row["avatar_color"],
            "revision": row["revision"], "measurements": measurements, "latest": latest,
            "activeWorkout": bool(db.execute("SELECT 1 FROM workout_sessions WHERE status='in_progress' LIMIT 1").fetchone()),
            "today": today.isoformat()}


def validate_profile(db, payload, today):
    if set(payload) - {"revision", "displayName", "birthDate", "sex", "avatar", "avatarColor"}:
        raise HTTPException(400, "Nieprawidlowe pola profilu.")
    row = db.execute("SELECT * FROM user_account WHERE id=1").fetchone()
    if type(payload.get("revision")) is not int or payload["revision"] != row["revision"]:
        raise HTTPException(409, "Profil zostal zmieniony. Wczytaj go ponownie.")
    name = payload.get("displayName", "")
    birth = payload.get("birthDate") or None
    if not isinstance(name, str) or len(name) > 80:
        raise HTTPException(400, "Nazwa profilu moze miec najwyzej 80 znakow.")
    if birth is not None:
        try:
            date = dt.date.fromisoformat(birth)
            if birth != date.isoformat() or date > today or (today - date).days > 120 * 366:
                raise ValueError()
        except (TypeError, ValueError):
            raise HTTPException(400, "Wpisz prawidlowa date urodzenia.")
    if not all(isinstance(payload.get(field, ""), str) for field in ("sex", "avatar", "avatarColor")) or payload.get("sex", "") not in {"", "male", "female", "other"} or payload.get("avatar") not in AVATARS or payload.get("avatarColor") not in COLORS:
        raise HTTPException(400, "Wybierz plec, ikonke i kolor z dostepnych opcji.")
    return (name.strip(), birth, payload.get("sex", ""), payload["avatar"], payload["avatarColor"])


def measurement_draft(db, payload, today):
    allowed = {"id", "revision", "measured_on", "weight_kg", "height_cm", "waist_cm", "note", "request_id"}
    if set(payload) - allowed:
        raise HTTPException(400, "Nieprawidlowe pola pomiaru.")
    request_id = payload.get("request_id")
    if not isinstance(request_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]{12,128}", request_id):
        raise HTTPException(400, "Brak identyfikatora pomiaru.")
    request_hash = hashlib.sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()
    replay = db.execute("SELECT * FROM measurement_requests WHERE request_id=?", (request_id,)).fetchone()
    if replay:
        if replay["request_hash"] != request_hash:
            raise HTTPException(409, "Identyfikator pomiaru byl juz uzyty.")
        return {"replay": True, "id": replay["measurement_id"]}
    date = payload.get("measured_on")
    try:
        parsed = dt.date.fromisoformat(date)
        if date != parsed.isoformat() or parsed > today or parsed < dt.date(1900, 1, 1):
            raise ValueError()
    except (ValueError, TypeError):
        raise HTTPException(400, "Wpisz date pomiaru nie pozniejsza niz dzisiaj.")
    values = {}
    for field, low, high in (("weight_kg", 10, 500), ("height_cm", 30, 300), ("waist_cm", 10, 300)):
        value = payload.get(field)
        if value is not None:
            if type(value) not in (int, float) or not math.isfinite(value) or not low <= value <= high or abs(value * 10 - round(value * 10)) > 1e-7:
                raise HTTPException(400, "Sprawdz zakres pomiarow i uzyj najwyzej jednego miejsca po przecinku.")
        values[field] = value
    if all(value is None for value in values.values()):
        raise HTTPException(400, "Wpisz przynajmniej jeden pomiar.")
    note = payload.get("note", "")
    if not isinstance(note, str) or len(note) > 300:
        raise HTTPException(400, "Notatka moze miec najwyzej 300 znakow.")
    entry_id = payload.get("id")
    if entry_id is not None:
        if type(entry_id) is not int:
            raise HTTPException(400, "Nieprawidlowy identyfikator pomiaru.")
        row = db.execute("SELECT * FROM body_measurements WHERE id=?", (entry_id,)).fetchone()
        if not row:
            raise HTTPException(404, "Nie znaleziono pomiaru.")
        if type(payload.get("revision")) is not int or row["revision"] != payload["revision"]:
            raise HTTPException(409, "Pomiar zostal zmieniony. Wczytaj go ponownie.")
    elif payload.get("revision") is not None:
        raise HTTPException(400, "Nowy pomiar nie ma wersji.")
    duplicate = db.execute("SELECT id FROM body_measurements WHERE measured_on=?", (date,)).fetchone()
    if duplicate and duplicate["id"] != entry_id:
        raise HTTPException(409, "Ten dzien ma juz pomiar. Popraw istniejacy wpis.")
    return {"replay": False, "id": entry_id, "date": date, "values": values, "note": note.strip(),
            "request_id": request_id, "request_hash": request_hash}


def security_draft(db, payload):
    if set(payload) - {"username", "currentPassword", "newPassword", "confirmPassword"}:
        raise HTTPException(400, "Nieprawidlowe pola konta.")
    row = db.execute("SELECT * FROM user_account WHERE id=1").fetchone()
    if db.execute("SELECT 1 FROM workout_sessions WHERE status='in_progress' LIMIT 1").fetchone():
        raise HTTPException(409, "Zakoncz aktywny trening przed zmiana danych logowania.")
    try:
        verify_credentials(db, row["username"], payload.get("currentPassword"))
    except HTTPException as exc:
        if exc.status_code == 401:
            raise HTTPException(400, "Obecne haslo jest nieprawidlowe.") from exc
        raise
    username = payload.get("username")
    if not isinstance(username, str) or not re.fullmatch(r"[A-Za-z0-9_.-]{2,40}", username):
        raise HTTPException(400, "Login: 2-40 liter, cyfr lub znakow . _ -.")
    new_password = payload.get("newPassword", "")
    if not isinstance(new_password, str) or (new_password and not 12 <= len(new_password) <= 128):
        raise HTTPException(400, "Nowe haslo musi miec od 12 do 128 znakow.")
    if new_password != payload.get("confirmPassword", ""):
        raise HTTPException(400, "Nowe hasla nie sa takie same.")
    if username == row["username"] and not new_password:
        raise HTTPException(400, "Nie zmieniono loginu ani hasla.")
    return username, password_hash(new_password) if new_password else row["password_hash"]
