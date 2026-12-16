import asyncio
import datetime as dt
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from urllib.parse import urlsplit

from fastapi import HTTPException
from training_app import analytics_report, main


class AnalyticsTests(unittest.TestCase):
    def setUp(self):
        self.work = tempfile.TemporaryDirectory()
        root = Path(self.work.name)
        self.patches = [patch.object(main, "DATA_DIR", root), patch.object(main, "DB_PATH", root / "app.db"),
                        patch.object(main, "profile_day", return_value=dt.date(2026, 10, 8))]
        for item in self.patches: item.start()
        main.ensure_schema()

    def tearDown(self):
        for item in reversed(self.patches): item.stop()
        self.work.cleanup()

    def event(self, date="2026-10-08", kind="workout", exercise="pushups", sets=None, value=None, success=1, raw=None):
        with main.conn() as db:
            return db.execute("INSERT INTO training_events(event_date,type,exercise,success,sets_json,measured_reps) VALUES(?,?,?,?,?,?)",
                              (date, kind, exercise, success, raw if raw is not None else json.dumps(sets), value)).lastrowid

    def result(self, **params):
        return main.analytics(**params)

    def measurement(self, date="2026-10-08", weight=None, height=None):
        with main.conn() as db:
            return db.execute("INSERT INTO body_measurements(measured_on,weight_kg,height_cm,updated_at) VALUES(?,?,?,'now')", (date, weight, height)).lastrowid

    def test_weight_change_uses_first_and_last_date_not_insertion_or_extremes(self):
        self.measurement("2026-10-08", 81.5); self.measurement("2026-10-01", 82); self.measurement("2026-10-04", 80)
        summary = self.result()["weight"]
        self.assertEqual([p["date"] for p in summary["points"]], ["2026-10-01", "2026-10-04", "2026-10-08"])
        self.assertEqual((summary["first"]["value"], summary["last"]["value"], summary["change"]), (82, 81.5, -0.5))

    def test_weight_filters_share_inclusive_period_and_height_only_is_ignored(self):
        self.measurement("2026-09-30", 90); self.measurement("2026-10-01", 82)
        self.measurement("2026-10-07", height=180); self.measurement("2026-10-08", 81)
        summary = self.result(mode="range", start="2026-10-01", end="2026-10-07")["weight"]
        self.assertEqual(summary["count"], 1); self.assertIsNone(summary["change"])
        self.assertEqual(summary["last"]["value"], 82)
        self.assertEqual(self.result(mode="month", month=10)["weight"]["change"], -1)

    def test_weight_empty_is_not_zero_and_single_is_not_change(self):
        self.assertEqual(self.result()["weight"], {"count": 0, "first": None, "last": None, "change": None, "points": []})
        self.measurement(weight=81)
        self.assertIsNone(self.result()["weight"]["change"])

    def test_weight_gain_and_unchanged_are_actual_signed_changes(self):
        self.measurement("2026-10-01", 81); self.measurement("2026-10-04", 81); self.measurement(weight=82.2)
        self.assertEqual(self.result()["weight"]["change"], 1.2)
        self.assertEqual(self.result(mode="range", start="2026-10-01", end="2026-10-04")["weight"]["change"], 0)

    def test_weight_only_year_is_selectable_without_creating_active_days(self):
        self.measurement("2023-10-08", 80)
        result = self.result(year=2023)
        self.assertIn(2023, result["availableYears"]); self.assertEqual(result["activeDays"], 0)
        self.assertEqual(result["weight"]["last"]["value"], 80)

    def test_bad_weight_dates_and_values_are_not_chart_points(self):
        for index, value in enumerate((None, 'bad', float('inf'), 0, 9, 501)):
            self.measurement(f"2026-10-{index + 1:02d}", value)
        self.measurement("2026-02-30", 80); self.measurement("2026-10-09", 80)
        self.assertEqual(self.result()["weight"]["points"], [])

    def test_max_change_uses_first_last_test_not_best_or_training_series(self):
        self.event(kind="test", value=22); self.event(date="2026-10-01", kind="test", value=15)
        self.event(date="2026-10-04", kind="test", value=30); self.event(sets=[100])
        summary = self.item(self.result())["maxComparison"]
        self.assertEqual((summary["first"]["value"], summary["last"]["value"], summary["change"]), (15, 22, 7))
        self.assertEqual(summary["count"], 3)

    def test_max_empty_single_and_unknown_results_do_not_invent_change(self):
        self.assertIsNone(self.item(self.result())["maxComparison"]["last"])
        self.event(kind="test", value=22); self.event(date="2026-10-01", kind="test", sets=[3, 50])
        summary = self.item(self.result())["maxComparison"]
        self.assertEqual(summary["count"], 1); self.assertIsNone(summary["change"])

    def test_max_same_day_duplicates_and_attempts_do_not_imply_change_over_time(self):
        self.event(kind="test", value=22); self.event(kind="test", value=22); self.event(kind="test", value=23)
        summary = self.item(self.result())["maxComparison"]
        self.assertEqual(summary["count"], 2); self.assertEqual(summary["last"]["value"], 23); self.assertIsNone(summary["change"])

    def test_max_decrease_and_zero_stay_separate_per_exercise(self):
        self.event(date="2026-10-01", kind="test", value=30); self.event(kind="test", value=22)
        self.event(date="2026-10-01", kind="test", exercise="abs", value=40); self.event(kind="test", exercise="abs", value=40)
        result = self.result()
        self.assertEqual(self.item(result)["maxComparison"]["change"], -8)
        self.assertEqual(self.item(result, "abs")["maxComparison"]["change"], 0)
        self.assertIsNone(self.item(result, "pullups")["maxComparison"]["change"])

    def test_max_comparison_is_period_specific(self):
        self.event(date="2026-09-30", kind="test", value=10); self.event(kind="test", value=22)
        self.assertEqual(self.item(self.result())["maxComparison"]["change"], 12)
        self.assertIsNone(self.item(self.result(mode="month", month=10))["maxComparison"]["change"])

    def item(self, result, exercise="pushups"):
        return next(item for item in result["perExercise"] if item["exercise"] == exercise)

    def http(self, url, authorized=True):
        messages = []
        async def receive(): return {"type": "http.request", "body": b"", "more_body": False}
        async def send(message): messages.append(message)
        parsed = urlsplit(url)
        headers = [(b"authorization", ("Bearer " + main.TOKEN).encode())] if authorized else []
        scope = {"type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": "GET", "scheme": "http",
                 "path": parsed.path, "raw_path": parsed.path.encode(), "query_string": parsed.query.encode(), "root_path": "", "headers": headers,
                 "client": ("127.0.0.1", 1234), "server": ("127.0.0.1", 8000)}
        asyncio.run(main.app(scope, receive, send))
        return next(message["status"] for message in messages if message["type"] == "http.response.start"), json.loads(b"".join(message.get("body", b"") for message in messages if message["type"] == "http.response.body"))

    def test_default_year_stops_at_today_and_counts_unique_dates_not_exercises(self):
        self.event(sets=[10, 20]); self.event(exercise="abs", sets=[5, 6]); self.event(kind="test", value=22)
        self.event(date="2026-10-07", sets=[1, 2])
        result = self.result()
        self.assertEqual(result["range"], {"mode": "year", "start": "2026-01-01", "end": "2026-10-08", "days": 281})
        self.assertEqual((result["activeDays"], result["workoutDays"], result["testDays"], result["completedExerciseEntries"]), (2, 2, 1, 3))
        self.assertEqual(self.item(result)["totalReps"], 33)
        self.assertEqual(self.item(result)["bestTest"], 22)
        self.assertNotIn("totalReps", result)
        self.assertTrue(result["calendarDays"][-1]["workout"] and result["calendarDays"][-1]["test"])

    def test_month_filters_records_and_past_year_has_full_denominator(self):
        self.event(date="2025-12-31", sets=[7]); self.event(date="2026-09-30", sets=[8]); self.event(sets=[9])
        result = self.result(mode="month", year=2026, month=9)
        self.assertEqual(result["range"]["days"], 30); self.assertEqual(self.item(result)["totalReps"], 8)
        result = self.result(year=2025)
        self.assertEqual(result["range"]["end"], "2025-12-31"); self.assertEqual(result["daysElapsed"], 365)
        self.assertEqual(result["availableYears"], [2026, 2025])

    def test_leap_year_and_february_have_correct_denominators(self):
        self.assertEqual(self.result(year=2024)["range"]["days"], 366)
        self.assertEqual(self.result(mode="month", year=2024, month=2)["range"]["days"], 29)

    def test_custom_range_includes_both_bounds_and_spans_year_boundary(self):
        for date in ("2025-12-30", "2025-12-31", "2026-01-01", "2026-01-02"): self.event(date=date, sets=[10])
        result = self.result(mode="range", start="2025-12-31", end="2026-01-01")
        self.assertEqual(result["range"]["days"], 2); self.assertEqual(self.item(result)["totalReps"], 20)
        self.assertEqual(result["weekly"][0]["week"], "2026-W01")
        self.assertEqual(result["weekly"][0]["pushups"], 20)

    def test_empty_days_and_historical_skips_do_not_become_missed_training(self):
        self.event(kind="skipped", sets=[50]); self.event(kind="test", value=90, date="2026-10-09")
        result = self.result()
        self.assertEqual(result["activeDays"], 0); self.assertEqual(result["calendarDays"], [])
        self.assertNotIn("skippedDays", result); self.assertNotIn("completionRate", result)
        self.assertIsNone(self.item(result)["bestTest"])

    def test_test_only_day_has_one_max_not_training_sets_and_duplicates_follow_progress(self):
        first = self.event(kind="test", value=22, sets=[1, 100]); self.event(kind="test", value=22)
        self.event(kind="test", sets=[23])
        result = self.result()
        self.assertEqual(result["testDays"], 1); self.assertEqual(result["workoutDays"], 0)
        self.assertEqual(self.item(result)["tests"], 2); self.assertEqual(self.item(result)["bestTest"], 23)
        entry = result["calendarDays"][0]["entries"][0]
        self.assertEqual(entry["id"], first); self.assertIsNone(entry["sets"]); self.assertEqual(entry["value"], 22)
        self.assertEqual(self.item(result)["totalReps"], 0)

    def test_unknown_test_is_visible_but_does_not_invent_max(self):
        self.event(kind="test", sets=[10, 12])
        result = self.result()
        self.assertEqual(result["testDays"], 1); self.assertIsNone(result["calendarDays"][0]["entries"][0]["value"])
        self.assertIsNone(self.item(result)["bestTest"])

    def test_zero_repetition_attempt_is_still_a_recorded_training_day(self):
        self.event(sets=[0, 0], success=0)
        result = self.result()
        self.assertEqual(result["workoutDays"], 1); self.assertEqual(self.item(result)["totalReps"], 0)
        self.assertEqual(self.item(result)["bestSet"], 0)

    def test_missing_squat_max_is_not_invented_or_used_in_average(self):
        self.event(exercise="squats", sets=[16, 14, 16, 18])
        result = self.result(); item = self.item(result, "squats")
        self.assertEqual(item["totalReps"], 64); self.assertEqual(item["incompleteWorkouts"], 1)
        self.assertIsNone(item["averagePerWorkout"])
        self.assertTrue(result["calendarDays"][0]["entries"][0]["missingSquatMax"])

    def test_invalid_sets_are_not_dropped_or_normalized_into_fake_repetitions(self):
        for raw in ('not-json', '[10,-1]', '[10,true]', '[10,2.5]', '{}'):
            self.event(exercise="abs", raw=raw)
        result = self.result(); item = self.item(result, "abs")
        self.assertEqual(item["workouts"], 5); self.assertIsNone(item["totalReps"])
        self.assertIsNone(result["weekly"][-1]["abs"])
        self.assertIsNone(item["averagePerWorkout"])

    def test_exercises_and_same_day_attempts_stay_separate(self):
        self.event(sets=[10, 20]); self.event(sets=[5, 5]); self.event(exercise="pullups", sets=[2, 3])
        result = self.result(); item = self.item(result)
        self.assertEqual(item["workouts"], 2); self.assertEqual(item["trainingDays"], 1)
        self.assertEqual(item["averagePerWorkout"], 20); self.assertEqual(item["averagePerTrainingDay"], 40)
        self.assertEqual(self.item(result, "pullups")["totalReps"], 5)

    def test_weeks_with_no_events_are_present_as_empty_volume(self):
        self.event(date="2026-09-01", sets=[5]); self.event(date="2026-09-28", sets=[8])
        result = self.result(mode="month", year=2026, month=9)
        self.assertEqual(len(result["weekly"]), 5)
        self.assertEqual([item["pushups"] for item in result["weekly"]], [5, 0, 0, 0, 8])

    def test_bad_dates_and_unknown_exercises_do_not_pollute_calendar(self):
        for date in ("2026-02-30", "2026-1-01", "2026-09-01T12:00:00"):
            self.event(date=date, sets=[99])
        self.event(exercise="", sets=[99]); self.event(exercise="unknown", sets=[99])
        self.assertEqual(self.result()["calendarDays"], [])

    def test_filters_reject_future_reversed_invalid_mixed_and_excessive_ranges(self):
        for params in ({"mode": "bad"}, {"year": 2027}, {"year": 1899}, {"mode": "month", "month": 13}, {"mode": "month", "month": 11},
                       {"mode": "range", "start": "2026-10-08", "end": "2026-10-07"}, {"mode": "range", "start": "2026-02-30", "end": "2026-10-08"},
                       {"mode": "range", "start": "2026-10-07", "end": "2026-10-09"}, {"mode": "range", "start": "2000-01-01", "end": "2026-10-08"},
                       {"start": "2026-01-01"}, {"month": 1}, {"mode": "range", "year": 2026, "start": "2026-01-01", "end": "2026-10-08"}):
            with self.subTest(params=params), self.assertRaises(HTTPException) as caught: self.result(**params)
            self.assertEqual(caught.exception.status_code, 400)

    def test_reports_are_read_only_even_with_active_workout(self):
        self.event(sets=[10, 11])
        self.measurement(weight=81)
        with main.conn() as db:
            db.execute("INSERT INTO workout_sessions(session_date,status,payload_json,created_at,updated_at) VALUES('2026-10-08','in_progress','{}','now','now')")
        before = main.DB_PATH.read_bytes()
        for params in ({}, {"mode": "month", "month": 10}, {"mode": "range", "start": "2026-10-01", "end": "2026-10-08"}): self.result(**params)
        self.assertEqual(main.DB_PATH.read_bytes(), before)

    def test_http_filter_auth_validation_and_warsaw_day(self):
        self.event(sets=[10])
        self.assertEqual(self.http('/api/analytics?mode=month&year=2026&month=10', authorized=False)[0], 401)
        status, body = self.http('/api/analytics?mode=range&start=2026-10-08&end=2026-10-08')
        self.assertEqual(status, 200); self.assertEqual(body["daysElapsed"], 1)
        self.assertEqual(self.http('/api/analytics?mode=month&month=99')[0], 400)
        self.assertEqual(self.http('/api/analytics?year=abc')[0], 422)
        with patch.object(main, "today", return_value=dt.date(2026, 10, 7)):
            self.assertEqual(self.result()["range"]["end"], "2026-10-08")


if __name__ == '__main__': unittest.main()
