"""Audited result corrections, deliberately separate from plan progression."""
from __future__ import annotations

import hashlib
import hmac
import json
import re
import sqlite3
from typing import Callable

from fastapi import HTTPException


def fingerprint(value) -> str:
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=True,
                                     separators=(",", ":")).encode()).hexdigest()


def ensure_schema(db: sqlite3.Connection) -> None:
    db.execute("""CREATE TABLE IF NOT EXISTS history_corrections (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        event_id INTEGER NOT NULL,
        request_id TEXT NOT NULL UNIQUE,
        request_hash TEXT NOT NULL,
        before_json TEXT NOT NULL,
        after_json TEXT NOT NULL,
        reason TEXT NOT NULL,
        created_at TEXT NOT NULL,
        backup_id INTEGER NOT NULL
    )""")
    db.execute("CREATE INDEX IF NOT EXISTS history_corrections_event ON history_corrections(event_id,id)")


def metadata(db: sqlite3.Connection, row: dict) -> dict:
    correction = db.execute("SELECT COUNT(*), MAX(created_at) FROM history_corrections WHERE event_id=?",
                            (row["id"],)).fetchone()
    return {"version": fingerprint(row), "correctionCount": correction[0], "correctedAt": correction[1]}


def event_row(db: sqlite3.Connection, event_id: int) -> dict:
    row = db.execute("SELECT * FROM training_events WHERE id=?", (event_id,)).fetchone()
    if not row:
        raise HTTPException(404, "Nie znaleziono zapisu w historii.")
    return dict(row)


def integer(value, minimum: int) -> int:
    if type(value) is not int or not minimum <= value <= 10000:
        raise HTTPException(400, f"Wpisz calkowita liczbe powtorzen od {minimum} do 10000.")
    return value


def prepare(db: sqlite3.Connection, event_id: int, payload: dict,
            canonical: Callable, cycle_for_value: Callable, secret: str) -> dict:
    allowed = {"version", "sets", "measured_reps", "reason", "request_id", "previewToken"}
    if set(payload) - allowed:
        raise HTTPException(400, "Mozna poprawic tylko powtorzenia lub wynik testu.")
    before = event_row(db, event_id)
    if payload.get("version") != fingerprint(before):
        raise HTTPException(409, "Ten zapis zostal zmieniony. Wczytaj go ponownie przed korekta.")
    exercise = canonical(before["exercise"])
    if exercise not in {"pushups", "pullups", "squats", "abs"} or before["type"] not in {"test", "workout"}:
        raise HTTPException(400, "Ten rodzaj zapisu nie obsluguje korekty wyniku.")
    if db.execute("SELECT 1 FROM workout_sessions WHERE status='in_progress' LIMIT 1").fetchone():
        raise HTTPException(409, "Najpierw zakoncz aktywny trening. Historia nie zostala zmieniona.")
    reason = payload.get("reason", "")
    if not isinstance(reason, str) or len(reason) > 300:
        raise HTTPException(400, "Powod korekty moze miec najwyzej 300 znakow.")
    after = dict(before)
    if before["type"] == "test":
        if "sets" in payload:
            raise HTTPException(400, "Test to jeden wynik MAX, nie lista serii.")
        after["measured_reps"] = integer(payload.get("measured_reps"), 1)
        after["sets_json"] = "[]"
    else:
        sets = payload.get("sets")
        if "measured_reps" in payload or not isinstance(sets, list) or not 1 <= len(sets) <= 30:
            raise HTTPException(400, "Trening musi zawierac od 1 do 30 rzeczywistych serii.")
        after["sets_json"] = json.dumps([integer(value, 0) for value in sets])
    if before["measured_reps"] == after["measured_reps"] and before["sets_json"] == after["sets_json"]:
        raise HTTPException(400, "Wynik nie zostal zmieniony.")
    # Formatting alone is not a correction of the actual sets.
    if before["type"] == "workout":
        try:
            if json.loads(before["sets_json"] or "[]") == json.loads(after["sets_json"]):
                raise HTTPException(400, "Wynik nie zostal zmieniony.")
        except (ValueError, TypeError):
            pass
    states = [dict(row) for row in db.execute("SELECT * FROM exercise_state ORDER BY exercise")]
    state = next((row for row in states if canonical(row["exercise"]) == exercise), None)
    tests = [dict(row) for row in db.execute("SELECT * FROM training_events WHERE type='test' ORDER BY event_date DESC,id DESC")
             if canonical(row["exercise"]) == exercise]
    latest = tests[0] if tests else None
    latest_test = before["type"] == "test" and latest is not None and latest["id"] == event_id
    impact = {
        "planChanged": False, "latestTest": latest_test,
        "currentCycle": (state.get("cycle") or state.get("cycle_key")) if state else None,
        "suggestedCycle": cycle_for_value(exercise, after["measured_reps"]) if latest_test else None,
        "message": ("Poprawiasz ostatni test MAX, na ktorym oparto cykl. Biezacy plan pozostanie bez zmian."
                    if latest_test else "Biezacy plan pozostanie bez zmian."),
        "outcomeMessage": "Ocena wykonania treningu pozostaje bez zmian." if before["type"] == "workout" else None,
    }
    signature = hmac.new(secret.encode(), fingerprint({"before": before, "after": after,
        "reason": reason.strip(), "states": states, "latest": latest}).encode(), hashlib.sha256).hexdigest()
    return {"before": before, "after": after, "reason": reason.strip(),
            "impact": impact, "previewToken": signature}


def request_identity(event_id: int, payload: dict) -> tuple[str, str]:
    request_id = payload.get("request_id")
    if not isinstance(request_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]{12,128}", request_id):
        raise HTTPException(400, "Brak poprawnego identyfikatora korekty.")
    return request_id, fingerprint({"event_id": event_id, "payload": payload})


def replay(db: sqlite3.Connection, request_id: str, request_hash: str) -> dict | None:
    row = db.execute("SELECT * FROM history_corrections WHERE request_id=?", (request_id,)).fetchone()
    if not row:
        return None
    if row["request_hash"] != request_hash:
        raise HTTPException(409, "Ten identyfikator byl juz uzyty do innej korekty.")
    return {"ok": True, "alreadyApplied": True, "correctionId": row["id"], "eventId": row["event_id"]}
