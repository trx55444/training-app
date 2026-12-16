import asyncio
from contextlib import closing
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from uuid import uuid4

from fastapi import HTTPException
from training_app import history_edits
from training_app import main


class HistoryCorrectionTests(unittest.TestCase):
    def setUp(self):
        self.work = tempfile.TemporaryDirectory()
        root = Path(self.work.name)
        self.data = patch.object(main, "DATA_DIR", root)
        self.database = patch.object(main, "DB_PATH", root / "app.db")
        self.data.start(); self.database.start()
        main.ensure_schema()
        self.test_id = self.event("test", 22)
        self.workout_id = self.event("workout", sets=[16, 14, 16, 18], exercise="squats")

    def tearDown(self):
        self.database.stop(); self.data.stop(); self.work.cleanup()

    def event(self, kind, value=None, sets=None, exercise="pushups", date="2026-09-03"):
        with main.conn() as db:
            return db.execute("""INSERT INTO training_events
                (event_date,type,exercise,success,measured_reps,sets_json,note)
                VALUES(?,?,?,1,?,?, 'original note')""",
                (date, kind, exercise, value, json.dumps(sets or []))).lastrowid

    def snapshot(self):
        with main.conn() as db:
            return {table: [dict(row) for row in db.execute(f"SELECT * FROM {table} ORDER BY rowid")]
                    for table in ("training_events", "exercise_state", "workout_sessions", "history_corrections")}

    def draft(self, event_id=None, **values):
        event_id = self.test_id if event_id is None else event_id
        with main.conn() as db:
            row = history_edits.event_row(db, event_id)
        return {"version": history_edits.fingerprint(row), "reason": "literowka", **values}

    def preview(self, event_id=None, **values):
        event_id = self.test_id if event_id is None else event_id
        draft = self.draft(event_id, **(values or {"measured_reps": 30}))
        checked = asyncio.run(main.preview_history_correction(event_id, draft))
        return draft, checked

    def request(self, event_id=None, **values):
        draft, checked = self.preview(event_id, **values)
        return {**draft, "previewToken": checked["previewToken"], "request_id": str(uuid4())}

    def save(self, payload, event_id=None):
        return asyncio.run(main.correct_history(self.test_id if event_id is None else event_id, payload))

    def assert_rejected(self, status, action):
        before = self.snapshot()
        with self.assertRaises(HTTPException) as error:
            action()
        self.assertEqual(error.exception.status_code, status)
        self.assertEqual(self.snapshot(), before)

    def test_preview_is_read_only_and_warns_about_latest_test(self):
        before = self.snapshot()
        _, preview = self.preview()
        self.assertTrue(preview["impact"]["latestTest"])
        self.assertFalse(preview["impact"]["planChanged"])
        self.assertEqual(preview["impact"]["suggestedCycle"], main.cycle_for_test_value("pushups", 30))
        self.assertEqual(self.snapshot(), before)

    def test_test_correction_is_atomic_audited_and_does_not_advance_plan(self):
        before = self.snapshot()
        result = self.save(self.request())
        after = self.snapshot()
        self.assertTrue(result["ok"])
        self.assertEqual(after["exercise_state"], before["exercise_state"])
        self.assertEqual(after["workout_sessions"], before["workout_sessions"])
        self.assertEqual(after["training_events"][1:], before["training_events"][1:])
        corrected = after["training_events"][0]
        self.assertEqual(corrected["measured_reps"], 30)
        for key in ("id", "event_date", "exercise", "type", "success", "note"):
            self.assertEqual(corrected[key], before["training_events"][0][key])
        audit = after["history_corrections"][0]
        self.assertEqual(json.loads(audit["before_json"]), before["training_events"][0])
        self.assertEqual(json.loads(audit["after_json"]), corrected)
        self.assertEqual(audit["reason"], "literowka")
        with main.conn() as db:
            backup = db.execute("SELECT * FROM app_backups WHERE id=?", (audit["backup_id"],)).fetchone()
            self.assertTrue(backup["restore_checked_at"])
        self.assertEqual(asyncio.run(main.progress())["items"][0]["current"], 30)

    def test_lost_response_replay_does_not_apply_or_backup_twice(self):
        payload = self.request()
        first = self.save(payload)
        before = self.snapshot()
        with patch.object(main, "create_backup", side_effect=AssertionError("No second backup")):
            replay = self.save(payload)
        self.assertTrue(replay["alreadyApplied"])
        self.assertEqual(replay["correctionId"], first["correctionId"])
        self.assertEqual(self.snapshot(), before)

    def test_request_id_cannot_be_reused_for_a_different_body(self):
        payload = self.request(); self.save(payload)
        self.assert_rejected(409, lambda: self.save({**payload, "measured_reps": 31}))

    def test_stale_entry_version_does_not_overwrite_another_correction(self):
        payload = self.request()
        self.save(self.request(measured_reps=25))
        self.assert_rejected(409, lambda: self.save(payload))

    def test_changed_plan_invalidates_the_preview(self):
        payload = self.request()
        with main.conn() as db:
            db.execute("UPDATE exercise_state SET day_index=day_index+1 WHERE exercise='pushups'")
        self.assert_rejected(409, lambda: self.save(payload))

    def test_new_test_invalidates_preview_of_previously_latest_test(self):
        payload = self.request()
        self.event("test", 28, date="2026-10-01")
        self.assert_rejected(409, lambda: self.save(payload))

    def test_modified_value_reason_or_signature_requires_new_preview(self):
        payload = self.request()
        for change in ({"measured_reps": 99}, {"reason": "changed"}, {"previewToken": "forged"}):
            with self.subTest(change=change):
                self.assert_rejected(409, lambda: self.save({**payload, **change}))

    def test_backup_failure_keeps_data_unchanged(self):
        payload = self.request()
        with patch.object(main, "create_backup", side_effect=OSError("disk full")):
            self.assert_rejected(500, lambda: self.save(payload))

    def test_audit_failure_rolls_back_the_result_update(self):
        payload = self.request()
        with main.conn() as db:
            db.execute("CREATE TRIGGER reject_audit BEFORE INSERT ON history_corrections BEGIN SELECT RAISE(ABORT,'test failure'); END")
        before = self.snapshot()
        with self.assertRaises(Exception):
            self.save(payload)
        self.assertEqual(self.snapshot(), before)

    def activate(self):
        with main.conn() as db:
            db.execute("""INSERT INTO workout_sessions
                (session_date,status,payload_json,progress_json,created_at,updated_at)
                VALUES('2026-10-07','in_progress','{}','{}','2026-10-07','2026-10-07')""")

    def test_active_workout_blocks_preview_and_save(self):
        payload = self.request(); self.activate()
        self.assert_rejected(409, lambda: self.preview())
        self.assert_rejected(409, lambda: self.save(payload))

    def test_workout_started_during_backup_blocks_save(self):
        payload = self.request()
        original = main.create_backup
        def backup_then_start(reason):
            report = original(reason)
            self.activate()
            return report
        with patch.object(main, "create_backup", side_effect=backup_then_start):
            with self.assertRaises(HTTPException) as error:
                self.save(payload)
        self.assertEqual(error.exception.status_code, 409)
        self.assertEqual(self.snapshot()["history_corrections"], [])
        self.assertEqual(self.snapshot()["training_events"][0]["measured_reps"], 22)

    def test_historical_test_does_not_offer_restarting_current_cycle(self):
        old = self.event("test", 15, date="2026-08-04")
        _, preview = self.preview(old, measured_reps=18)
        self.assertFalse(preview["impact"]["latestTest"])
        self.assertIsNone(preview["impact"]["suggestedCycle"])

    def test_missing_squat_max_can_be_entered_only_as_an_actual_value(self):
        payload = self.request(self.workout_id, sets=[16, 14, 16, 18, 20])
        self.save(payload, self.workout_id)
        after = self.snapshot()
        self.assertEqual(json.loads(after["training_events"][1]["sets_json"]), [16, 14, 16, 18, 20])
        self.assertEqual(after["training_events"][1]["success"], 1)
        self.assertEqual(after["training_events"][1]["measured_reps"], None)
        history = asyncio.run(main.history())["items"]
        row = next(row for row in history if row["id"] == self.workout_id)
        self.assertEqual(row["setsDisplay"], [16, 14, 16, 18, 20])

    def test_workout_zero_is_valid_but_does_not_change_success_or_restart(self):
        before = self.snapshot()["exercise_state"]
        self.save(self.request(self.workout_id, sets=[0]), self.workout_id)
        self.assertEqual(self.snapshot()["training_events"][1]["success"], 1)
        self.assertEqual(self.snapshot()["exercise_state"], before)

    def test_invalid_test_values_and_unsupported_fields_are_rejected(self):
        for value in (None, 0, -1, 1.5, "30", True, [], 10001):
            draft = self.draft(measured_reps=value)
            self.assert_rejected(400, lambda: asyncio.run(main.preview_history_correction(self.test_id, draft)))
        for change in ({"event_date": "2026-10-07"}, {"success": 0}, {"type": "workout"}, {"exercise": "abs"}, {"sets": [30]}):
            draft = self.draft(measured_reps=30, **change)
            self.assert_rejected(400, lambda: asyncio.run(main.preview_history_correction(self.test_id, draft)))

    def test_invalid_sets_are_rejected_without_normalizing_or_dropping_values(self):
        for sets in (None, [], [1] * 31, [3, -1], [3, "4"], [True], [1.5], [10001]):
            draft = self.draft(self.workout_id, sets=sets)
            self.assert_rejected(400, lambda: asyncio.run(main.preview_history_correction(self.workout_id, draft)))

    def test_unchanged_values_do_not_create_an_audit_entry(self):
        self.assert_rejected(400, lambda: self.preview(measured_reps=22))
        self.assert_rejected(400, lambda: self.preview(self.workout_id, sets=[16, 14, 16, 18]))

    def test_reason_validation(self):
        for reason in (None, 3, "x" * 301):
            self.assert_rejected(400, lambda: self.preview(measured_reps=30, reason=reason))

    def test_metadata_and_previous_versions_are_visible_in_history_and_tests(self):
        self.save(self.request())
        for listing in (main.history, main.tests):
            row = next(item for item in asyncio.run(listing())["items"] if item["id"] == self.test_id)
            self.assertEqual(row["correctionCount"], 1)
            self.assertTrue(row["version"])
        audit = asyncio.run(main.history_corrections(self.test_id))
        self.assertEqual(audit["changes"][0]["before"]["measured_reps"], 22)
        self.assertEqual(audit["changes"][0]["after"]["measured_reps"], 30)

    def test_legacy_test_one_set_becomes_one_explicit_max(self):
        legacy = self.event("test", sets=[20], exercise="Pompki", date="2026-07-01")
        self.save(self.request(legacy, measured_reps=25), legacy)
        result = asyncio.run(main.history_corrections(legacy))["item"]
        self.assertEqual(result["sets_json"], "[]")
        self.assertEqual(result["measured_reps"], 25)

    def test_unknown_missing_and_non_editable_entries_are_rejected(self):
        with self.assertRaises(HTTPException) as error:
            asyncio.run(main.preview_history_correction(999, {}))
        self.assertEqual(error.exception.status_code, 404)
        for kind, exercise in (("skipped", "pushups"), ("test", "unknown")):
            event_id = self.event(kind, 20, exercise=exercise)
            self.assert_rejected(400, lambda: self.preview(event_id, measured_reps=30))

    def test_all_correction_routes_require_authentication(self):
        routes = [route for route in main.app.routes if getattr(route, "path", "").startswith("/api/history/")]
        self.assertEqual(len(routes), 3)
        for route in routes:
            self.assertTrue(any(dependency.call is main.account_context and
                                any(auth.call is main.require_auth for auth in dependency.dependencies)
                                for dependency in route.dependant.dependencies))
        with self.assertRaises(HTTPException) as error:
            main.require_auth("Bearer wrong")
        self.assertEqual(error.exception.status_code, 401)

    def test_backup_restore_checks_keep_the_audit_history(self):
        self.save(self.request())
        report = main.create_backup("manual")
        self.assertTrue(main.check_backup(report["id"])["ok"])
        import sqlite3
        with closing(sqlite3.connect(report["path"])) as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM history_corrections").fetchone()[0], 1)

    def test_invalid_request_identifiers_do_not_write_or_create_backup(self):
        payload = self.request()
        for request_id in (None, "", "short", "x" * 129, "../invalid-identifier", 123):
            with patch.object(main, "create_backup", side_effect=AssertionError("Invalid requests must not back up")):
                self.assert_rejected(400, lambda: self.save({**payload, "request_id": request_id}))

    def test_completed_session_receipt_and_older_audit_versions_are_immutable(self):
        with main.conn() as db:
            db.execute("""INSERT INTO workout_sessions
                (session_date,status,payload_json,progress_json,created_at,updated_at)
                VALUES('2026-09-03','completed','{}','{"original":22}','2026-09-03','2026-09-03')""")
        before = self.snapshot()["workout_sessions"]
        self.save(self.request())
        original_audit = self.snapshot()["history_corrections"][0]
        self.save(self.request(measured_reps=28))
        self.assertEqual(self.snapshot()["workout_sessions"], before)
        self.assertEqual(self.snapshot()["history_corrections"][0], original_audit)
        self.assertEqual(len(self.snapshot()["history_corrections"]), 2)

    def http(self, path, payload=None, authorized=True):
        messages = []
        async def receive():
            return {"type": "http.request", "body": json.dumps(payload).encode() if payload is not None else b"", "more_body": False}
        async def send(message):
            messages.append(message)
        headers = [(b"content-type", b"application/json")]
        if authorized:
            headers.append((b"authorization", ("Bearer " + main.TOKEN).encode()))
        scope = {"type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1",
                 "method": "POST" if payload is not None else "GET", "scheme": "http", "path": path,
                 "raw_path": path.encode(), "query_string": b"", "root_path": "", "headers": headers,
                 "client": ("127.0.0.1", 1234), "server": ("127.0.0.1", 8000)}
        asyncio.run(main.app(scope, receive, send))
        status = next(message["status"] for message in messages if message["type"] == "http.response.start")
        body = json.loads(b"".join(message.get("body", b"") for message in messages if message["type"] == "http.response.body"))
        return status, body

    def test_http_auth_preview_and_confirmed_correction_round_trip(self):
        base = f"/api/history/{self.test_id}"
        for suffix, payload in (("/corrections", None), ("/preview", {}), ("/correct", {})):
            self.assertEqual(self.http(base + suffix, payload, authorized=False)[0], 401)
        status, details = self.http(base + "/corrections")
        self.assertEqual(status, 200)
        draft = {"version": details["item"]["version"], "measured_reps": 30}
        status, preview = self.http(base + "/preview", draft)
        self.assertEqual(status, 200)
        status, report = self.http(base + "/correct", {**draft, "previewToken": preview["previewToken"], "request_id": str(uuid4())})
        self.assertEqual(status, 200)
        self.assertFalse(report["planChanged"])
        self.assertEqual(self.http(base + "/corrections")[1]["item"]["measured_reps"], 30)


if __name__ == "__main__":
    unittest.main()
