"""Private SQLite snapshots and isolated recovery checks; never restore live data."""
from __future__ import annotations

import datetime as dt
import hashlib
import os
import re
import sqlite3
import tempfile
from contextlib import closing
from pathlib import Path


MANAGED_NAME = re.compile(r"training-backup-\d{8}-\d{6}-\d{6}\.db\Z")
REQUIRED_TABLES = {"training_events", "exercise_state", "workout_sessions"}


def checksum(path: Path) -> str:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def private_directory(path: Path) -> None:
    path.mkdir(parents=True, exist_ok=True, mode=0o700)
    if path.is_symlink():
        raise RuntimeError("Katalog kopii nie moze byc dowiazaniem")
    path.chmod(0o700)


def checked_path(directory: Path, value: str) -> Path:
    path = Path(value)
    if directory.is_symlink() or path.is_symlink() or path.suffix != ".db" or path.resolve().parent != directory.resolve() or not path.is_file():
        raise FileNotFoundError("Kopia nie jest dostepna")
    return path


def inspect_database(db: sqlite3.Connection) -> dict[str, int]:
    if db.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
        raise RuntimeError("Kopia nie przeszla kontroli integralnosci")
    tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    if not REQUIRED_TABLES.issubset(tables):
        raise RuntimeError("Brak wymaganych tabel treningow")
    return {name: db.execute(f'SELECT COUNT(*) FROM "{name}"').fetchone()[0] for name in sorted(REQUIRED_TABLES)}


def check_restore(path: Path, directory: Path, expected_hash: str | None = None) -> dict:
    path = checked_path(directory, str(path))
    digest = checksum(path)
    if expected_hash and digest != expected_hash:
        raise RuntimeError("Zawartosc kopii zmienila sie od jej utworzenia")
    with tempfile.TemporaryDirectory(prefix=".restore-check-", dir=directory) as work:
        restored = Path(work) / "restored.db"
        with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as source:
            counts = inspect_database(source)
            with closing(sqlite3.connect(restored)) as destination:
                source.backup(destination)
                if inspect_database(destination) != counts:
                    raise RuntimeError("Odtworzona baza ma inne liczniki")
                # Check every row of the history, plan and session payloads,
                # not just an integrity check or a match of the row counts.
                available = {row[0] for row in source.execute("SELECT name FROM sqlite_master WHERE type='table'")}
                audited = {"history_corrections", "user_account", "auth_sessions", "body_measurements", "measurement_requests"} & available
                for name in sorted(REQUIRED_TABLES | audited):
                    query = f'SELECT * FROM "{name}" ORDER BY rowid'
                    if source.execute(query).fetchall() != destination.execute(query).fetchall():
                        raise RuntimeError("Odtworzone dane roznia sie od kopii")
    return {"sha256": digest, "counts": counts, "restoreCheckedAt": dt.datetime.now(dt.timezone.utc).isoformat()}


def snapshot(database: Path, directory: Path) -> dict:
    if not database.is_file():
        raise RuntimeError("Brak bazy danych do zapisania")
    private_directory(directory)
    target = directory / ("training-backup-" + dt.datetime.now().strftime("%Y%m%d-%H%M%S-%f") + ".db")
    fd, temporary = tempfile.mkstemp(prefix=".backup-", suffix=".db", dir=directory)
    os.close(fd)
    partial = Path(temporary)
    try:
        with closing(sqlite3.connect(database.resolve().as_uri() + "?mode=ro", uri=True)) as source:
            with closing(sqlite3.connect(partial)) as destination:
                source.backup(destination)
        report = check_restore(partial, directory)
        partial.replace(target)
        return {"path": str(target), "verified": True, "sizeBytes": target.stat().st_size, **report}
    finally:
        partial.unlink(missing_ok=True)


def prune(db: sqlite3.Connection, directory: Path, daily_keep: int = 30, recent_keep: int = 20) -> int:
    # Only new managed snapshots are eligible. Migration/deploy/manual files
    # made before this feature and files outside this directory stay untouched.
    rows = db.execute("SELECT id,path,reason FROM app_backups WHERE managed=1 AND pruned_at IS NULL AND sha256 IS NOT NULL ORDER BY id DESC").fetchall()
    daily = recent = removed = 0
    for backup_id, value, reason in rows:
        if reason == "daily":
            daily += 1
            keep = daily <= daily_keep
        else:
            recent += 1
            keep = recent <= recent_keep
        if keep:
            continue
        try:
            path = checked_path(directory, value)
            if not MANAGED_NAME.fullmatch(path.name):
                continue
            path.unlink()
        except FileNotFoundError:
            path = Path(value)
            if path.is_symlink() or path.resolve().parent != directory.resolve() or not MANAGED_NAME.fullmatch(path.name):
                continue
        db.execute("UPDATE app_backups SET pruned_at=? WHERE id=?", (dt.datetime.now(dt.timezone.utc).isoformat(), backup_id))
        removed += 1
    return removed
