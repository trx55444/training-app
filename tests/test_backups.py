from __future__ import annotations

import asyncio
import datetime as dt
import json
import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

from fastapi import HTTPException

from training_app import backups
from training_app import main


class BackupTests(unittest.TestCase):
    def setUp(self):
        self.work = tempfile.TemporaryDirectory()
        self.directory = Path(self.work.name)
        self.data = patch.object(main, "DATA_DIR", self.directory)
        self.database = patch.object(main, "DB_PATH", self.directory / "app.db")
        self.data.start(); self.database.start()
        main.ensure_schema()
        with main.conn() as db:
            db.execute("INSERT INTO training_events(event_date,type,exercise,sets_json,note) VALUES('2026-10-06','workout','pushups','[10,11,12]','fixture')")
            db.execute("INSERT INTO workout_sessions(session_date,status,payload_json,progress_json,created_at,updated_at) VALUES('2026-10-06','in_progress','{}',?, '2026-10-06','2026-10-06')",
                       (json.dumps({"done": {"0": {"value": 10}}, "draft": {"value": 24}}),))

    def tearDown(self):
        self.database.stop(); self.data.stop(); self.work.cleanup()

    def training_data(self):
        with main.conn() as db:
            return {name: [tuple(row) for row in db.execute(f"SELECT * FROM {name} ORDER BY rowid")] for name in backups.REQUIRED_TABLES}

    def test_snapshot_restore_and_download_do_not_touch_training(self):
        before = self.training_data()
        result = main.create_backup("manual")
        report = main.check_backup(result["id"])
        self.assertTrue(report["ok"])
        self.assertEqual(report["counts"], {"exercise_state": 4, "training_events": 1, "workout_sessions": 1})
        self.assertEqual(result["sha256"], report["sha256"])
        self.assertEqual(self.training_data(), before)
        response = main.download_backup(result["id"])
        self.assertEqual(response.body, Path(result["path"]).read_bytes())
        self.assertEqual(response.headers["cache-control"], "no-store")
        self.assertIn("attachment", response.headers["content-disposition"])
        self.assertEqual(list((self.directory / "backups").glob(".restore-check-*")), [])
        self.assertEqual(list((self.directory / "backups").glob(".backup-*")), [])

    def test_daily_backup_deduplicates_and_catches_up_after_restart(self):
        first = main.daily_backup("2026-10-06")
        self.assertIsNone(main.daily_backup("2026-10-06"))
        second = main.daily_backup("2026-10-07")
        self.assertNotEqual(first["id"], second["id"])
        status = main.backup_status()
        self.assertEqual(len(status["items"]), 2)
        self.assertTrue(status["schedule"]["last_success_at"])

    def test_missing_daily_file_is_recreated(self):
        first = main.daily_backup("2026-10-06")
        Path(first["path"]).unlink()
        second = main.daily_backup("2026-10-06")
        self.assertTrue(Path(second["path"]).exists())
        self.assertEqual(len(main.backup_status()["items"]), 1)

    def test_daily_failure_is_visible_and_retry_recovers(self):
        with patch.object(backups, "snapshot", side_effect=OSError("disk full")):
            with self.assertRaises(OSError):
                main.daily_backup("2026-10-06")
        self.assertTrue(main.backup_status()["schedule"]["last_error"])
        self.assertIsNotNone(main.daily_backup("2026-10-06"))
        self.assertIsNone(main.backup_status()["schedule"]["last_error"])

    def test_retention_keeps_daily_and_working_copies_separately(self):
        before = self.training_data()
        legacy = self.directory / "backups" / "app-legacy.db"
        legacy.parent.mkdir()
        legacy.write_bytes(b"untouched migration copy")
        outside = self.directory / "training-backup-20000101-000000-000000.db"
        outside.write_bytes(b"not a managed file")
        with main.conn() as db:
            db.execute("INSERT INTO app_backups(created_at,reason,path,managed,sha256) VALUES('2000-01-01','manual',?,1,'dummy')", (str(outside),))
        daily = [main.daily_backup((dt.date(2026, 1, 1) + dt.timedelta(days=i)).isoformat()) for i in range(32)]
        working = [main.create_backup("manual") for _ in range(22)]
        self.assertFalse(Path(daily[0]["path"]).exists())
        self.assertFalse(Path(working[0]["path"]).exists())
        self.assertTrue(Path(daily[-1]["path"]).exists())
        self.assertTrue(Path(working[-1]["path"]).exists())
        self.assertEqual(len(list(legacy.parent.glob("training-backup-*.db"))), 50)
        self.assertEqual(legacy.read_bytes(), b"untouched migration copy")
        self.assertEqual(outside.read_bytes(), b"not a managed file")
        self.assertEqual(self.training_data(), before)

    def test_corruption_is_rejected(self):
        result = main.create_backup("manual")
        before = self.training_data()
        Path(result["path"]).write_bytes(b"corrupt backup")
        for action in (main.download_backup, main.check_backup):
            with self.assertRaises(HTTPException) as error:
                action(result["id"])
            self.assertEqual(error.exception.status_code, 409)
        self.assertTrue(main.backup_status()["items"][0]["checkError"])
        self.assertIsNone(main.backup_status()["items"][0]["restoreCheckedAt"])
        self.assertEqual(self.training_data(), before)

    def test_all_backup_routes_require_authentication(self):
        for route in main.app.routes:
            if route.path.startswith("/api/backups"):
                self.assertTrue(any(dependency.call is main.account_context and
                                any(auth.call is main.require_auth for auth in dependency.dependencies)
                                for dependency in route.dependant.dependencies))
        with self.assertRaises(HTTPException) as error:
            main.require_auth(None)
        self.assertEqual(error.exception.status_code, 401)

    def test_backup_paths_cannot_escape_the_backup_directory(self):
        outside = self.directory / "secret.db"
        outside.write_bytes(b"private")
        with main.conn() as db:
            cursor = db.execute("INSERT INTO app_backups(created_at,reason,path) VALUES('2000-01-01','manual',?)", (str(outside),))
            backup_id = cursor.lastrowid
        with self.assertRaises(HTTPException) as error:
            main.download_backup(backup_id)
        self.assertEqual(error.exception.status_code, 404)
        self.assertEqual(main.backup_status()["items"], [])

    def test_snapshot_of_wal_database_excludes_uncommitted_changes(self):
        with closing(sqlite3.connect(main.DB_PATH)) as writer:
            writer.execute("PRAGMA journal_mode=WAL")
            writer.execute("BEGIN IMMEDIATE")
            writer.execute("INSERT INTO training_events(event_date,type,exercise,sets_json) VALUES('2026-10-06','workout','abs','[5]')")
            result = backups.snapshot(main.DB_PATH, self.directory / "backups")
            self.assertEqual(result["counts"]["training_events"], 1)
            writer.rollback()

    def test_failed_snapshot_cleans_up_partial_files(self):
        with patch.object(backups, "check_restore", side_effect=RuntimeError("invalid copy")):
            with self.assertRaises(RuntimeError):
                main.create_backup("manual")
        self.assertEqual(list((self.directory / "backups").iterdir()), [])

    def test_scheduler_runs_without_a_dashboard_request(self):
        calls = []
        async def exercise():
            with patch.object(main, "daily_backup", side_effect=lambda: calls.append(True)):
                task = asyncio.create_task(main.backup_loop())
                for _ in range(50):
                    if calls:
                        break
                    await asyncio.sleep(0.01)
                task.cancel()
                with self.assertRaises(asyncio.CancelledError):
                    await task
        asyncio.run(exercise())
        self.assertEqual(calls, [True])


if __name__ == "__main__":
    unittest.main()
