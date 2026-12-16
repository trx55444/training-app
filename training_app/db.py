from __future__ import annotations

import json
import sqlite3
from contextlib import contextmanager
from datetime import date
from pathlib import Path
from typing import Iterator, Optional

from .planner import PROGRAM_FILES


SCHEMA_VERSION = 1


@contextmanager
def connect(db_path: Path) -> Iterator[sqlite3.Connection]:
    db_path.parent.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(db_path)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    try:
        yield connection
        connection.commit()
    finally:
        connection.close()


def init_db(db_path: Path, seed_dir: Optional[Path] = None) -> None:
    with connect(db_path) as db:
        db.executescript(
            """
            CREATE TABLE IF NOT EXISTS schema_meta (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS exercise_state (
                exercise TEXT PRIMARY KEY,
                cycle_key TEXT NOT NULL,
                day_index INTEGER NOT NULL,
                next_available_on TEXT NOT NULL,
                pending_test INTEGER NOT NULL DEFAULT 0,
                awaiting_test_result INTEGER NOT NULL DEFAULT 0,
                failure_streak INTEGER NOT NULL DEFAULT 0
            );

            CREATE TABLE IF NOT EXISTS events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                event_date TEXT NOT NULL,
                type TEXT NOT NULL,
                exercise TEXT NOT NULL,
                success INTEGER,
                measured_reps INTEGER,
                cycle_key TEXT,
                day_name TEXT,
                sets_json TEXT,
                note TEXT,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
            """
        )
        db.execute(
            "INSERT OR REPLACE INTO schema_meta (key, value) VALUES ('schema_version', ?)",
            (str(SCHEMA_VERSION),),
        )

    if seed_dir:
        seed_if_empty(db_path, seed_dir)


def seed_if_empty(db_path: Path, seed_dir: Path) -> None:
    with connect(db_path) as db:
        state_count = db.execute("SELECT COUNT(*) FROM exercise_state").fetchone()[0]
        event_count = db.execute("SELECT COUNT(*) FROM events").fetchone()[0]

        if state_count == 0:
            state_file = seed_dir / "planner_state.json"
            if state_file.exists():
                payload = json.loads(state_file.read_text(encoding="utf-8"))
                for exercise, state in payload.get("state", {}).items():
                    if exercise not in PROGRAM_FILES:
                        continue
                    db.execute(
                        """
                        INSERT INTO exercise_state (
                            exercise, cycle_key, day_index, next_available_on,
                            pending_test, awaiting_test_result, failure_streak
                        ) VALUES (?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            exercise,
                            state["cycle_key"],
                            int(state["day_index"]),
                            state["next_available_on"],
                            int(bool(state.get("pending_test", False))),
                            int(bool(state.get("awaiting_test_result", False))),
                            int(state.get("failure_streak", 0)),
                        ),
                    )

        if event_count == 0:
            history_file = seed_dir / "progress_history.json"
            if history_file.exists():
                payload = json.loads(history_file.read_text(encoding="utf-8"))
                for event in payload.get("events", []):
                    if event.get("exercise") not in PROGRAM_FILES:
                        continue
                    db.execute(
                        """
                        INSERT INTO events (
                            event_date, type, exercise, success, measured_reps,
                            cycle_key, day_name, sets_json, note
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            event["date"],
                            event["type"],
                            event["exercise"],
                            int(bool(event["success"])) if "success" in event else None,
                            event.get("measured_reps"),
                            event.get("cycle_key"),
                            event.get("day_name"),
                            json.dumps(event.get("sets", [])),
                            event.get("note"),
                        ),
                    )


def fetch_state_rows(db_path: Path) -> list[dict]:
    with connect(db_path) as db:
        rows = db.execute("SELECT * FROM exercise_state ORDER BY exercise").fetchall()
        return [dict(row) for row in rows]


def replace_state_rows(db_path: Path, rows: list[dict]) -> None:
    with connect(db_path) as db:
        for row in rows:
            db.execute(
                """
                INSERT INTO exercise_state (
                    exercise, cycle_key, day_index, next_available_on,
                    pending_test, awaiting_test_result, failure_streak
                ) VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(exercise) DO UPDATE SET
                    cycle_key=excluded.cycle_key,
                    day_index=excluded.day_index,
                    next_available_on=excluded.next_available_on,
                    pending_test=excluded.pending_test,
                    awaiting_test_result=excluded.awaiting_test_result,
                    failure_streak=excluded.failure_streak
                """,
                (
                    row["exercise"],
                    row["cycle_key"],
                    int(row["day_index"]),
                    row["next_available_on"],
                    int(row["pending_test"]),
                    int(row["awaiting_test_result"]),
                    int(row["failure_streak"]),
                ),
            )


def insert_event(
    db_path: Path,
    *,
    event_date: date,
    event_type: str,
    exercise: str,
    success: Optional[bool] = None,
    measured_reps: Optional[int] = None,
    cycle_key: Optional[str] = None,
    day_name: Optional[str] = None,
    sets: Optional[list[int]] = None,
    note: Optional[str] = None,
) -> None:
    with connect(db_path) as db:
        db.execute(
            """
            INSERT INTO events (
                event_date, type, exercise, success, measured_reps,
                cycle_key, day_name, sets_json, note
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                event_date.isoformat(),
                event_type,
                exercise,
                int(success) if success is not None else None,
                measured_reps,
                cycle_key,
                day_name,
                json.dumps(sets or []),
                note,
            ),
        )


def latest_events(db_path: Path, limit: int = 12) -> list[dict]:
    with connect(db_path) as db:
        rows = db.execute(
            """
            SELECT * FROM events
            ORDER BY event_date DESC, id DESC
            LIMIT ?
            """,
            (limit,),
        ).fetchall()
        return [dict(row) for row in rows]


def latest_test_reps(db_path: Path) -> dict[str, int]:
    with connect(db_path) as db:
        rows = db.execute(
            """
            SELECT exercise, measured_reps
            FROM events
            WHERE type = 'test' AND measured_reps IS NOT NULL
            ORDER BY event_date DESC, id DESC
            """
        ).fetchall()

    latest: dict[str, int] = {}
    for row in rows:
        if row["exercise"] not in latest:
            latest[row["exercise"]] = int(row["measured_reps"])
    return latest
