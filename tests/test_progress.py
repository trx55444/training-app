from __future__ import annotations

import asyncio
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import training_app.main as app_main


class ProgressTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        root = Path(self.directory.name)
        self.data_patch = patch.object(app_main, "DATA_DIR", root)
        self.db_patch = patch.object(app_main, "DB_PATH", root / "app.db")
        self.data_patch.start()
        self.db_patch.start()
        app_main.ensure_schema()

    def tearDown(self):
        self.db_patch.stop()
        self.data_patch.stop()
        self.directory.cleanup()

    def event(self, value=None, date="2026-09-03", exercise="pushups", kind="test", sets=None):
        with app_main.conn() as db:
            cursor = db.execute(
                "INSERT INTO training_events(event_date, type, exercise, success, measured_reps, sets_json) VALUES (?, ?, ?, 1, ?, ?)",
                (date, kind, exercise, value, json.dumps(sets) if sets is not None else None),
            )
            db.commit()
            return cursor.lastrowid

    def items(self):
        result = asyncio.run(app_main.progress())
        return {item["exercise"]: item for item in result["items"]}

    def test_training_sets_and_workout_measured_results_never_enter_max_progress(self):
        self.event(15, "2026-08-04")
        self.event(22)
        self.event(100, "2026-09-20", kind="workout", sets=[10, 12, 100])
        self.event(90, "2026-09-21", kind="skipped")
        item = self.items()["pushups"]
        self.assertEqual(item["current"], 22)
        self.assertEqual(item["previousTest"]["value"], 15)
        self.assertEqual(item["record"]["value"], 22)
        self.assertEqual(item["change"], {"reps": 7, "percent": 46.7})
        self.assertEqual(item["testCount"], 2)

    def test_chronology_not_import_order_and_record_not_latest(self):
        latest_id = self.event(22)
        self.event(30, "2025-07-29")
        self.event(15, "2026-08-04")
        item = self.items()["pushups"]
        self.assertEqual(item["lastTest"]["id"], latest_id)
        self.assertEqual(item["previousTest"]["value"], 15)
        self.assertEqual(item["record"], item["points"][0])
        self.assertEqual(item["current"], 22)

    def test_empty_data_is_not_zero_measurement(self):
        for exercise, item in self.items().items():
            self.assertEqual(item["goal"], app_main.GOALS[exercise])
            self.assertEqual(item["points"], [])
            self.assertEqual(item["testCount"], 0)
            for key in ("lastTest", "previousTest", "record", "change"):
                self.assertIsNone(item[key])

    def test_one_test_has_record_but_no_comparison(self):
        self.event(9, exercise="pullups")
        item = self.items()["pullups"]
        self.assertEqual(item["current"], 9)
        self.assertEqual(item["record"], item["lastTest"])
        self.assertIsNone(item["previousTest"])
        self.assertIsNone(item["change"])

    def test_decreasing_result_has_negative_change_and_preserves_record(self):
        self.event(9, "2026-08-04", exercise="pullups")
        self.event(6, exercise="pullups")
        item = self.items()["pullups"]
        self.assertEqual(item["change"], {"reps": -3, "percent": -33.3})
        self.assertEqual(item["record"]["value"], 9)

    def test_unchanged_result_has_zero_change(self):
        self.event(40, "2026-08-04", exercise="abs")
        self.event(40, exercise="abs")
        item = self.items()["abs"]
        self.assertEqual(item["change"], {"reps": 0, "percent": 0.0})
        self.assertEqual(item["record"]["date"], "2026-08-04")

    def test_exercises_are_separate(self):
        self.event(15, "2026-08-04")
        self.event(22)
        self.event(60, "2026-08-04", exercise="squats")
        self.event(65, exercise="squats")
        self.event(40, exercise="abs")
        items = self.items()
        self.assertEqual(items["pushups"]["change"]["reps"], 7)
        self.assertEqual(items["squats"]["change"]["reps"], 5)
        self.assertIsNone(items["abs"]["change"])
        self.assertEqual(items["pullups"]["testCount"], 0)

    def test_same_day_uses_id_order_and_existing_duplicate_policy(self):
        first = self.event(15)
        latest = self.event(22)
        self.event(22)
        item = self.items()["pushups"]
        self.assertEqual(item["testCount"], 2)
        self.assertEqual(item["previousTest"]["id"], first)
        self.assertEqual(item["lastTest"]["id"], latest)

    def test_legacy_single_set_is_allowed_but_multiple_sets_are_not_a_test_max(self):
        self.event(sets=[15], date="2026-08-04")
        self.event(sets=[10, 20, 99])
        item = self.items()["pushups"]
        self.assertEqual(item["current"], 15)
        self.assertEqual(item["testCount"], 1)

    def test_explicit_measured_test_value_takes_priority(self):
        self.event(22, sets=[8, 11, 99])
        self.assertEqual(self.items()["pushups"]["current"], 22)

    def test_invalid_measurements_are_not_truncated_or_replaced_by_sets(self):
        for value in (0, -5, "bad", 14.5):
            self.event(value, sets=[99])
        self.event(20, date="not-a-date")
        self.event(sets=["bad", 99])
        self.event(sets=[14.5])
        self.event(sets=[])
        self.assertEqual(self.items()["pushups"]["testCount"], 0)

    def test_aliases_are_grouped_and_unknown_exercises_ignored(self):
        self.event(15, "2026-08-04", exercise="Pompki")
        self.event(22, exercise="pushups")
        self.event(500, exercise="unknown")
        self.assertEqual(self.items()["pushups"]["testCount"], 2)

    def test_reading_progress_does_not_change_history_plan_or_session(self):
        self.event(22)

        def snapshot():
            with app_main.conn() as db:
                return {table: [tuple(row) for row in db.execute(f"SELECT * FROM {table} ORDER BY rowid")]
                        for table in ("training_events", "exercise_state", "workout_sessions")}

        before = snapshot()
        self.items()
        self.assertEqual(snapshot(), before)

    def test_forecast_uses_only_each_exercises_recent_measured_tests(self):
        import datetime as dt

        self.event(10, "2026-09-01")
        self.event(20, "2026-09-15")
        self.event(30, "2026-09-29")
        self.event(90, "2026-09-29", kind="workout", sets=[90])
        self.event(65, "2026-09-29", exercise="squats")
        with patch.object(app_main, "today", return_value=dt.date(2026, 9, 29)):
            items = self.items()
        self.assertEqual(items["pushups"]["forecast"]["date"], "2027-01-05")
        self.assertEqual(items["pushups"]["speed"], "5.0 / tydz.")
        self.assertEqual(items["pushups"]["eta"], "2027-01-05")
        self.assertEqual(items["squats"]["forecast"]["status"], "insufficient")
        self.assertEqual(items["pullups"]["forecast"]["status"], "no_tests")

    def pending_pushup_test(self):
        with app_main.conn() as db:
            db.execute("UPDATE exercise_state SET pending_test=0,next_available_on='2099-01-01'")
            db.execute("UPDATE exercise_state SET pending_test=1,next_available_on=? WHERE exercise='pushups'", (app_main.iso_today(),))

    def test_pending_test_shows_last_and_record_on_dashboard_plan_and_start(self):
        self.pending_pushup_test()
        self.event(30, "2026-08-04")
        self.event(22)
        self.event(99, "2026-09-20", kind="workout", sets=[99])
        self.event(200, exercise="squats")
        dashboard = asyncio.run(app_main.dashboard())["today"][0]
        plan = next(item for item in asyncio.run(app_main.plan())["items"] if item["exercise"] == "pushups")
        session = asyncio.run(app_main.start_session())["session"]
        for item in (dashboard, plan, session["payload"]["items"][0]):
            self.assertEqual(item["testReference"]["lastTest"]["value"], 22)
            self.assertEqual(item["testReference"]["record"]["value"], 30)

    def test_test_reference_handles_first_test_legacy_and_future_values(self):
        self.pending_pushup_test()
        with app_main.conn() as db:
            self.assertEqual(app_main.max_test_reference(db, "pushups"), {"lastTest": None, "record": None})
        self.event(sets=[15], date="2026-08-04")
        self.event(sets=[30, 99])
        self.event(14.5, sets=[200])
        self.event(999, "2099-01-01")
        reference = asyncio.run(app_main.dashboard())["today"][0]["testReference"]
        self.assertEqual(reference["lastTest"]["value"], 15)
        self.assertEqual(reference["record"]["value"], 15)

    def test_old_session_gets_corrected_max_without_rewriting_its_payload(self):
        self.pending_pushup_test()
        event_id = self.event(22)
        session = asyncio.run(app_main.start_session())["session"]
        with app_main.conn() as db:
            payload = session["payload"]
            del payload["items"][0]["testReference"]
            stored = json.dumps(payload)
            db.execute("UPDATE workout_sessions SET payload_json=? WHERE id=?", (stored, session["id"]))
            db.execute("UPDATE training_events SET measured_reps=25 WHERE id=?", (event_id,))
        for result in (asyncio.run(app_main.current_session()), asyncio.run(app_main.start_session())):
            item = result["session"]["payload"]["items"][0]
            self.assertEqual(item["testReference"]["lastTest"]["value"], 25)
            self.assertEqual(json.loads(result["session"]["payload_json"])["items"][0], item)
        with app_main.conn() as db:
            self.assertEqual(db.execute("SELECT payload_json FROM workout_sessions WHERE id=?", (session["id"],)).fetchone()[0], stored)


if __name__ == "__main__":
    unittest.main()
