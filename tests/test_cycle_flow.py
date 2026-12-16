"""Exercise complete program cycles through the real API on isolated databases."""
import asyncio
import datetime as dt
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from training_app import main


class CycleFlowTests(unittest.TestCase):
    def setUp(self):
        self.work = tempfile.TemporaryDirectory()
        self.day = dt.date(2026, 10, 11)
        root = Path(self.work.name)
        self.patches = [patch.object(main, "DATA_DIR", root), patch.object(main, "DB_PATH", root / "app.db"),
                        patch.object(main, "today", side_effect=lambda: self.day),
                        patch.object(main, "profile_day", side_effect=lambda: self.day)]
        for item in self.patches:
            item.start()
        main.ensure_schema()
        with main.conn() as db:
            db.execute("UPDATE exercise_state SET next_available_on='2099-01-01',pending_test=0,day_index=1")
        self.programs = {key: json.loads(main.plan_file_for(key).read_text(encoding="utf-8")) for key in main.DISPLAY}

    def tearDown(self):
        for item in reversed(self.patches):
            item.stop()
        self.work.cleanup()

    def request(self, method, path, payload=None, expected=200):
        messages = []
        async def receive():
            return {"type": "http.request", "body": json.dumps(payload).encode() if payload is not None else b"", "more_body": False}
        async def send(message):
            messages.append(message)
        scope = {"type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": method, "scheme": "http",
                 "path": path, "raw_path": path.encode(), "query_string": b"", "root_path": "",
                 "headers": [(b"authorization", ("Bearer " + main.TOKEN).encode()), (b"content-type", b"application/json")],
                 "client": ("127.0.0.1", 1234), "server": ("127.0.0.1", 8000)}
        asyncio.run(main.app(scope, receive, send))
        status = next(message["status"] for message in messages if message["type"] == "http.response.start")
        body = json.loads(b"".join(message.get("body", b"") for message in messages if message["type"] == "http.response.body"))
        self.assertEqual(status, expected, (method, path, body))
        return body

    def states(self):
        with main.conn() as db:
            return {row["exercise"]: dict(row) for row in db.execute("SELECT * FROM exercise_state")}

    def due(self):
        return self.request("GET", "/api/dashboard")["today"]

    def pending(self, exercises):
        with main.conn() as db:
            for exercise in exercises:
                db.execute("UPDATE exercise_state SET pending_test=1,next_available_on=? WHERE exercise=?", (self.day.isoformat(), exercise))

    def steps(self, session, tests=None):
        done = {}
        for item in session["payload"]["items"]:
            exercise = item["exercise"]
            if item.get("isTest"):
                done[str(len(done))] = {"exercise": exercise, "kind": "test", "value": tests[exercise], "success": True}
            else:
                for index, value in enumerate(item["sets"]):
                    done[str(len(done))] = {"exercise": exercise, "kind": "set", "value": value + (2 if index == len(item["sets"]) - 1 else 0), "success": True}
        return done

    def finish(self, session, done):
        before = self.states()
        saved = {}
        for key, entry in done.items():
            saved[key] = entry
            result = self.request("POST", "/api/workout-session/progress", {
                "session_id": session["id"], "current_step_index": len(saved), "expected_revision": len(saved) - 1,
                "request_id": f"flow-{session['id']}-{key}", "progress": {"done": saved}})
            self.assertEqual(result["revision"], len(saved))
            self.assertEqual(self.states(), before, "Saving a series must not advance any exercise")
        payload = {"session_id": session["id"], "expected_revision": len(done), "progress": {"done": done}}
        result = self.request("POST", "/api/workout-session/complete", payload)
        with main.conn() as db:
            events = [tuple(row) for row in db.execute("SELECT * FROM training_events")]
        state = self.states()
        replay = self.request("POST", "/api/workout-session/complete", payload)
        self.assertTrue(replay["alreadyCompleted"])
        self.assertEqual(self.states(), state)
        with main.conn() as db:
            self.assertEqual([tuple(row) for row in db.execute("SELECT * FROM training_events")], events)
        self.assertIsNone(self.request("GET", "/api/workout-session/current")["session"])
        self.assertEqual(self.due(), [], "Completion must not offer another session on the same day")
        self.assertTrue(result["summary"]["backupVerified"])
        return result

    def full_cycle(self, exercise, initial, next_max, cycle, next_cycle):
        self.pending([exercise])
        session = self.request("POST", "/api/workout-session/start")["session"]
        self.assertEqual([(item["exercise"], item["sets"]) for item in session["payload"]["items"]], [(exercise, [])])
        self.finish(session, self.steps(session, {exercise: initial}))
        state = self.states()[exercise]
        self.assertEqual(state["cycle"], cycle)
        next_day = self.day + dt.timedelta(days=3)
        for delay in (1, 2):
            self.day = next_day - dt.timedelta(days=3 - delay)
            self.assertEqual(self.due(), [])
        for number, (label, raw) in enumerate(self.programs[exercise][cycle].items(), 1):
            self.day = next_day
            session = self.request("POST", "/api/workout-session/start")["session"]
            item = session["payload"]["items"][0]
            self.assertFalse(item.get("isTest", False)); self.assertEqual(item["dayIndex"], number)
            self.assertEqual(item["dayLabel"], label)
            self.assertEqual((item["sets"], item["restSeconds"]), (raw[:-2], raw[-2]))
            result = self.finish(session, self.steps(session))
            self.assertEqual(result["recorded"][0]["sets"][-1], raw[-3] + 2)
            final = number == len(self.programs[exercise][cycle])
            delay = 3 if final else raw[-1] + 1
            next_day = self.day + dt.timedelta(days=delay)
            state = self.states()[exercise]
            self.assertEqual(state["next_available_on"], next_day.isoformat())
            self.assertEqual(bool(state["pending_test"]), final)
            for rest in range(1, delay):
                self.day = next_day - dt.timedelta(days=delay - rest)
                self.assertEqual(self.due(), [])
        self.day = next_day
        waiting = self.due()[0]
        self.day += dt.timedelta(days=5)
        self.assertEqual(self.due()[0]["plannedDate"], waiting["plannedDate"])
        self.assertTrue(self.due()[0]["isTest"])
        session = self.request("POST", "/api/workout-session/start")["session"]
        self.finish(session, self.steps(session, {exercise: next_max}))
        state = self.states()[exercise]
        self.assertEqual((state["cycle"], state["day_index"], state["pending_test"]), (next_cycle, 1, 0))
        self.day += dt.timedelta(days=3)
        self.assertEqual(self.due()[0]["sets"], self.programs[exercise][next_cycle]["Dzien 1"][:-2])

    def test_complete_pushups_cycle_from_max_to_next_max(self):
        self.full_cycle("pushups", 15, 32, "11-20", "31-35")

    def test_complete_pullups_cycle_from_max_to_next_max(self):
        self.full_cycle("pullups", 9, 16, "9-11", "16-20")

    def test_complete_squats_cycle_preserves_every_series(self):
        self.full_cycle("squats", 60, 100, "41-60", "81-100")

    def test_complete_daily_abs_cycle_still_rests_before_next_max(self):
        self.full_cycle("abs", 30, 100, "21-30", "91-100")

    def test_high_max_selects_open_ended_cycle_and_lower_max_selects_lower_cycle(self):
        for exercise, value, cycle in (("pushups", 75, "60+"), ("pullups", 50, "40+"),
                                       ("pushups", 8, "6-10"), ("abs", 10, "1-10")):
            with self.subTest(exercise=exercise, value=value):
                self.assertEqual(main.cycle_for_test_value(exercise, value), cycle)
        self.assertFalse(main._cycle_matches("91-100", "1-10"))
        self.assertFalse(main._cycle_matches("60+", "56-60"))
        self.assertTrue(main._cycle_matches("91-100", "Zakres 91 - 100"))

    def test_every_program_day_loads_exact_sets_and_timer_from_definition(self):
        with main.conn() as db:
            for exercise, cycles in self.programs.items():
                for cycle, days in cycles.items():
                    for number, raw in enumerate(days.values(), 1):
                        with self.subTest(exercise=exercise, cycle=cycle, day=number):
                            main._update_state_row(db, exercise, cycle=cycle, cycle_key=cycle, day_index=number, pending_test=0)
                            state = db.execute("SELECT * FROM exercise_state WHERE exercise=?", (exercise,)).fetchone()
                            item = main.workout_item_for_state(db, state)
                            self.assertEqual((item["sets"], item["restSeconds"], item["dayIndex"]), (raw[:-2], raw[-2], number))

    def test_missing_days_freeze_plan_and_resumed_session_keeps_saved_series(self):
        with main.conn() as db:
            main._update_state_row(db, "pushups", cycle="11-20", day_index=4, next_available_on=self.day.isoformat())
        before = self.states()
        original = self.due()[0]
        self.day += dt.timedelta(days=60)
        self.assertEqual((self.due()[0]["dayIndex"], self.due()[0]["sets"]), (4, original["sets"]))
        self.assertEqual(self.states(), before)
        session = self.request("POST", "/api/workout-session/start")["session"]
        done = self.steps(session)
        partial = {"0": done["0"]}
        self.request("POST", "/api/workout-session/progress", {"session_id": session["id"], "current_step_index": 1,
            "progress": {"done": partial, "restUntil": "2026-12-10T12:00:00Z", "draft": {"index": 1, "maxSetValue": 20}}})
        self.day += dt.timedelta(days=2)
        resumed = self.request("POST", "/api/workout-session/start")["session"]
        self.assertEqual(resumed["id"], session["id"]); self.assertEqual(resumed["payload"], session["payload"])
        self.assertEqual(resumed["progress"]["done"], partial)
        self.assertEqual(resumed["progress"]["draft"]["maxSetValue"], 20)
        self.assertEqual(resumed["progress"]["restUntil"], "2026-12-10T12:00:00Z")
        self.request("POST", "/api/workout-session/complete", {"session_id": session["id"], "expected_revision": 1, "progress": {"done": done}})
        state = self.states()["pushups"]
        self.assertEqual((state["day_index"], state["next_available_on"]), (5, (self.day + dt.timedelta(days=2)).isoformat()))
        with main.conn() as db:
            row = db.execute("SELECT * FROM training_events").fetchone()
        self.assertEqual(row["event_date"], self.day.isoformat())

    def test_failure_in_first_series_cannot_be_overridden_by_success_flag(self):
        with main.conn() as db:
            main._update_state_row(db, "pullups", cycle="9-11", day_index=4, next_available_on=self.day.isoformat())
            main._update_state_row(db, "squats", cycle="41-60", day_index=4, next_available_on=self.day.isoformat())
            main._update_state_row(db, "abs", cycle="21-30", day_index=4, next_available_on=self.day.isoformat())
        session = self.request("POST", "/api/workout-session/start")["session"]
        done = self.steps(session)
        first_pullup = next(entry for entry in done.values() if entry["exercise"] == "pullups")
        first_pullup["value"] = 0
        result = self.finish(session, done)
        failed = next(entry for entry in result["recorded"] if entry["exercise"] == "pullups")
        self.assertFalse(failed["success"])
        states = self.states()
        self.assertEqual((states["pullups"]["cycle"], states["pullups"]["day_index"], states["pullups"]["failure_streak"]), ("9-11", 1, 1))
        self.assertEqual(states["pullups"]["next_available_on"], (self.day + dt.timedelta(days=3)).isoformat())
        self.assertEqual((states["abs"]["day_index"], states["squats"]["day_index"]), (5, 5))

    def test_invalid_repetition_types_and_extra_steps_are_rejected_without_writes(self):
        self.pending(["pushups"])
        session = self.request("POST", "/api/workout-session/start")["session"]
        before = self.states()
        for value in (True, 1.5, float("inf"), None):
            with self.subTest(value=value):
                done = {"0": {"exercise": "pushups", "kind": "test", "value": value, "success": True}}
                self.request("POST", "/api/workout-session/complete", {"session_id": session["id"], "progress": {"done": done}}, expected=400)
        done = self.steps(session, {"pushups": 22})
        done["1"] = {"exercise": "pushups", "kind": "test", "value": 99, "success": True}
        self.request("POST", "/api/workout-session/complete", {"session_id": session["id"], "progress": {"done": done}}, expected=400)
        self.assertEqual(self.states(), before)
        with main.conn() as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM training_events").fetchone()[0], 0)
            self.assertEqual(db.execute("SELECT COUNT(*) FROM app_backups").fetchone()[0], 0)

    def test_explicit_failure_repeats_daily_abs_cycle_without_resetting_other_exercises(self):
        with main.conn() as db:
            main._update_state_row(db, "abs", cycle="21-30", day_index=4, next_available_on=self.day.isoformat())
        before = self.states()
        session = self.request("POST", "/api/workout-session/start")["session"]
        done = self.steps(session)
        done["0"]["success"] = False
        result = self.finish(session, done)
        self.assertFalse(result["recorded"][0]["success"])
        after = self.states()
        self.assertEqual((after["abs"]["cycle"], after["abs"]["day_index"], after["abs"]["next_available_on"]),
                         ("21-30", 1, (self.day + dt.timedelta(days=1)).isoformat()))
        for exercise in ("pushups", "pullups", "squats"):
            self.assertEqual(after[exercise], before[exercise])

    def test_failed_safety_backup_leaves_saved_workout_and_plan_untouched(self):
        self.pending(["pushups"])
        session = self.request("POST", "/api/workout-session/start")["session"]
        done = self.steps(session, {"pushups": 22})
        self.request("POST", "/api/workout-session/progress", {"session_id": session["id"],
            "current_step_index": 1, "progress": {"done": done}})
        before = self.states()
        with patch.object(main, "create_backup", side_effect=OSError("Disk unavailable")):
            self.request("POST", "/api/workout-session/complete", {"session_id": session["id"],
                "expected_revision": 1, "progress": {"done": done}}, expected=500)
        self.assertEqual(self.states(), before)
        current = self.request("GET", "/api/workout-session/current")["session"]
        self.assertEqual((current["id"], current["progress"]["done"]), (session["id"], done))
        with main.conn() as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM training_events").fetchone()[0], 0)

    def test_combined_programs_finish_cycles_without_pairing_upper_body_workouts(self):
        tests = {"pushups": 15, "pullups": 9, "squats": 60, "abs": 30}
        self.pending(tests)
        session = self.request("POST", "/api/workout-session/start")["session"]
        self.finish(session, self.steps(session, tests))
        first_day = self.day
        seen = {exercise: [] for exercise in tests}
        max_counts = dict.fromkeys(tests, 1)
        for offset in range(1, 46):
            self.day = first_day + dt.timedelta(days=offset)
            if offset in (6, 7, 8):
                before = self.states(); self.due(); self.request("GET", "/api/plan")
                self.assertEqual(self.states(), before)
                continue
            if not self.due():
                continue
            session = self.request("POST", "/api/workout-session/start")["session"]
            exercises = {item["exercise"] for item in session["payload"]["items"] if not item.get("isTest")}
            self.assertFalse({"pushups", "pullups"}.issubset(exercises))
            for item in session["payload"]["items"]:
                exercise = item["exercise"]
                if item.get("isTest"):
                    max_counts[exercise] += 1
                else:
                    history = seen[exercise]
                    if history:
                        previous_date, previous_item = history[-1]
                        raw = self.programs[exercise][previous_item["cycle"]][previous_item["dayLabel"]]
                        self.assertGreaterEqual((self.day - previous_date).days, raw[-1] + 1)
                    history.append((self.day, item))
            self.finish(session, self.steps(session, tests))
            if all(count >= 2 for count in max_counts.values()):
                break
        self.assertTrue(all(count >= 2 for count in max_counts.values()), max_counts)
        for exercise in tests:
            length = len(self.programs[exercise][main.cycle_for_test_value(exercise, tests[exercise])])
            self.assertEqual([item["dayIndex"] for _, item in seen[exercise]][:length], list(range(1, length + 1)))


class TrainingDateTests(unittest.TestCase):
    def test_training_day_uses_warsaw_not_host_utc_date(self):
        instant = dt.datetime(2026, 10, 11, 22, 30, tzinfo=dt.timezone.utc)
        class Clock(dt.datetime):
            @classmethod
            def now(cls, tz=None):
                return instant.astimezone(tz) if tz else instant.replace(tzinfo=None)
        with patch.object(main.dt, "datetime", Clock):
            self.assertEqual(main.today(), dt.date(2026, 10, 12))
            self.assertEqual(main.iso_today(), "2026-10-12")
            self.assertEqual(main.today(), main.profile_day())


if __name__ == "__main__":
    unittest.main()
