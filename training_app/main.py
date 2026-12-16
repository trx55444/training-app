from __future__ import annotations

import datetime as dt
import asyncio
import json
import logging
import os
import re
import secrets
import sqlite3
import threading
import uuid
from contextlib import closing, contextmanager
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

from fastapi import Depends, FastAPI, Header, HTTPException, Request
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles
from training_app import backups as backup_files
from training_app import history_edits
from training_app import account, accounts
from training_app import analytics_report
from training_app.progress_forecast import max_test_forecast
from training_app.mobile_api import register_mobile_api

APP_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = Path(os.getenv("TRAINING_DATA_DIR", str(APP_DIR / "data")))
DB_PATH = Path(os.getenv("TRAINING_DB_PATH", str(DATA_DIR / "app.db")))
PLAN_DIR = Path(os.getenv("TRAINING_PROGRAM_DIR", str(APP_DIR / "trening")))
FRONTEND_DIR = APP_DIR / "frontend" / "dist"
TOKEN = os.getenv("TRAINING_API_TOKEN") or secrets.token_urlsafe(32)
LOGIN_USER = os.getenv("TRAINING_LOGIN_USER", "")
LOGIN_PASSWORD = os.getenv("TRAINING_LOGIN_PASSWORD", "")
BACKUP_LOCK = threading.RLock()
BACKUP_TASK: asyncio.Task | None = None
DAILY_BACKUP_ENABLED = os.getenv("TRAINING_DAILY_BACKUP", "1") == "1"

DISPLAY = {
    "pushups": "Pompki",
    "pullups": "Podciaganie",
    "squats": "Przysiady",
    "abs": "Brzuszki",
}

GOALS = {
    "pushups": 100,
    "pullups": 50,
    "squats": 300,
    "abs": 300,
}

DEFAULT_SETS = {
    "pushups": [10, 12, 10, 10, 12],
    "pullups": [3, 5, 3, 3, 5],
    "squats": [16, 14, 16, 18, 10],
    "abs": [5, 6, 6, 5, 5, 8],
}

TRAINING_GROUPS = [
    ["pullups", "squats"],
    ["pushups", "abs"],
]


def today() -> dt.date:
    return profile_day()


def iso_today() -> str:
    return today().isoformat()


def profile_day() -> dt.date:
    return dt.datetime.now(ZoneInfo("Europe/Warsaw")).date()


def parse_date(value: Any) -> dt.date | None:
    if not value:
        return None
    try:
        return dt.date.fromisoformat(str(value)[:10])
    except Exception:
        return None


def canonical_exercise(value: Any) -> str:
    raw = str(value or "").lower()
    raw = (
        raw.replace("Ä…", "a")
        .replace("Ä™", "e")
        .replace("Ĺ‚", "l")
        .replace("Ăł", "o")
        .replace("Ĺ›", "s")
        .replace("ĹĽ", "z")
        .replace("Ĺş", "z")
        .replace("Ä‡", "c")
        .replace("Ĺ„", "n")
    )
    if any(x in raw for x in ["push", "pomp"]):
        return "pushups"
    if any(x in raw for x in ["pull", "podciag"]):
        return "pullups"
    if any(x in raw for x in ["squat", "przys"]):
        return "squats"
    if any(x in raw for x in ["abs", "brzusz"]):
        return "abs"
    return raw or "pushups"


def database_path() -> Path:
    account_id = accounts.current_account.get()
    return accounts.account_directory(DB_PATH, account_id) / "app.db" if account_id else DB_PATH


def backup_directory() -> Path:
    account_id = accounts.current_account.get()
    return (accounts.account_directory(DB_PATH, account_id) if account_id else DATA_DIR) / "backups"


def require_auth(authorization: str | None = Header(default=None)):
    if not isinstance(authorization, str) or not authorization.startswith("Bearer ") or len(authorization) > 256:
        raise HTTPException(401, "Zaloguj się na konto Training.")
    token = authorization[7:]
    account_id = accounts.OWNER if secrets.compare_digest(token.encode(), TOKEN.encode()) else accounts.token_account(token)
    with accounts.use_account(account_id):
        if not database_path().is_file():
            raise HTTPException(401, "Zaloguj się na konto Training.")
        with conn() as db:
            session = account.authenticate(db, authorization, TOKEN if not account_id else "")
    return {**session, "accountId": account_id}


async def account_context(auth: dict = Depends(require_auth)):
    with accounts.use_account(auth["accountId"]):
        yield auth


@contextmanager
def conn():
    path = database_path()
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    db = sqlite3.connect(path)
    db.row_factory = sqlite3.Row
    try:
        with db:
            yield db
    finally:
        db.close()


def table_exists(db: sqlite3.Connection, name: str) -> bool:
    return db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (name,)).fetchone() is not None


def columns(db: sqlite3.Connection, table: str) -> set[str]:
    if not table_exists(db, table):
        return set()
    return {row[1] for row in db.execute(f"PRAGMA table_info({table})")}


def add_column(db: sqlite3.Connection, table: str, name: str, ddl: str):
    if name not in columns(db, table):
        db.execute(f"ALTER TABLE {table} ADD COLUMN {name} {ddl}")


def ensure_schema(username: str | None = None, password: str | None = None):
    if not accounts.current_account.get() and username is None:
        username, password = (LOGIN_USER, LOGIN_PASSWORD) if LOGIN_USER and LOGIN_PASSWORD else ("", "")
    with conn() as db:
        history_edits.ensure_schema(db)
        account.ensure_schema(db, username, password)
        db.execute(
            """
            CREATE TABLE IF NOT EXISTS training_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                event_date TEXT NOT NULL,
                type TEXT NOT NULL,
                exercise TEXT NOT NULL,
                success INTEGER,
                measured_reps INTEGER,
                sets_json TEXT,
                note TEXT
            )
            """
        )
        if not table_exists(db, "exercise_state"):
            db.execute(
                """
                CREATE TABLE exercise_state (
                    exercise TEXT PRIMARY KEY,
                    display_name TEXT,
                    cycle TEXT,
                    day_index INTEGER DEFAULT 1,
                    next_available_on TEXT,
                    pending_test INTEGER DEFAULT 0,
                    failure_streak INTEGER DEFAULT 0
                )
                """
            )
        else:
            add_column(db, "exercise_state", "exercise", "TEXT")
            add_column(db, "exercise_state", "display_name", "TEXT")
            add_column(db, "exercise_state", "cycle", "TEXT")
            add_column(db, "exercise_state", "day_index", "INTEGER DEFAULT 1")
            add_column(db, "exercise_state", "next_available_on", "TEXT")
            add_column(db, "exercise_state", "pending_test", "INTEGER DEFAULT 0")
            add_column(db, "exercise_state", "failure_streak", "INTEGER DEFAULT 0")

        db.execute(
            """
            CREATE TABLE IF NOT EXISTS workout_sessions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                session_date TEXT NOT NULL,
                status TEXT NOT NULL,
                current_step_index INTEGER DEFAULT 0,
                payload_json TEXT NOT NULL,
                progress_json TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                completed_at TEXT
            )
            """
        )
        add_column(db, "workout_sessions", "revision", "INTEGER NOT NULL DEFAULT 0")
        db.execute(
            """
            CREATE TABLE IF NOT EXISTS app_backups (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                created_at TEXT NOT NULL,
                reason TEXT,
                path TEXT
            )
            """
        )
        add_column(db, "app_backups", "created_at", "TEXT")
        add_column(db, "app_backups", "reason", "TEXT")
        add_column(db, "app_backups", "path", "TEXT")
        for name, ddl in {
            "size_bytes": "INTEGER", "sha256": "TEXT", "verified_at": "TEXT",
            "restore_checked_at": "TEXT", "managed": "INTEGER DEFAULT 0",
            "pruned_at": "TEXT", "daily_day": "TEXT",
            "check_error": "TEXT",
        }.items():
            add_column(db, "app_backups", name, ddl)
        db.execute("""CREATE TABLE IF NOT EXISTS backup_schedule (
            id INTEGER PRIMARY KEY CHECK(id=1), last_attempt_at TEXT,
            last_success_at TEXT, last_error TEXT)""")

        rows = db.execute("SELECT exercise FROM exercise_state").fetchall()
        existing = {canonical_exercise(row["exercise"]) for row in rows if row["exercise"]}
        for exercise in DISPLAY:
            if exercise not in existing:
                latest = latest_event_for(db, exercise)
                next_on = iso_today()
                if latest and latest["type"] in {"workout", "test"}:
                    next_on = (parse_date(latest["event_date"]) or today()).isoformat()
                db.execute(
                    """
                    INSERT OR IGNORE INTO exercise_state
                    (exercise, display_name, cycle, day_index, next_available_on, pending_test, failure_streak)
                    VALUES (?, ?, ?, 1, ?, 0, 0)
                    """,
                    (exercise, DISPLAY[exercise], default_cycle_for(db, exercise), next_on),
                )
        db.commit()


def latest_event_for(db: sqlite3.Connection, exercise: str):
    aliases = [exercise, DISPLAY.get(exercise, exercise), DISPLAY.get(exercise, exercise).lower()]
    return db.execute(
        """
        SELECT * FROM training_events
        WHERE lower(exercise) IN (?, ?, ?)
        ORDER BY event_date DESC, id DESC
        LIMIT 1
        """,
        tuple(x.lower() for x in aliases),
    ).fetchone()


def default_cycle_for(db: sqlite3.Connection, exercise: str) -> str:
    row = db.execute(
        """
        SELECT measured_reps FROM training_events
        WHERE lower(exercise) IN (?, ?)
          AND type = 'test'
          AND measured_reps IS NOT NULL
        ORDER BY event_date DESC, id DESC
        LIMIT 1
        """,
        (exercise.lower(), DISPLAY.get(exercise, exercise).lower()),
    ).fetchone()
    value = int(row["measured_reps"]) if row else 0
    if exercise == "pullups":
        if value <= 5:
            return "1-5"
        if value <= 8:
            return "6-8"
        if value <= 11:
            return "9-11"
        return "12+"
    if exercise == "pushups":
        if value <= 10:
            return "1-10"
        if value <= 20:
            return "11-20"
        if value <= 25:
            return "21-25"
        return "26+"
    if exercise == "squats":
        if value <= 40:
            return "0-40"
        if value <= 60:
            return "41-60"
        if value <= 80:
            return "61-80"
        return "81+"
    if exercise == "abs":
        if value <= 20:
            return "0-20"
        if value <= 30:
            return "21-30"
        if value <= 40:
            return "31-40"
        return "41+"
    return "start"


def normalize_number_list(value: Any) -> list[int]:
    if isinstance(value, list):
        out = []
        for item in value:
            try:
                n = int(item)
                if n > 0:
                    out.append(n)
            except Exception:
                pass
        return out
    if isinstance(value, str):
        nums = [int(x) for x in re.findall(r"\d+", value)]
        return [n for n in nums if n > 0]
    return []


def parse_rest(value: Any) -> int | None:
    if isinstance(value, (int, float)):
        return int(value)
    if isinstance(value, str):
        m = re.search(r"\d+", value)
        if m:
            return int(m.group(0))
    return None


def extract_candidates(data: Any, context: dict[str, Any] | None = None) -> list[dict[str, Any]]:
    context = dict(context or {})
    found: list[dict[str, Any]] = []
    if isinstance(data, dict):
        local = dict(context)
        for key, value in data.items():
            key_l = str(key).lower()
            if "cycle" in key_l or "zakres" in key_l or "level" in key_l:
                local["cycle"] = str(value)
            if "day" in key_l or "dzien" in key_l:
                try:
                    local["day_index"] = int(re.search(r"\d+", str(value)).group(0))
                except Exception:
                    pass
        sets = []
        for key in ["sets", "sety", "serie", "series", "reps", "powtorzenia"]:
            if key in data:
                sets = normalize_number_list(data[key])
                if sets:
                    break
        if sets:
            rest = None
            for key in ["restSeconds", "rest_seconds", "rest", "przerwa"]:
                if key in data:
                    rest = parse_rest(data[key])
                    if rest:
                        break
            found.append(
                {
                    "sets": sets,
                    "restSeconds": rest or 60,
                    "cycle": str(local.get("cycle", "")),
                    "dayIndex": int(local.get("day_index", len(found) + 1) or 1),
                    "dayLabel": f"Dzien {int(local.get('day_index', len(found) + 1) or 1)}",
                }
            )
        for key, value in data.items():
            child_context = dict(local)
            key_s = str(key)
            if re.search(r"\d+\s*-\s*\d+", key_s):
                child_context["cycle"] = key_s
            m = re.search(r"\d+", key_s)
            if ("day" in key_s.lower() or "dzien" in key_s.lower()) and m:
                child_context["day_index"] = int(m.group(0))
            found.extend(extract_candidates(value, child_context))
    elif isinstance(data, list):
        for idx, item in enumerate(data, start=1):
            child_context = dict(context)
            child_context.setdefault("day_index", idx)
            found.extend(extract_candidates(item, child_context))
    return found


def plan_file_for(exercise: str) -> Path | None:
    if not PLAN_DIR.exists():
        return None
    patterns = {
        "pushups": ["pomp", "push"],
        "pullups": ["podciag", "pull"],
        "squats": ["przys", "squat"],
        "abs": ["brzusz", "abs"],
    }
    for path in PLAN_DIR.glob("*.json"):
        low = path.name.lower()
        if any(token in low for token in patterns[exercise]):
            return path
    return None


def latest_workout_sets(db: sqlite3.Connection, exercise: str) -> list[int]:
    row = db.execute(
        """
        SELECT sets_json FROM training_events
        WHERE lower(exercise) IN (?, ?)
          AND type = 'workout'
          AND sets_json IS NOT NULL
          AND sets_json <> ''
        ORDER BY event_date DESC, id DESC
        LIMIT 1
        """,
        (exercise.lower(), DISPLAY[exercise].lower()),
    ).fetchone()
    if row:
        try:
            sets = normalize_number_list(json.loads(row["sets_json"]))
            if sets:
                return sets
        except Exception:
            pass
    return DEFAULT_SETS[exercise]


def workout_item_for_state(db: sqlite3.Connection, state: sqlite3.Row) -> dict[str, Any]:
    exercise = canonical_exercise(state["exercise"])
    state_day_index = int(state["day_index"] or 1)
    display_day_index = state_day_index
    cycle = str(state["cycle"] or "")
    rest = 120 if exercise == "pullups" else 60
    sets = []
    path = plan_file_for(exercise)
    if path and path.exists():
        try:
            candidates = extract_candidates(json.loads(path.read_text(encoding="utf-8")))
            exact = [
                item
                for item in candidates
                if item.get("dayIndex") == state_day_index
                and (not cycle or cycle in item.get("cycle", "") or item.get("cycle", "") in cycle)
            ]
            if not exact:
                exact = [item for item in candidates if item.get("dayIndex") == state_day_index]
            if not exact and candidates:
                exact = [candidates[(max(1, state_day_index) - 1) % len(candidates)]]
            if exact:
                chosen = exact[0]
                sets = chosen["sets"]
                rest = int(chosen.get("restSeconds") or rest)
                # The program JSON is the source of truth for the visible day label.
                # Some programs, especially abs/brzuszki, have a different structure
                # than the simple state counter, so the old label could say "Dzien 3"
                # while the sets were actually taken from day 4.
                try:
                    display_day_index = int(chosen.get("dayIndex") or state_day_index)
                except Exception:
                    display_day_index = state_day_index
        except Exception:
            sets = []
    if not sets:
        sets = latest_workout_sets(db, exercise)
    planned = parse_date(state["next_available_on"]) or today()
    overdue = max(0, (today() - planned).days)
    return {
        "exercise": exercise,
        "displayName": DISPLAY[exercise],
        "sets": sets,
        "restSeconds": rest,
        "cycle": cycle,
        "dayIndex": display_day_index,
        "stateDayIndex": state_day_index,
        "dayLabel": f"Dzien {display_day_index}",
        "plannedDate": planned.isoformat(),
        "overdueDays": overdue,
        "status": "missed" if overdue > 0 else "planned",
    }

def group_index_for(db: sqlite3.Connection) -> list[dict[str, Any]]:
    latest = latest_resolved_training_day(db)
    planned_date: dt.date
    group: list[str]

    if latest:
        latest_date = parse_date(latest["date"]) or today()
        planned_date = latest_date + dt.timedelta(days=1)
        group = next_group_after(latest["groupIndex"])
        if planned_date > today():
            return []
    else:
        planned_date, group = fallback_due_group_from_state(db)
        if not group or planned_date > today():
            return []

    items = []
    for exercise in group:
        row = state_row_for_exercise(db, exercise)
        if not row:
            continue
        item = workout_item_for_state(db, row)
        item["plannedDate"] = planned_date.isoformat()
        item["overdueDays"] = max(0, (today() - planned_date).days)
        item["status"] = "missed" if item["overdueDays"] > 0 else "planned"
        item["trainingGroup"] = "+".join(group)
        items.append(item)

    return ordered_group_items(items, group)

def active_session(db: sqlite3.Connection):
    row = db.execute(
        "SELECT * FROM workout_sessions WHERE status='in_progress' ORDER BY id DESC LIMIT 1"
    ).fetchone()
    if not row:
        return None
    data = dict(row)
    try:
        data["payload"] = json.loads(data.get("payload_json") or "{}")
        data["progress"] = json.loads(data.get("progress_json") or "{}")
        for item in data["payload"].get("items", []):
            if item.get("isTest"):
                item["testReference"] = max_test_reference(db, item.get("exercise"))
        data["payload_json"] = json.dumps(data["payload"])
    except Exception:
        pass
    return data


def create_backup(reason: str, daily_day: str | None = None) -> dict[str, Any]:
    with BACKUP_LOCK:
        report = backup_files.snapshot(database_path(), backup_directory())
        try:
            with conn() as db:
                backup_columns = columns(db, "app_backups")
                values = {
                    "created_at": dt.datetime.now(dt.timezone.utc).isoformat(), "reason": reason,
                    "path": report["path"], "backup_path": report["path"],
                    "size_bytes": report["sizeBytes"], "sha256": report["sha256"],
                    "verified_at": report["restoreCheckedAt"], "restore_checked_at": report["restoreCheckedAt"],
                    "managed": 1, "daily_day": daily_day,
                }
                names = [name for name in values if name in backup_columns]
                cursor = db.execute(f"INSERT INTO app_backups ({', '.join(names)}) VALUES ({', '.join('?' for _ in names)})",
                                    [values[name] for name in names])
                backup_id = cursor.lastrowid
                db.commit()
        except Exception:
            Path(report["path"]).unlink(missing_ok=True)
            raise
        try:
            with conn() as db:
                backup_files.prune(db, backup_directory())
        except Exception:
            # A retention failure must not invalidate a verified safety copy.
            logging.exception("Training backup retention failed")
            report["cleanupWarning"] = "Nie udalo sie uporzadkowac starszych kopii"
        return {"id": backup_id, "reason": reason, **report}


def daily_backup(day: str | None = None) -> dict | None:
    day = day or dt.datetime.now(ZoneInfo("Europe/Warsaw")).date().isoformat()
    with BACKUP_LOCK:
        with conn() as db:
            rows = db.execute("SELECT path,sha256 FROM app_backups WHERE daily_day=? AND pruned_at IS NULL ORDER BY id DESC", (day,)).fetchall()
            for row in rows:
                try:
                    path = backup_files.checked_path(backup_directory(), row["path"])
                    if row["sha256"] and backup_files.checksum(path) == row["sha256"]:
                        return None
                except (OSError, ValueError):
                    continue
            db.execute("INSERT INTO backup_schedule(id,last_attempt_at,last_error) VALUES(1,?,NULL) ON CONFLICT(id) DO UPDATE SET last_attempt_at=excluded.last_attempt_at,last_error=NULL",
                       (dt.datetime.now(dt.timezone.utc).isoformat(),))
        try:
            result = create_backup("daily", daily_day=day)
        except Exception:
            with conn() as db:
                db.execute("UPDATE backup_schedule SET last_error=? WHERE id=1", ("Codzienna kopia nie powiodla sie. Sprawdz miejsce na dysku i uprawnienia.",))
            raise
        with conn() as db:
            db.execute("UPDATE backup_schedule SET last_success_at=?,last_error=? WHERE id=1",
                       (result["restoreCheckedAt"], result.get("cleanupWarning")))
        return result


def backup_all_accounts():
    for account_id in [accounts.OWNER, *accounts.registered_accounts(DB_PATH)]:
        try:
            with accounts.use_account(account_id):
                daily_backup()
        except Exception:
            logging.exception("Training daily backup failed for an account")


async def backup_loop():
    while True:
        try:
            await asyncio.to_thread(backup_all_accounts)
        except Exception:
            logging.exception("Training daily backup failed; will retry in one hour")
        await asyncio.sleep(3600)


def latest_backup(db: sqlite3.Connection):
    row = db.execute("SELECT * FROM app_backups ORDER BY id DESC LIMIT 1").fetchone()
    if not row:
        return None
    data = dict(row)
    if not data.get("path"):
        data["path"] = data.get("backup_path")
    return data


app = FastAPI(title="Training App")


def ensure_account_directory():
    with accounts.use_account(accounts.OWNER):
        ensure_schema()
        with conn() as db:
            owner = db.execute("SELECT username FROM user_account WHERE id=1").fetchone()
    accounts.ensure_directory(DB_PATH, owner["username"])


@app.on_event("startup")
async def startup():
    global BACKUP_TASK
    ensure_account_directory()
    if DAILY_BACKUP_ENABLED:
        BACKUP_TASK = asyncio.create_task(backup_loop())


@app.on_event("shutdown")
async def shutdown():
    if BACKUP_TASK:
        BACKUP_TASK.cancel()
        try:
            await BACKUP_TASK
        except asyncio.CancelledError:
            pass


@app.post("/api/auth/register", status_code=201)
def register(payload: dict[str, Any], request: Request):
    if set(payload) - {"username", "password"}:
        raise HTTPException(400, "Nieprawidłowe dane rejestracji.")
    username = accounts.login_name(payload.get("username"))
    password = payload.get("password")
    if not isinstance(password, str) or not 12 <= len(password) <= 128:
        raise HTTPException(400, "Hasło musi mieć od 12 do 128 znaków.")
    ensure_account_directory()
    accounts.admit_registration(DB_PATH, request.client.host if request.client else "")
    account_id = uuid.uuid4().hex
    with closing(sqlite3.connect(accounts.directory_path(DB_PATH))) as registry, registry:
        try:
            registry.execute("INSERT INTO accounts(account_id, login_key) VALUES (?,?)", (account_id, username.casefold()))
        except sqlite3.IntegrityError as exc:
            raise HTTPException(409, "Ten login jest już zajęty.") from exc
        with accounts.use_account(account_id):
            ensure_schema(username, password)
            with conn() as db:
                db.execute("UPDATE user_account SET legacy_enabled=0 WHERE id=1")
                return account.issue_session(db, account_id)


@app.post("/api/auth/login")
def login(payload: dict[str, Any]):
    username = payload.get("username") or payload.get("login")
    if not isinstance(username, str) or not 1 <= len(username) <= 128:
        raise HTTPException(401, "Nieprawidłowy login lub hasło.")
    ensure_account_directory()
    account_id = accounts.find_account(DB_PATH, username)
    if account_id is None:
        raise HTTPException(401, "Nieprawidłowy login lub hasło.")
    with accounts.use_account(account_id):
        if not database_path().is_file():
            raise HTTPException(401, "Nieprawidłowy login lub hasło.")
        with conn() as db:
            # Serialize verification and token creation with credential changes.
            db.execute("BEGIN IMMEDIATE")
            account.verify_credentials(db, username, payload.get("password"))
            return account.issue_session(db, account_id)


@app.post("/api/auth/logout")
def logout(auth: Any = Depends(account_context)):
    with conn() as db:
        if auth and auth.get("tokenHash"):
            db.execute("DELETE FROM auth_sessions WHERE token_hash=?", (auth["tokenHash"],))
    return {"ok": True}


@app.get("/api/profile")
def profile(_: Any = Depends(account_context)):
    with conn() as db:
        return account.public_profile(db, profile_day())


@app.post("/api/profile")
def save_profile(payload: dict[str, Any], _: Any = Depends(account_context)):
    with BACKUP_LOCK:
        with conn() as db:
            account.validate_profile(db, payload, profile_day())
        try:
            create_backup("before-profile-change")
        except Exception as exc:
            raise HTTPException(500, "Nie udalo sie zabezpieczyc profilu. Zmiany nie zostaly zapisane.") from exc
        with conn() as db:
            db.execute("BEGIN IMMEDIATE")
            values = account.validate_profile(db, payload, profile_day())
            db.execute("UPDATE user_account SET display_name=?,birth_date=?,sex=?,avatar=?,avatar_color=?,revision=revision+1 WHERE id=1", values)
            return account.public_profile(db, profile_day())


@app.post("/api/profile/measurements")
def save_measurement(payload: dict[str, Any], _: Any = Depends(account_context)):
    with BACKUP_LOCK:
        with conn() as db:
            draft = account.measurement_draft(db, payload, profile_day())
            if draft["replay"]:
                return account.public_profile(db, profile_day())
        try:
            create_backup("before-measurement-change")
        except Exception as exc:
            raise HTTPException(500, "Nie udalo sie zabezpieczyc pomiarow. Zmiany nie zostaly zapisane.") from exc
        with conn() as db:
            db.execute("BEGIN IMMEDIATE")
            draft = account.measurement_draft(db, payload, profile_day())
            if not draft["replay"]:
                fields = draft["values"]
                values = (draft["date"], fields["weight_kg"], fields["height_cm"], fields["waist_cm"], draft["note"], dt.datetime.now(dt.timezone.utc).isoformat())
                if draft["id"] is None:
                    draft["id"] = db.execute("INSERT INTO body_measurements(measured_on,weight_kg,height_cm,waist_cm,note,updated_at) VALUES(?,?,?,?,?,?)", values).lastrowid
                else:
                    db.execute("UPDATE body_measurements SET measured_on=?,weight_kg=?,height_cm=?,waist_cm=?,note=?,updated_at=?,revision=revision+1 WHERE id=?", (*values, draft["id"]))
                db.execute("INSERT INTO measurement_requests(request_id,request_hash,measurement_id) VALUES(?,?,?)", (draft["request_id"], draft["request_hash"], draft["id"]))
            return account.public_profile(db, profile_day())


@app.post("/api/profile/security")
def change_security(payload: dict[str, Any], auth: Any = Depends(account_context)):
    ensure_account_directory()
    with BACKUP_LOCK:
        with conn() as db:
            username, hashed = account.security_draft(db, payload)
        try:
            create_backup("before-account-change")
        except Exception as exc:
            raise HTTPException(500, "Nie udalo sie zabezpieczyc konta. Dane logowania nie zostaly zmienione.") from exc
        with conn() as db:
            db.execute("ATTACH DATABASE ? AS account_registry", (str(accounts.directory_path(DB_PATH)),))
            db.execute("BEGIN IMMEDIATE")
            # Re-authenticate and recheck the password/active workout under the
            # write lock. Another credential change must invalidate this request.
            if auth and not auth.get("legacy"):
                row = db.execute("SELECT 1 FROM auth_sessions WHERE token_hash=? AND expires_at>?", (auth.get("tokenHash"), int(account.time.time()))).fetchone()
                if not row:
                    raise HTTPException(401, "Sesja wygasla.")
            elif auth and auth.get("legacy") and not db.execute("SELECT legacy_enabled FROM user_account WHERE id=1").fetchone()[0]:
                raise HTTPException(401, "Sesja wygasla.")
            account.security_draft(db, payload)
            account_id = accounts.current_account.get()
            accounts.set_login(db, account_id, username)
            db.execute("UPDATE user_account SET username=?,password_hash=?,legacy_enabled=0,revision=revision+1 WHERE id=1", (username, hashed))
            db.execute("DELETE FROM auth_sessions")
            return {**account.issue_session(db, account_id), "profile": account.public_profile(db, profile_day())}


@app.get("/api/health")
async def health():
    ensure_schema()
    with conn() as db:
        db.execute("SELECT 1").fetchone()
    return {"ok": True, "date": iso_today()}


@app.get("/api/dashboard")
async def dashboard(_: Any = Depends(account_context)):
    ensure_schema()
    with conn() as db:
        active = active_session(db)
        items = due_items(db)
        return {
            "date": iso_today(),
            "today": items,
            "completedToday": has_completed_training_today(db) and not items and active is None,
            "activeSession": active,
            "status": {
                "latestBackup": latest_backup(db),
                "dueCount": len(items),
                "missedCount": len([x for x in items if x["status"] == "missed"]),
            },
        }


@app.post("/api/backups/create")
def backup(payload: dict[str, Any] | None = None, _: Any = Depends(account_context)):
    try:
        return create_backup("manual")
    except Exception as exc:
        raise HTTPException(status_code=500, detail="Nie udalo sie utworzyc sprawdzonej kopii") from exc


@app.get("/api/backups")
def backup_status(_: Any = Depends(account_context)):
    with BACKUP_LOCK, conn() as db:
        rows = db.execute("SELECT * FROM app_backups WHERE pruned_at IS NULL ORDER BY id DESC").fetchall()
        items = []
        for row in rows:
            try:
                path = backup_files.checked_path(backup_directory(), row["path"] or row["backup_path"])
            except (OSError, ValueError, KeyError, IndexError, TypeError):
                continue
            items.append({"id": row["id"], "createdAt": row["created_at"], "reason": row["reason"],
                          "sizeBytes": path.stat().st_size, "verifiedAt": row["verified_at"],
                          "restoreCheckedAt": row["restore_checked_at"], "checkError": row["check_error"]})
        job = db.execute("SELECT * FROM backup_schedule WHERE id=1").fetchone()
        return {"items": items, "dailyEnabled": DAILY_BACKUP_ENABLED, "dailyKeep": 30, "recentKeep": 20,
                "schedule": dict(job) if job else None}


def _backup_row(db: sqlite3.Connection, backup_id: int):
    row = db.execute("SELECT * FROM app_backups WHERE id=? AND pruned_at IS NULL", (backup_id,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Kopia nie jest dostepna")
    try:
        path = backup_files.checked_path(backup_directory(), row["path"])
    except (OSError, ValueError, TypeError) as exc:
        raise HTTPException(status_code=404, detail="Kopia nie jest dostepna") from exc
    return row, path


@app.get("/api/backups/{backup_id}/download")
def download_backup(backup_id: int, _: Any = Depends(account_context)):
    with BACKUP_LOCK, conn() as db:
        row, path = _backup_row(db, backup_id)
        data = path.read_bytes()
        import hashlib
        if row["sha256"] and hashlib.sha256(data).hexdigest() != row["sha256"]:
            db.execute("UPDATE app_backups SET check_error=?,restore_checked_at=NULL,verified_at=NULL WHERE id=?", ("Kopia jest uszkodzona", backup_id))
            db.commit()
            raise HTTPException(status_code=409, detail="Kopia jest uszkodzona. Utworz nowa kopie.")
    return Response(data, media_type="application/x-sqlite3", headers={
        "Content-Disposition": f'attachment; filename="{path.name}"',
        "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
    })


@app.post("/api/backups/{backup_id}/check")
def check_backup(backup_id: int, _: Any = Depends(account_context)):
    with BACKUP_LOCK, conn() as db:
        row, path = _backup_row(db, backup_id)
        try:
            report = backup_files.check_restore(path, backup_directory(), row["sha256"])
        except Exception as exc:
            db.execute("UPDATE app_backups SET check_error=?,restore_checked_at=NULL,verified_at=NULL WHERE id=?", ("Test odtworzenia nie powiodl sie", backup_id))
            db.commit()
            raise HTTPException(status_code=409, detail="Kopia nie przeszla testu odtworzenia. Utworz nowa kopie.") from exc
        db.execute("UPDATE app_backups SET restore_checked_at=?,verified_at=?,sha256=?,check_error=NULL WHERE id=?",
                   (report["restoreCheckedAt"], report["restoreCheckedAt"], report["sha256"], backup_id))
    return {"ok": True, **report}


@app.post("/api/workout-session/start")
async def start_session(_: Any = Depends(account_context)):
    ensure_schema()
    with conn() as db:
        db.execute("BEGIN IMMEDIATE")
        active = active_session(db)
        if active:
            return {"session": active}
        items = due_items(db)
        if not items:
            return {"session": None, "today": []}
        now = dt.datetime.now().isoformat(timespec="seconds")
        payload = {"date": iso_today(), "items": items}
        cur = db.execute(
            """
            INSERT INTO workout_sessions(session_date, status, current_step_index, payload_json, progress_json, created_at, updated_at)
            VALUES (?, 'in_progress', 0, ?, ?, ?, ?)
            """,
            (iso_today(), json.dumps(payload), json.dumps({"done": {}}), now, now),
        )
        db.commit()
        row = db.execute("SELECT * FROM workout_sessions WHERE id=?", (cur.lastrowid,)).fetchone()
        data = dict(row)
        data["payload"] = payload
        data["progress"] = {"done": {}}
        return {"session": data}


@app.get("/api/workout-session/current")
async def current_session(_: Any = Depends(account_context)):
    with conn() as db:
        return {"session": active_session(db)}


@app.post("/api/workout-session/progress")
async def save_progress(payload: dict[str, Any], _: Any = Depends(account_context)):
    session_id = payload.get("session_id")
    if not session_id:
        raise HTTPException(status_code=400, detail="Missing session_id")
    now = dt.datetime.now().isoformat(timespec="seconds")
    with conn() as db:
        db.execute("BEGIN IMMEDIATE")
        row = db.execute("SELECT * FROM workout_sessions WHERE id=?", (session_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Session not found")
        if row["status"] != "in_progress":
            raise HTTPException(status_code=409, detail="Ta sesja nie jest juz aktywna")
        previous = json.loads(row["progress_json"] or "{}")
        request_id = payload.get("request_id")
        if request_id and request_id == previous.get("_requestId"):
            return {"ok": True, "revision": row["revision"]}
        progress = payload.get("progress") or {}
        _check_saved_progress(row, payload, progress)
        index = payload.get("current_step_index", 0)
        items = json.loads(row["payload_json"] or "{}").get("items") or []
        validated = _validated_session_steps(items, progress.get("done", {}), complete=False)
        if not isinstance(index, int) or isinstance(index, bool) or index != len(validated):
            raise HTTPException(status_code=400, detail="Nieprawidlowy krok treningu")
        progress = {**progress, "_requestId": request_id}
        db.execute(
            """
            UPDATE workout_sessions
            SET current_step_index=?, progress_json=?, updated_at=?, revision=revision+1
            WHERE id=? AND status='in_progress'
            """,
            (
                index,
                json.dumps(progress),
                now,
                session_id,
            ),
        )
        db.commit()
    return {"ok": True, "revision": row["revision"] + 1}


def _check_saved_progress(row: sqlite3.Row, payload: dict, progress: dict) -> None:
    if not isinstance(progress, dict):
        raise HTTPException(status_code=400, detail="Nieprawidlowy zapis treningu")
    revision = payload.get("expected_revision")
    if revision is not None and revision != row["revision"]:
        raise HTTPException(status_code=409, detail="Sesja zostala zmieniona w innej karcie. Wczytaj zapis serwera.")
    previous = json.loads(row["progress_json"] or "{}").get("done") or {}
    done = progress.get("done") or {}
    if not isinstance(done, dict):
        raise HTTPException(status_code=400, detail="Nieprawidlowy zapis treningu")
    for key, saved in previous.items():
        incoming = done.get(str(key))
        if not isinstance(incoming, dict) or any(incoming.get(field) != saved.get(field) for field in ("exercise", "kind", "value", "success")):
            raise HTTPException(status_code=409, detail="Nie mozna cofnac ani zmienic zapisanej serii")


def _cycle_max_day(exercise: str, cycle: str) -> int:
    max_day = 0
    path = plan_file_for(exercise)
    if path and path.exists():
        try:
            candidates = extract_candidates(json.loads(path.read_text(encoding="utf-8")), {"exercise": exercise})
            pool = [item for item in candidates if _cycle_matches(cycle, item.get("cycle"))] or candidates
            max_day = max((int(item.get("dayIndex") or 0) for item in pool), default=0)
        except Exception:
            max_day = 0
    return max_day


def advance_state(db: sqlite3.Connection, exercise: str):
    row = db.execute("SELECT * FROM exercise_state WHERE exercise=?", (exercise,)).fetchone()
    if not row:
        return

    current_day = int(row["day_index"] or 1)
    cycle_key = row["cycle_key"] if "cycle_key" in row.keys() else ""
    cycle = str(row["cycle"] or cycle_key or "")
    max_day = _cycle_max_day(exercise, cycle)

    if max_day and current_day >= max_day:
        next_date = (today() + dt.timedelta(days=3)).isoformat()
        _update_state_row(
            db,
            exercise,
            day_index=1,
            next_available_on=next_date,
            pending_test=1,
            awaiting_test_result=1,
            failure_streak=0,
        )
        return

    if exercise == "abs":
        delay_days = 1
    else:
        delay_days = 3 if current_day % 3 == 0 else 2
    next_date = (today() + dt.timedelta(days=delay_days)).isoformat()
    _update_state_row(
        db,
        exercise,
        day_index=current_day + 1,
        next_available_on=next_date,
        pending_test=0,
        awaiting_test_result=0,
        failure_streak=0,
    )


def reset_cycle_after_failure(db: sqlite3.Connection, exercise: str) -> None:
    row = db.execute("SELECT * FROM exercise_state WHERE exercise=?", (exercise,)).fetchone()
    if not row:
        return
    delay_days = 1 if exercise == "abs" else 3
    _update_state_row(
        db,
        exercise,
        day_index=1,
        next_available_on=(today() + dt.timedelta(days=delay_days)).isoformat(),
        pending_test=0,
        awaiting_test_result=0,
        failure_streak=int(row["failure_streak"] or 0) + 1,
    )

def _validated_session_steps(items: list[dict[str, Any]], done: Any, complete: bool = True) -> list[dict[str, Any]]:
    if not isinstance(done, dict):
        raise HTTPException(status_code=400, detail="Nieprawidlowy zapis postepu treningu")

    expected: list[tuple[str, str]] = []
    for item in items:
        exercise = canonical_exercise(item.get("exercise"))
        if exercise not in DISPLAY:
            continue
        planned_sets = normalize_number_list(item.get("sets") or [])
        if item.get("isTest") or not planned_sets:
            expected.append((exercise, "test"))
        else:
            expected.extend((exercise, "set") for _ in planned_sets)

    if complete and (len(done) > len(expected) or not set(map(str, done)).issubset({str(i) for i in range(len(expected))})):
        raise HTTPException(status_code=400, detail="Nieprawidlowa kolejnosc serii")
    if not complete:
        if len(done) > len(expected) or set(map(str, done)) != {str(i) for i in range(len(done))}:
            raise HTTPException(status_code=400, detail="Nieprawidlowa kolejnosc serii")
        expected = expected[:len(done)]
    validated: list[dict[str, Any]] = []
    for index, (exercise, kind) in enumerate(expected):
        value = done.get(str(index), done.get(index))
        if not isinstance(value, dict):
            raise HTTPException(status_code=409, detail="Trening nie jest jeszcze kompletny")
        if canonical_exercise(value.get("exercise")) != exercise or value.get("kind") != kind:
            raise HTTPException(status_code=400, detail="Kroki treningu nie pasuja do zapisanej sesji")
        try:
            raw_reps = value.get("value")
            reps = int(raw_reps)
            if isinstance(raw_reps, bool) or float(raw_reps) != reps:
                raise ValueError("Repetitions must be whole numbers")
        except (TypeError, ValueError, OverflowError):
            raise HTTPException(status_code=400, detail="Nieprawidlowy wynik serii")
        if kind == "test" and reps <= 0:
            raise HTTPException(status_code=400, detail="Wynik testu musi byc wiekszy od zera")
        if kind == "set" and reps < 0:
            raise HTTPException(status_code=400, detail="Liczba powtorzen nie moze byc ujemna")
        validated.append(
            {
                "exercise": exercise,
                "kind": kind,
                "value": reps,
                "success": bool(value.get("success", True)),
            }
        )

    return validated


@app.post("/api/workout-session/complete")
async def complete_session(payload: dict[str, Any], _: Any = Depends(account_context)):
    session_id = payload.get("session_id")
    if not session_id:
        raise HTTPException(status_code=400, detail="Missing session_id")

    progress = payload.get("progress") or {}
    done = progress.get("done") or {}
    now = dt.datetime.now().isoformat(timespec="seconds")
    recorded: list[dict[str, Any]] = []

    # Validate the whole session before creating the safety snapshot. No plan or
    # history rows are changed unless this backup succeeds.
    with conn() as db:
        row = db.execute("SELECT * FROM workout_sessions WHERE id=?", (session_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Session not found")
        if row["status"] == "completed":
            return {"ok": True, "alreadyCompleted": True}
        if row["status"] != "in_progress":
            raise HTTPException(status_code=409, detail="Ta sesja nie jest juz aktywna")
        _check_saved_progress(row, payload, progress)
        session_payload = json.loads(row["payload_json"] or "{}")
        _validated_session_steps(session_payload.get("items") or [], done)

    try:
        before_backup = create_backup("before-workout-complete")
    except Exception as exc:
        raise HTTPException(
            status_code=500,
            detail="Nie udalo sie zabezpieczyc danych. Trening nie zostal zakonczony.",
        ) from exc

    with conn() as db:
        db.execute("BEGIN IMMEDIATE")
        row = db.execute("SELECT * FROM workout_sessions WHERE id=?", (session_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Session not found")
        if row["status"] == "completed":
            return {"ok": True, "alreadyCompleted": True}
        if row["status"] != "in_progress":
            raise HTTPException(status_code=409, detail="Ta sesja nie jest juz aktywna")

        _check_saved_progress(row, payload, progress)
        session_payload = json.loads(row["payload_json"] or "{}")
        items = session_payload.get("items") or []
        validated = _validated_session_steps(items, done)

        done_by_exercise: dict[str, list[int]] = {}
        success_by_exercise: dict[str, list[bool]] = {}
        tests: dict[str, int] = {}
        for value in validated:
            exercise = value["exercise"]
            if value["kind"] == "test":
                tests[exercise] = value["value"]
            else:
                done_by_exercise.setdefault(exercise, []).append(value["value"])
                success_by_exercise.setdefault(exercise, []).append(value["success"])

        for item in items:
            exercise = canonical_exercise(item.get("exercise"))
            if exercise not in DISPLAY:
                continue

            planned_sets = normalize_number_list(item.get("sets") or [])
            is_test = bool(item.get("isTest") or not planned_sets)
            if is_test:
                measured = tests[exercise]
                db.execute(
                    """
                    INSERT INTO training_events(event_date, type, exercise, success, measured_reps, sets_json, note)
                    VALUES (?, 'test', ?, NULL, ?, '[]', ?)
                    """,
                    (iso_today(), exercise, measured, "test z aplikacji"),
                )
                record_test_result(db, exercise, measured)
                recorded.append({"exercise": exercise, "type": "test", "value": measured})
            else:
                sets = done_by_exercise[exercise]
                success = int(all(success_by_exercise.get(exercise, [])))
                if any(actual < minimum for actual, minimum in zip(sets, planned_sets)):
                    success = 0
                db.execute(
                    """
                    INSERT INTO training_events(event_date, type, exercise, success, measured_reps, sets_json, note)
                    VALUES (?, 'workout', ?, ?, NULL, ?, ?)
                    """,
                    (iso_today(), exercise, success, json.dumps(sets), "trening z aplikacji"),
                )
                if success:
                    advance_state(db, exercise)
                else:
                    reset_cycle_after_failure(db, exercise)
                recorded.append({"exercise": exercise, "type": "workout", "sets": sets, "success": bool(success)})

        completed_progress = {
            **progress,
            "done": done,
            "currentStepIndex": len(validated),
            "completedAt": now,
        }
        db.execute(
            """
            UPDATE workout_sessions
            SET status='completed', current_step_index=?, progress_json=?, updated_at=?, completed_at=?
            WHERE id=? AND status='in_progress'
            """,
            (len(validated), json.dumps(completed_progress), now, now, session_id),
        )
        db.commit()

    after_backup = None
    backup_warning = None
    try:
        after_backup = create_backup("after-workout-complete")
    except Exception as exc:
        # The pre-change backup already protects the data, so a failure of the
        # second snapshot must not roll back a completed workout.
        backup_warning = str(exc)

    with conn() as db:
        plan_by_exercise = {
            item["exercise"]: item
            for item in plan_status_items(db)
            if item["exercise"] in {entry["exercise"] for entry in recorded}
        }

    summary_items = []
    for entry in recorded:
        exercise = entry["exercise"]
        summary_items.append(
            {
                **entry,
                "displayName": DISPLAY.get(exercise, exercise),
                "totalReps": (
                    sum(entry.get("sets") or [])
                    if entry.get("type") == "workout"
                    else int(entry.get("value") or 0)
                ),
                "nextPlan": plan_by_exercise.get(exercise),
            }
        )

    return {
        "ok": True,
        "alreadyCompleted": False,
        "recorded": recorded,
        "summary": {
            "completedAt": now,
            "items": summary_items,
            "backupVerified": bool(before_backup.get("verified")),
            "postCompletionBackupVerified": bool(after_backup and after_backup.get("verified")),
            "backupWarning": backup_warning,
        },
    }

@app.post("/api/workout-session/abandon")
async def abandon_session(payload: dict[str, Any] | None = None, _: Any = Depends(account_context)):
    payload = payload or {}
    now = dt.datetime.now().isoformat(timespec="seconds")
    with conn() as db:
        db.execute("BEGIN IMMEDIATE")
        session_id = payload.get("session_id")
        if session_id:
            result = db.execute(
                "UPDATE workout_sessions SET status='abandoned', updated_at=? WHERE id=? AND status='in_progress'",
                (now, session_id),
            )
            if result.rowcount != 1:
                row = db.execute("SELECT status FROM workout_sessions WHERE id=?", (session_id,)).fetchone()
                if not row:
                    raise HTTPException(status_code=404, detail="Session not found")
                return {"ok": True, "alreadyClosed": True, "status": row["status"]}
        else:
            db.execute(
                "UPDATE workout_sessions SET status='abandoned', updated_at=? WHERE status='in_progress'",
                (now,),
            )
        db.commit()
    return {"ok": True, "alreadyClosed": False}

def max_test_value(row: sqlite3.Row) -> int | None:
    def positive_integer(raw: Any) -> int | None:
        try:
            value = int(raw)
            return value if value > 0 and float(raw) == value else None
        except (TypeError, ValueError, OverflowError):
            return None

    measured = row["measured_reps"] if "measured_reps" in row.keys() else None
    if measured not in (None, ""):
        return positive_integer(measured)
    raw_sets = row["sets_json"] if "sets_json" in row.keys() else None
    if raw_sets:
        try:
            sets = json.loads(raw_sets)
        except (TypeError, ValueError):
            return None
        # A MAX test is one measured set, never the biggest training set.
        if isinstance(sets, list) and len(sets) == 1:
            return positive_integer(sets[0])
    return None

def max_test_points(db: sqlite3.Connection) -> dict[str, list[dict[str, Any]]]:
    rows = db.execute(
        """
        SELECT *
        FROM training_events
        WHERE type = 'test'
        ORDER BY event_date, id
        """
    ).fetchall()

    buckets: dict[str, list[dict[str, Any]]] = {exercise: [] for exercise in DISPLAY}
    for row in rows:
        exercise = canonical_exercise(row["exercise"])
        if exercise not in buckets:
            continue
        date_value = parse_date(row["event_date"])
        value = max_test_value(row)
        if not date_value or value is None or value <= 0:
            continue
        buckets[exercise].append({"id": row["id"], "date": date_value.isoformat(), "value": int(value)})
    result = {}
    for exercise in DISPLAY:
        seen = set()
        points = []
        for point in buckets.get(exercise, []):
            key = (point["date"], point["value"])
            if key in seen:
                continue
            seen.add(key)
            points.append(point)
        points.sort(key=lambda item: (item["date"], item["id"]))
        result[exercise] = points
    return result


def max_test_reference(db: sqlite3.Connection, exercise: str) -> dict[str, Any]:
    points = [point for point in max_test_points(db).get(canonical_exercise(exercise), []) if point["date"] <= iso_today()]
    return {"lastTest": points[-1] if points else None,
            "record": max(points, key=lambda point: point["value"]) if points else None}


@app.get("/api/progress")
async def progress(_: Any = Depends(account_context)):
    ensure_schema()

    with conn() as db:
        buckets = max_test_points(db)
        items = []
        for exercise, display in DISPLAY.items():
            points = buckets[exercise]

            latest = points[-1]["value"] if points else 0
            last_test = points[-1] if points else None
            previous_test = points[-2] if len(points) >= 2 else None
            record = max(points, key=lambda point: point["value"]) if points else None
            change = None
            if previous_test:
                difference = latest - previous_test["value"]
                change = {"reps": difference, "percent": round(difference / previous_test["value"] * 100, 1)}
            goal = GOALS[exercise]
            state = db.execute("SELECT * FROM exercise_state WHERE exercise=?", (exercise,)).fetchone()
            planned = parse_date(state["next_available_on"]) if state else today()
            overdue = max(0, (today() - (planned or today())).days)

            forecast = max_test_forecast(points, goal, today())
            speed = f"{forecast['perWeek']} / tydz." if forecast["perWeek"] is not None else "brak danych"
            eta = forecast["date"] or forecast["message"]

            items.append(
                {
                    "exercise": exercise,
                    "displayName": display,
                    "current": latest,
                    "goal": goal,
                    "points": points,
                    "lastTest": last_test,
                    "previousTest": previous_test,
                    "record": record,
                    "change": change,
                    "testCount": len(points),
                    "speed": speed,
                    "eta": eta,
                    "forecast": forecast,
                    "overdueDays": overdue,
                }
            )

        return {"items": items}

@app.get("/api/history")
async def history(_: Any = Depends(account_context)):
    ensure_schema()
    with conn() as db:
        rows = db.execute(
            """
            SELECT *
            FROM training_events
            ORDER BY event_date DESC, id DESC
            LIMIT 500
            """
        ).fetchall()
        items = []
        for row in rows:
            item = dict(row)
            item.update(history_edits.metadata(db, item))
            exercise = canonical_exercise(item.get("exercise"))
            item["exercise"] = exercise
            item["displayName"] = DISPLAY.get(exercise, item.get("exercise"))
            try:
                sets = normalize_number_list(json.loads(item.get("sets_json") or "[]"))
            except Exception:
                sets = normalize_number_list(item.get("sets_json"))
            item["sets"] = sets
            if item.get("type") in {"workout", "skipped"} and exercise == "squats" and len(sets) == 4:
                item["setsDisplay"] = [*sets, "MAX"]
            else:
                item["setsDisplay"] = sets
            items.append(item)
        return {"items": items}

@app.get("/api/tests")
async def tests(_: Any = Depends(account_context)):
    ensure_schema()
    with conn() as db:
        rows = db.execute(
            """
            SELECT *
            FROM training_events
            WHERE type = 'test'
               OR (measured_reps IS NOT NULL AND measured_reps > 0 AND (sets_json IS NULL OR sets_json = '' OR sets_json = '[]'))
            ORDER BY event_date DESC, id DESC
            """
        ).fetchall()
        items = []
        seen = set()
        for row in rows:
            item = dict(row)
            item.update(history_edits.metadata(db, item))
            exercise = canonical_exercise(item.get("exercise"))
            if exercise not in DISPLAY:
                continue
            key = (item.get("event_date"), exercise, item.get("measured_reps"))
            if key in seen:
                continue
            seen.add(key)
            item["exercise"] = exercise
            item["displayName"] = DISPLAY.get(exercise, item.get("exercise"))
            item["type"] = "test"
            items.append(item)
        return {"items": items}


@app.get("/api/history/{event_id}/corrections")
async def history_corrections(event_id: int, _: Any = Depends(account_context)):
    ensure_schema()
    with conn() as db:
        item = history_edits.event_row(db, event_id)
        item.update(history_edits.metadata(db, item))
        rows = db.execute("SELECT * FROM history_corrections WHERE event_id=? ORDER BY id DESC", (event_id,)).fetchall()
        changes = [{"id": row["id"], "createdAt": row["created_at"], "reason": row["reason"],
                    "before": json.loads(row["before_json"]), "after": json.loads(row["after_json"])} for row in rows]
        return {"item": item, "changes": changes}


@app.post("/api/history/{event_id}/preview")
async def preview_history_correction(event_id: int, payload: dict[str, Any], _: Any = Depends(account_context)):
    ensure_schema()
    with conn() as db:
        return history_edits.prepare(db, event_id, payload, canonical_exercise, cycle_for_test_value, TOKEN)


@app.post("/api/history/{event_id}/correct")
async def correct_history(event_id: int, payload: dict[str, Any], _: Any = Depends(account_context)):
    ensure_schema()
    request_id, request_hash = history_edits.request_identity(event_id, payload)
    # Snapshot before the transaction; recheck the row, plan and signed preview
    # inside the write lock. A lost response can be safely replayed by request ID.
    with BACKUP_LOCK:
        with conn() as db:
            replay = history_edits.replay(db, request_id, request_hash)
            if replay:
                return replay
            preview = history_edits.prepare(db, event_id, payload, canonical_exercise, cycle_for_test_value, TOKEN)
            if payload.get("previewToken") != preview["previewToken"]:
                raise HTTPException(409, "Podglad jest nieaktualny. Sprawdz zmiany ponownie.")
        try:
            backup = create_backup("before-history-correction")
        except Exception as exc:
            raise HTTPException(500, "Nie udalo sie zabezpieczyc danych. Korekta nie zostala zapisana.") from exc
        with conn() as db:
            db.execute("BEGIN IMMEDIATE")
            replay = history_edits.replay(db, request_id, request_hash)
            if replay:
                return replay
            preview = history_edits.prepare(db, event_id, payload, canonical_exercise, cycle_for_test_value, TOKEN)
            if payload.get("previewToken") != preview["previewToken"]:
                raise HTTPException(409, "Podglad jest nieaktualny. Sprawdz zmiany ponownie.")
            after = preview["after"]
            db.execute("UPDATE training_events SET measured_reps=?,sets_json=? WHERE id=?",
                       (after["measured_reps"], after["sets_json"], event_id))
            cursor = db.execute("""INSERT INTO history_corrections
                (event_id,request_id,request_hash,before_json,after_json,reason,created_at,backup_id)
                VALUES(?,?,?,?,?,?,?,?)""", (event_id, request_id, request_hash,
                json.dumps(preview["before"]), json.dumps(after), preview["reason"],
                dt.datetime.now(dt.timezone.utc).isoformat(), backup["id"]))
            return {"ok": True, "alreadyApplied": False, "correctionId": cursor.lastrowid,
                    "eventId": event_id, "planChanged": False}

@app.get("/api/debug/state")
async def debug_state(_: Any = Depends(account_context)):
    ensure_schema()
    with conn() as db:
        states = [dict(row) for row in db.execute("SELECT * FROM exercise_state ORDER BY exercise").fetchall()]
        return {"today": iso_today(), "states": states, "due": due_items(db)}




@app.get("/api/analytics")
def analytics(mode: str = "year", year: int | None = None, month: int | None = None,
              start: str | None = None, end: str | None = None, _: Any = Depends(account_context)):
    with conn() as db:
        return analytics_report.report(db, DISPLAY, canonical_exercise, profile_day(), mode, year, month, start, end)

def plan_status_items(db: sqlite3.Connection) -> list[dict[str, Any]]:
    order = {exercise: idx for idx, exercise in enumerate(("pushups", "pullups", "squats", "abs"))}
    result: list[dict[str, Any]] = []
    for state in db.execute("SELECT * FROM exercise_state ORDER BY exercise").fetchall():
        exercise = canonical_exercise(state["exercise"])
        if exercise not in DISPLAY:
            continue

        cycle = str(state["cycle"] or state["cycle_key"] or "")
        day_index = int(state["day_index"] or 1)
        max_day = _cycle_max_day(exercise, cycle)
        planned = parse_date(state["next_available_on"]) or today()
        days_until = (planned - today()).days
        overdue_days = max(0, -days_until)
        pending_test = bool(state["pending_test"])
        failure_streak = int(state["failure_streak"] or 0)

        if pending_test and days_until < 0:
            status = "overdue"
            status_label = "Test zalegly"
            reason = f"Test MAX czeka od {overdue_days} dni. Nowy cykl nie rozpocznie sie bez testu."
        elif pending_test and days_until == 0:
            status = "test_due"
            status_label = "Test gotowy"
            reason = "Cykl zakonczony. Wykonaj jedna serie MAX."
        elif pending_test:
            status = "rest"
            status_label = "Odpoczynek"
            reason = "Test MAX bedzie dostepny po dwoch pelnych dniach odpoczynku."
        elif days_until < 0:
            status = "overdue"
            status_label = "Czeka"
            reason = f"Dzien {day_index} czeka od {overdue_days} dni. Plan pozostaje na tym dniu."
        elif days_until == 0:
            status = "ready"
            status_label = "Gotowy"
            reason = f"Dzien {day_index} jest dostepny dzisiaj."
        elif failure_streak > 0 and day_index == 1:
            status = "rest"
            status_label = "Odpoczynek"
            reason = "Biezacy cykl rozpocznie sie ponownie od dnia 1 po wymaganym odpoczynku."
        else:
            status = "rest"
            status_label = "Odpoczynek"
            reason = "Kolejny dzien programu bedzie dostepny po wymaganym odpoczynku."

        workout = workout_item_for_state(db, state)
        latest = latest_event_for(db, exercise)
        result.append(
            {
                "exercise": exercise,
                "displayName": DISPLAY[exercise],
                "cycle": cycle,
                "dayIndex": day_index,
                "cycleDays": max_day,
                "cycleProgress": 100 if pending_test else round(min(day_index, max_day) / max_day * 100) if max_day else 0,
                "nextAvailableOn": planned.isoformat(),
                "daysUntil": max(0, days_until),
                "overdueDays": overdue_days,
                "pendingTest": pending_test,
                "testReference": workout.get("testReference") if pending_test else None,
                "failureStreak": failure_streak,
                "status": status,
                "statusLabel": status_label,
                "reason": reason,
                "sets": [] if pending_test else workout.get("sets", []),
                "restSeconds": workout.get("restSeconds", 0),
                "dailyAllowed": exercise == "abs",
                "scheduleLabel": "Codziennie" if exercise == "abs" else "Dzien odpoczynku miedzy treningami",
                "lastEvent": {
                    "date": latest["event_date"],
                    "type": latest["type"],
                    "success": latest["success"],
                } if latest else None,
            }
        )
    return sorted(result, key=lambda item: order.get(item["exercise"], 99))


@app.get("/api/plan")
async def plan(_: Any = Depends(account_context)):
    ensure_schema()
    with conn() as db:
        return {"date": iso_today(), "items": plan_status_items(db)}


register_mobile_api(app, {
    ("/health", "GET"): health,
    ("/auth/login", "POST"): login,
    ("/auth/register", "POST"): register,
    ("/auth/logout", "POST"): logout,
    ("/dashboard", "GET"): dashboard,
    ("/plan", "GET"): plan,
    ("/profile", "GET"): profile,
    ("/profile/measurements", "POST"): save_measurement,
    ("/progress", "GET"): progress,
    ("/history", "GET"): history,
    ("/analytics", "GET"): analytics,
    ("/workout-session/start", "POST"): start_session,
    ("/workout-session/current", "GET"): current_session,
    ("/workout-session/progress", "POST"): save_progress,
    ("/workout-session/complete", "POST"): complete_session,
}, require_auth)


if FRONTEND_DIR.exists():
    app.mount("/assets", StaticFiles(directory=FRONTEND_DIR / "assets"), name="assets")


@app.get("/{path:path}")
async def spa(path: str):
    index = FRONTEND_DIR / "index.html"
    if index.exists():
        return FileResponse(index)
    return {"ok": True, "message": "Training App API"}

# HOTFIX_V7_DAY_FLOW
# The functions below intentionally override the earlier planner helpers.
# They keep the training day as the unit of work and avoid dashboard 500s when
# one program JSON has a slightly different shape.
def _v7_group_index_for(exercises: list[str]) -> int | None:
    exercise_set = {canonical_exercise(x) for x in exercises}
    best_idx = None
    best_score = 0
    for idx, group in enumerate(TRAINING_GROUPS):
        score = len(exercise_set.intersection(group))
        if score > best_score:
            best_score = score
            best_idx = idx
    return best_idx if best_score > 0 else None


def _v7_ordered(items: list[dict[str, Any]], group: list[str]) -> list[dict[str, Any]]:
    order = {exercise: idx for idx, exercise in enumerate(group)}
    return sorted(items, key=lambda item: order.get(item.get("exercise"), 99))


def _v7_latest_resolved_training_day(db: sqlite3.Connection) -> dict[str, Any] | None:
    rows = db.execute(
        """
        SELECT event_date, exercise, type, id
        FROM training_events
        WHERE type IN ('workout', 'skipped')
        ORDER BY event_date DESC, id DESC
        LIMIT 40
        """
    ).fetchall()
    if not rows:
        return None
    latest_date = rows[0]["event_date"]
    day_rows = [row for row in rows if row["event_date"] == latest_date]
    exercises: list[str] = []
    for row in day_rows:
        exercise = canonical_exercise(row["exercise"])
        if exercise in DISPLAY and exercise not in exercises:
            exercises.append(exercise)
    return {
        "date": latest_date,
        "exercises": exercises,
        "groupIndex": _v7_group_index_for(exercises),
    }


def _v7_state_row_for_exercise(db: sqlite3.Connection, exercise: str):
    row = db.execute("SELECT * FROM exercise_state WHERE exercise=?", (exercise,)).fetchone()
    if row:
        return row
    db.execute(
        """
        INSERT OR IGNORE INTO exercise_state
        (exercise, display_name, cycle, day_index, next_available_on, pending_test, failure_streak)
        VALUES (?, ?, ?, 1, ?, 0, 0)
        """,
        (exercise, DISPLAY[exercise], default_cycle_for(db, exercise), iso_today()),
    )
    db.commit()
    return db.execute("SELECT * FROM exercise_state WHERE exercise=?", (exercise,)).fetchone()


def workout_item_for_state(db: sqlite3.Connection, state: sqlite3.Row) -> dict[str, Any]:
    exercise = canonical_exercise(state["exercise"])
    state_day_index = int(state["day_index"] or 1)
    display_day_index = state_day_index
    cycle = str(state["cycle"] or "")
    rest = 120 if exercise == "pullups" else 60
    sets: list[int] = []
    path = plan_file_for(exercise)

    if path and path.exists():
        try:
            candidates = extract_candidates(json.loads(path.read_text(encoding="utf-8")))
            exact = [
                item
                for item in candidates
                if int(item.get("dayIndex") or 0) == state_day_index
                and (not cycle or cycle in str(item.get("cycle", "")) or str(item.get("cycle", "")) in cycle)
            ]
            if not exact:
                exact = [item for item in candidates if int(item.get("dayIndex") or 0) == state_day_index]
            if not exact and candidates:
                exact = [candidates[(max(1, state_day_index) - 1) % len(candidates)]]
            if exact:
                chosen = exact[0]
                sets = normalize_number_list(chosen.get("sets"))
                rest = int(chosen.get("restSeconds") or rest)
                display_day_index = int(chosen.get("dayIndex") or state_day_index)
        except Exception:
            sets = []

    if not sets:
        sets = latest_workout_sets(db, exercise)

    planned = parse_date(state["next_available_on"]) or today()
    overdue = max(0, (today() - planned).days)
    return {
        "exercise": exercise,
        "displayName": DISPLAY[exercise],
        "sets": sets,
        "restSeconds": rest,
        "cycle": cycle,
        "dayIndex": display_day_index,
        "stateDayIndex": state_day_index,
        "dayLabel": f"Dzien {display_day_index}",
        "plannedDate": planned.isoformat(),
        "overdueDays": overdue,
        "status": "missed" if overdue > 0 else "planned",
    }


def due_items(db: sqlite3.Connection) -> list[dict[str, Any]]:
    latest = _v7_latest_resolved_training_day(db)
    if latest:
        latest_date = parse_date(latest.get("date")) or today()
        planned_date = latest_date + dt.timedelta(days=1)
        if planned_date > today():
            return []
        group_idx = latest.get("groupIndex")
        group = TRAINING_GROUPS[(group_idx + 1) % len(TRAINING_GROUPS)] if group_idx is not None else TRAINING_GROUPS[0]
    else:
        rows = db.execute("SELECT * FROM exercise_state ORDER BY exercise").fetchall()
        due = []
        for row in rows:
            exercise = canonical_exercise(row["exercise"])
            if exercise not in DISPLAY:
                continue
            planned = parse_date(row["next_available_on"]) or today()
            if planned <= today():
                due.append((planned, exercise))
        if not due:
            return []
        planned_date = min(item[0] for item in due)
        due_exercises = [exercise for planned, exercise in due if planned == planned_date]
        group_idx = _v7_group_index_for(due_exercises)
        group = TRAINING_GROUPS[group_idx] if group_idx is not None else due_exercises[:1]

    items = []
    for exercise in group:
        row = _v7_state_row_for_exercise(db, exercise)
        if not row:
            continue
        item = workout_item_for_state(db, row)
        item["plannedDate"] = planned_date.isoformat()
        item["overdueDays"] = max(0, (today() - planned_date).days)
        item["status"] = "missed" if item["overdueDays"] > 0 else "planned"
        item["trainingGroup"] = "+".join(group)
        items.append(item)
    return _v7_ordered(items, group)

# HOTFIX_V8_ABS_DAILY_PROGRESS
# Brzuszki can be done daily. They are added to the selected training day when
# available, but the app still chooses only one main training day at a time.
def _v8_state_available_on_or_before(db: sqlite3.Connection, exercise: str, date_value: dt.date) -> bool:
    row = db.execute("SELECT * FROM exercise_state WHERE exercise=?", (exercise,)).fetchone()
    if not row:
        return False
    planned = parse_date(row["next_available_on"]) or today()
    return planned <= date_value


def due_items(db: sqlite3.Connection) -> list[dict[str, Any]]:
    latest = _v7_latest_resolved_training_day(db) if "_v7_latest_resolved_training_day" in globals() else None

    if latest:
        latest_date = parse_date(latest.get("date")) or today()
        planned_date = latest_date + dt.timedelta(days=1)
        if planned_date > today():
            return []
        group_idx = latest.get("groupIndex")
        group = TRAINING_GROUPS[(group_idx + 1) % len(TRAINING_GROUPS)] if group_idx is not None else TRAINING_GROUPS[0]
    else:
        rows = db.execute("SELECT * FROM exercise_state ORDER BY exercise").fetchall()
        due = []
        for row in rows:
            exercise = canonical_exercise(row["exercise"])
            if exercise not in DISPLAY:
                continue
            planned = parse_date(row["next_available_on"]) or today()
            if planned <= today():
                due.append((planned, exercise))
        if not due:
            return []
        planned_date = min(item[0] for item in due)
        due_exercises = [exercise for planned, exercise in due if planned == planned_date]
        group_idx = _v7_group_index_for(due_exercises) if "_v7_group_index_for" in globals() else group_index_for(due_exercises)
        group = TRAINING_GROUPS[group_idx] if group_idx is not None else due_exercises[:1]

    # Abs/brzuszki rule: can be trained every day. Add it as an extra exercise
    # to pullups+squats days when it is available, instead of waiting only for
    # the pushups+abs day.
    if "abs" not in group and _v8_state_available_on_or_before(db, "abs", today()):
        group = [*group, "abs"]

    items = []
    for exercise in group:
        row = _v7_state_row_for_exercise(db, exercise) if "_v7_state_row_for_exercise" in globals() else state_row_for_exercise(db, exercise)
        if not row:
            continue
        item = workout_item_for_state(db, row)
        item["plannedDate"] = planned_date.isoformat()
        item["overdueDays"] = max(0, (today() - planned_date).days)
        item["status"] = "missed" if item["overdueDays"] > 0 else "planned"
        item["trainingGroup"] = "+".join(group)
        if exercise == "abs":
            item["dailyAllowed"] = True
        items.append(item)

    if "_v7_ordered" in globals():
        return _v7_ordered(items, group)
    order = {exercise: idx for idx, exercise in enumerate(group)}
    return sorted(items, key=lambda item: order.get(item.get("exercise"), 99))

# HOTFIX_V12_MAX_SET_AND_PARSER
def normalize_number_list(value: Any) -> list[int]:
    if isinstance(value, list):
        out = []
        for item in value:
            out.extend(normalize_number_list(item))
        return [n for n in out if n > 0]
    if isinstance(value, dict):
        out = []
        for item in value.values():
            out.extend(normalize_number_list(item))
        return [n for n in out if n > 0]
    if isinstance(value, (int, float)):
        n = int(value)
        return [n] if n > 0 else []
    if isinstance(value, str):
        # Handles cells like "max(minimum 24)" and "60 sekund".
        nums = [int(x) for x in re.findall(r"\d+", value)]
        return [n for n in nums if n > 0]
    return []


def extract_candidates(data: Any, context: dict[str, Any] | None = None) -> list[dict[str, Any]]:
    context = dict(context or {})
    found: list[dict[str, Any]] = []

    def local_rest(obj: dict[str, Any], fallback: int = 60) -> int:
        for key, value in obj.items():
            key_l = str(key).lower()
            if any(token in key_l for token in ["rest", "przerwa", "sekund"]):
                parsed = parse_rest(value)
                if parsed:
                    return parsed
        return fallback

    if isinstance(data, dict):
        local = dict(context)
        for key, value in data.items():
            key_l = str(key).lower()
            key_s = str(key)
            if re.search(r"\d+\s*-\s*\d+", key_s):
                local["cycle"] = key_s
            if "cycle" in key_l or "zakres" in key_l or "level" in key_l:
                local["cycle"] = str(value)
            if "day" in key_l or "dzien" in key_l:
                match = re.search(r"\d+", str(value))
                if match:
                    local["day_index"] = int(match.group(0))
            if ("day" in key_l or "dzien" in key_l) and re.search(r"\d+", key_s):
                local["day_index"] = int(re.search(r"\d+", key_s).group(0))

        explicit_sets: list[int] = []
        for key in ["sets", "sety", "serie", "series", "reps", "powtorzenia"]:
            if key in data:
                explicit_sets = normalize_number_list(data[key])
                if explicit_sets:
                    break

        row_sets: list[int] = []
        if not explicit_sets:
            for key, value in data.items():
                key_l = str(key).lower()
                if any(token in key_l for token in ["rest", "przerwa", "sekund", "czas", "date", "data", "cycle", "zakres", "level"]):
                    continue
                if ("day" in key_l or "dzien" in key_l) and not isinstance(value, (list, dict)):
                    continue
                nums = normalize_number_list(value)
                # Ignore long rest-like numbers unless the text clearly means a max/minimum set.
                if isinstance(value, str) and any(token in value.lower() for token in ["sekund", "second"]):
                    continue
                row_sets.extend(nums)

        sets = explicit_sets or row_sets
        if len(sets) >= 3:
            found.append(
                {
                    "sets": sets,
                    "restSeconds": local_rest(data, 120 if "pull" in str(local.get("exercise", "")).lower() else 60),
                    "cycle": str(local.get("cycle", "")),
                    "dayIndex": int(local.get("day_index", len(found) + 1) or 1),
                    "dayLabel": f"Dzien {int(local.get('day_index', len(found) + 1) or 1)}",
                }
            )

        for key, value in data.items():
            child_context = dict(local)
            key_s = str(key)
            maybe_exercise = canonical_exercise(key_s)
            if maybe_exercise in DISPLAY:
                child_context["exercise"] = maybe_exercise
            if re.search(r"\d+\s*-\s*\d+", key_s):
                child_context["cycle"] = key_s
            if ("day" in key_s.lower() or "dzien" in key_s.lower()) and re.search(r"\d+", key_s):
                child_context["day_index"] = int(re.search(r"\d+", key_s).group(0))
            found.extend(extract_candidates(value, child_context))
    elif isinstance(data, list):
        for idx, item in enumerate(data, start=1):
            child_context = dict(context)
            child_context.setdefault("day_index", idx)
            found.extend(extract_candidates(item, child_context))

    return found

# HOTFIX_V15_PROGRAM_SERIES_PARSER
PROGRAM_REST_VALUES = {30, 45, 60, 90, 120, 180}
PROGRAM_MARKER_VALUES = {0, 1, 2}


def program_sets_and_rest(exercise: str | None, value: Any, fallback_rest: int | None = None) -> tuple[list[int], int]:
    exercise = canonical_exercise(exercise or "")
    rest = fallback_rest or (120 if exercise == "pullups" else 60)
    # Native rows end with rest seconds and rest days; zero rest days is metadata.
    if (isinstance(value, list) and len(value) >= 5
            and isinstance(value[-2], (int, float)) and isinstance(value[-1], (int, float))
            and value[-2] in PROGRAM_REST_VALUES and value[-1] in PROGRAM_MARKER_VALUES):
        return normalize_number_list(value[:-2]), int(value[-2])
    nums = normalize_number_list(value)
    if len(nums) >= 2 and nums[-2] in PROGRAM_REST_VALUES and nums[-1] in PROGRAM_MARKER_VALUES:
        return nums[:-2], nums[-2]
    if len(nums) >= 2 and nums[-1] in PROGRAM_REST_VALUES and nums[-2] not in PROGRAM_REST_VALUES:
        return nums[:-1], nums[-1]
    return nums, rest


def extract_candidates(data: Any, context: dict[str, Any] | None = None) -> list[dict[str, Any]]:
    context = dict(context or {})
    found: list[dict[str, Any]] = []

    def candidate_from(raw: Any, local: dict[str, Any]) -> None:
        exercise = canonical_exercise(str(local.get("exercise", "")))
        fallback_rest = 120 if exercise == "pullups" else 60
        sets, rest = program_sets_and_rest(exercise, raw, fallback_rest)
        if len(sets) >= 3:
            day_index = int(local.get("day_index", len(found) + 1) or 1)
            found.append(
                {
                    "sets": sets,
                    "restSeconds": rest,
                    "cycle": str(local.get("cycle", "")),
                    "dayIndex": day_index,
                    "dayLabel": f"Dzien {day_index}",
                }
            )

    if isinstance(data, dict):
        local = dict(context)
        for key, value in data.items():
            key_s = str(key)
            key_l = key_s.lower()
            maybe_exercise = canonical_exercise(key_s)
            if maybe_exercise in DISPLAY:
                local["exercise"] = maybe_exercise
            if _cycle_bounds(key_s) is not None:
                local["cycle"] = key_s
            if "cycle" in key_l or "zakres" in key_l or "level" in key_l:
                local["cycle"] = str(value)
            if ("day" in key_l or "dzien" in key_l) and re.search(r"\d+", key_s):
                local["day_index"] = int(re.search(r"\d+", key_s).group(0))
            elif "day" in key_l or "dzien" in key_l:
                match = re.search(r"\d+", str(value))
                if match:
                    local["day_index"] = int(match.group(0))

        for key in ["sets", "sety", "serie", "series", "reps", "powtorzenia"]:
            if key in data:
                candidate_from(data[key], local)
                break

        for key, value in data.items():
            child = dict(local)
            key_s = str(key)
            key_l = key_s.lower()
            maybe_exercise = canonical_exercise(key_s)
            if maybe_exercise in DISPLAY:
                child["exercise"] = maybe_exercise
            if _cycle_bounds(key_s) is not None:
                child["cycle"] = key_s
            if ("day" in key_l or "dzien" in key_l) and re.search(r"\d+", key_s):
                child["day_index"] = int(re.search(r"\d+", key_s).group(0))
            if isinstance(value, list) and all(not isinstance(item, (dict, list)) for item in value):
                candidate_from(value, child)
            else:
                found.extend(extract_candidates(value, child))
    elif isinstance(data, list):
        for idx, item in enumerate(data, start=1):
            child = dict(context)
            child.setdefault("day_index", idx)
            if isinstance(item, list) and all(not isinstance(part, (dict, list)) for part in item):
                candidate_from(item, child)
            else:
                found.extend(extract_candidates(item, child))

    return found
# HOTFIX_V17_FRESH_START_TEST_FLOW_SCHEMA_COMPAT
# Fresh starts go through tests first. This version also supports older
# databases that still have cycle_key/awaiting_test_result NOT NULL columns.
def _cycle_bounds(label: Any) -> tuple[int, int] | None:
    text = str(label or "")
    match = re.search(r"(\d+)\s*-\s*(\d+)", text)
    if match:
        return int(match.group(1)), int(match.group(2))
    match = re.search(r"(\d+)\s*\+", text)
    if match:
        return int(match.group(1)), 10**9
    return None


def _cycle_matches(wanted: str, candidate: Any) -> bool:
    candidate_text = str(candidate or "").strip()
    wanted = str(wanted or "").strip()
    if not wanted or wanted == candidate_text:
        return True
    bounds = _cycle_bounds(wanted)
    return bounds is not None and bounds == _cycle_bounds(candidate_text)


def cycle_for_test_value(exercise: str, value: int | None) -> str:
    exercise = canonical_exercise(exercise)
    value = int(value or 0)
    path = plan_file_for(exercise)
    cycles: list[tuple[int, int, str]] = []
    if path and path.exists():
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            seen: set[str] = set()
            for item in extract_candidates(data, {"exercise": exercise}):
                label = str(item.get("cycle") or "")
                bounds = _cycle_bounds(label)
                if not bounds or label in seen:
                    continue
                seen.add(label)
                cycles.append((bounds[0], bounds[1], label))
        except Exception:
            cycles = []
    if cycles:
        cycles.sort(key=lambda row: (row[0], row[1], row[2]))
        for low, high, label in cycles:
            if low <= value <= high:
                return label
        if value < cycles[0][0]:
            return cycles[0][2]
        return cycles[-1][2]
    fallback = {
        "pushups": "1-10",
        "pullups": "1-5",
        "squats": "0-40",
        "abs": "0-20",
    }
    return fallback.get(exercise, "start")


def default_cycle_for(db: sqlite3.Connection, exercise: str) -> str:
    exercise = canonical_exercise(exercise)
    row = db.execute(
        """
        SELECT measured_reps FROM training_events
        WHERE lower(exercise) IN (?, ?)
          AND type = 'test'
          AND measured_reps IS NOT NULL
        ORDER BY event_date DESC, id DESC
        LIMIT 1
        """,
        (exercise.lower(), DISPLAY.get(exercise, exercise).lower()),
    ).fetchone()
    return cycle_for_test_value(exercise, int(row["measured_reps"]) if row else 0)


def _state_columns(db: sqlite3.Connection) -> set[str]:
    return columns(db, "exercise_state")


def _insert_state_row(
    db: sqlite3.Connection,
    exercise: str,
    cycle: str,
    next_on: str,
    pending_test: int,
    day_index: int = 1,
) -> None:
    exercise = canonical_exercise(exercise)
    if db.execute("SELECT 1 FROM exercise_state WHERE exercise=?", (exercise,)).fetchone():
        return
    cols = _state_columns(db)
    values: dict[str, Any] = {
        "exercise": exercise,
        "display_name": DISPLAY[exercise],
        "cycle": cycle,
        "cycle_key": cycle,
        "day_index": day_index,
        "next_available_on": next_on,
        "pending_test": pending_test,
        "awaiting_test_result": pending_test,
        "failure_streak": 0,
    }
    names = [name for name in values if name in cols]
    placeholders = ", ".join("?" for _ in names)
    db.execute(
        f"INSERT INTO exercise_state ({', '.join(names)}) VALUES ({placeholders})",
        [values[name] for name in names],
    )


def _update_state_row(db: sqlite3.Connection, exercise: str, **values: Any) -> None:
    exercise = canonical_exercise(exercise)
    cols = _state_columns(db)
    names = [name for name in values if name in cols]
    if not names:
        return
    assignments = ", ".join(f"{name}=?" for name in names)
    db.execute(
        f"UPDATE exercise_state SET {assignments} WHERE exercise=?",
        [values[name] for name in names] + [exercise],
    )


def record_test_result(db: sqlite3.Connection, exercise: str, measured: int | None) -> None:
    exercise = canonical_exercise(exercise)
    measured_value = int(measured or 0)
    cycle = cycle_for_test_value(exercise, measured_value)
    _insert_state_row(db, exercise, cycle, iso_today(), 1)
    if measured_value > 0:
        # The program requires two full rest days after a MAX test. The first
        # day of the selected cycle is therefore available on the third day.
        first_training_date = (today() + dt.timedelta(days=3)).isoformat()
        _update_state_row(
            db,
            exercise,
            cycle=cycle,
            cycle_key=cycle,
            day_index=1,
            next_available_on=first_training_date,
            pending_test=0,
            awaiting_test_result=0,
            failure_streak=0,
        )
    else:
        _update_state_row(
            db,
            exercise,
            day_index=1,
            next_available_on=iso_today(),
            pending_test=1,
            awaiting_test_result=1,
            failure_streak=0,
        )


def workout_item_for_state(db: sqlite3.Connection, state: sqlite3.Row) -> dict[str, Any]:
    exercise = canonical_exercise(state["exercise"])
    state_day_index = int(state["day_index"] or 1)
    cycle = str(state["cycle"] or state["cycle_key"] or "")
    planned = parse_date(state["next_available_on"]) or today()
    overdue = max(0, (today() - planned).days)

    if int(state["pending_test"] or 0):
        return {
            "exercise": exercise,
            "displayName": DISPLAY[exercise],
            "sets": [],
            "restSeconds": 0,
            "cycle": cycle,
            "dayIndex": 0,
            "stateDayIndex": state_day_index,
            "dayLabel": "Test",
            "plannedDate": planned.isoformat(),
            "overdueDays": overdue,
            "status": "missed" if overdue > 0 else "planned",
            "isTest": True,
            "testReference": max_test_reference(db, exercise),
        }

    display_day_index = state_day_index
    rest = 120 if exercise == "pullups" else 60
    sets: list[int] = []
    path = plan_file_for(exercise)

    if path and path.exists():
        try:
            candidates = extract_candidates(json.loads(path.read_text(encoding="utf-8")), {"exercise": exercise})
            pool = [item for item in candidates if _cycle_matches(cycle, item.get("cycle"))] or candidates
            exact = [item for item in pool if int(item.get("dayIndex") or 0) == state_day_index]
            if not exact and pool:
                day_numbers = [int(item.get("dayIndex") or 0) for item in pool if int(item.get("dayIndex") or 0) > 0]
                if day_numbers:
                    wrapped_day = ((max(1, state_day_index) - 1) % max(day_numbers)) + 1
                    exact = [item for item in pool if int(item.get("dayIndex") or 0) == wrapped_day]
            if not exact and pool:
                exact = [pool[(max(1, state_day_index) - 1) % len(pool)]]
            if exact:
                chosen = exact[0]
                sets = normalize_number_list(chosen.get("sets"))
                rest = int(chosen.get("restSeconds") or rest)
                display_day_index = int(chosen.get("dayIndex") or state_day_index)
        except Exception:
            sets = []

    if not sets:
        sets = latest_workout_sets(db, exercise)

    return {
        "exercise": exercise,
        "displayName": DISPLAY[exercise],
        "sets": sets,
        "restSeconds": rest,
        "cycle": cycle,
        "dayIndex": display_day_index,
        "stateDayIndex": state_day_index,
        "dayLabel": f"Dzien {display_day_index}",
        "plannedDate": planned.isoformat(),
        "overdueDays": overdue,
        "status": "missed" if overdue > 0 else "planned",
    }


def _pending_test_items(db: sqlite3.Connection) -> list[dict[str, Any]]:
    order = {exercise: idx for idx, exercise in enumerate(["pushups", "pullups", "squats", "abs"])}
    rows = db.execute("SELECT * FROM exercise_state WHERE pending_test=1").fetchall()
    items: list[dict[str, Any]] = []
    for row in rows:
        exercise = canonical_exercise(row["exercise"])
        if exercise not in DISPLAY:
            continue
        planned = parse_date(row["next_available_on"]) or today()
        if planned <= today():
            items.append(workout_item_for_state(db, row))
    return sorted(items, key=lambda item: order.get(item.get("exercise"), 99))


def has_completed_training_today(db: sqlite3.Connection) -> bool:
    return db.execute(
        "SELECT 1 FROM training_events WHERE event_date=? AND type IN ('workout', 'test') LIMIT 1",
        (iso_today(),),
    ).fetchone() is not None


def due_items(db: sqlite3.Connection) -> list[dict[str, Any]]:
    completed_exercises = {
        canonical_exercise(row["exercise"])
        for row in db.execute(
            "SELECT exercise FROM training_events WHERE event_date=? AND type IN ('workout', 'test')",
            (iso_today(),),
        )
    }
    # Keep one main training group per day, but an abs-only session must not
    # consume the day's main workout (including sessions saved by older code).
    if completed_exercises.intersection({"pushups", "pullups", "squats"}):
        return []

    rows = db.execute("SELECT * FROM exercise_state ORDER BY exercise").fetchall()
    due_rows: dict[str, sqlite3.Row] = {}
    due_dates: dict[str, dt.date] = {}
    pending_tests: list[tuple[dt.date, sqlite3.Row]] = []
    for row in rows:
        exercise = canonical_exercise(row["exercise"])
        if exercise not in DISPLAY or exercise in completed_exercises:
            continue
        planned = parse_date(row["next_available_on"]) or today()
        if planned > today():
            continue
        if int(row["pending_test"] or 0):
            pending_tests.append((planned, row))
        else:
            due_rows[exercise] = row
            due_dates[exercise] = planned

    # Abs (a workout or MAX test) accompany the selected main training group.
    # Their date must not turn them into a test-only day while a main workout
    # is available. Other overdue MAX tests retain their queue priority.
    abs_test = next((row for _, row in pending_tests if canonical_exercise(row["exercise"]) == "abs"), None)
    main_tests = [(planned, row) for planned, row in pending_tests if canonical_exercise(row["exercise"]) != "abs"]
    main_due_dates = [planned for planned, _ in main_tests] + [planned for exercise, planned in due_dates.items() if exercise != "abs"]
    oldest_date = min(main_due_dates) if main_due_dates else None
    oldest_tests = [row for planned, row in main_tests if planned == oldest_date]
    if oldest_tests:
        order = {exercise: idx for idx, exercise in enumerate(("pushups", "pullups", "squats", "abs"))}
        accompanying_abs = abs_test if abs_test is not None else due_rows.get("abs")
        if accompanying_abs is not None:
            oldest_tests.append(accompanying_abs)
        return sorted(
            [workout_item_for_state(db, row) for row in oldest_tests],
            key=lambda item: order.get(item.get("exercise"), 99),
        )

    primary_groups = [
        [exercise for exercise in ("pullups", "squats") if exercise in due_rows],
        [exercise for exercise in ("pushups",) if exercise in due_rows],
    ]
    available_group_indexes = [idx for idx, exercises in enumerate(primary_groups) if exercises]

    group: list[str] = []
    if len(available_group_indexes) == 1:
        group = primary_groups[available_group_indexes[0]]
    elif len(available_group_indexes) > 1:
        group_dates = {
            idx: min(due_dates[exercise] for exercise in primary_groups[idx])
            for idx in available_group_indexes
        }
        oldest_group_date = min(group_dates.values())
        oldest_group_indexes = [idx for idx in available_group_indexes if group_dates[idx] == oldest_group_date]
        latest = _v7_latest_resolved_training_day(db) if "_v7_latest_resolved_training_day" in globals() else None
        latest_group = latest.get("groupIndex") if latest else None
        preferred = 1 - int(latest_group) if latest_group in (0, 1) else None
        if preferred in oldest_group_indexes:
            group = primary_groups[preferred]
        else:
            selected = oldest_group_indexes[0]
            group = primary_groups[selected]

    if "abs" in due_rows or abs_test is not None:
        group = [*group, "abs"]
    if not group:
        return []

    items = []
    for exercise in group:
        row = abs_test if exercise == "abs" and abs_test is not None else due_rows.get(exercise)
        if row is None:
            continue
        item = workout_item_for_state(db, row)
        item["trainingGroup"] = "+".join(group)
        if exercise == "abs":
            item["dailyAllowed"] = True
        items.append(item)

    if "_v7_ordered" in globals():
        return _v7_ordered(items, group)
    order = {exercise: idx for idx, exercise in enumerate(group)}
    return sorted(items, key=lambda item: order.get(item.get("exercise"), 99))

@app.post("/api/admin/new-start")
async def new_start(_: Any = Depends(account_context)):
    ensure_schema()
    backup_error = None
    try:
        create_backup("before-new-start")
    except Exception as exc:
        backup_error = str(exc)

    with conn() as db:
        db.execute("DELETE FROM workout_sessions")
        db.execute("DELETE FROM training_events")
        db.execute("DELETE FROM exercise_state")
        for exercise in ["pushups", "pullups", "squats", "abs"]:
            cycle = cycle_for_test_value(exercise, 0)
            _insert_state_row(db, exercise, cycle, iso_today(), 1)
        db.commit()
    return {"ok": True, "mode": "tests", "backupError": backup_error}
