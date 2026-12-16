from __future__ import annotations

import asyncio
import datetime as dt
import json
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

from fastapi import HTTPException

import training_app.main as app_main


class WorkoutSessionTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.data_dir = Path(self.temp_dir.name)
        self.data_patch = patch.object(app_main, "DATA_DIR", self.data_dir)
        self.db_patch = patch.object(app_main, "DB_PATH", self.data_dir / "app.db")
        self.data_patch.start()
        self.db_patch.start()
        app_main.ensure_schema()

    def tearDown(self) -> None:
        self.db_patch.stop()
        self.data_patch.stop()
        self.temp_dir.cleanup()

    def create_session(self, items: list[dict]) -> int:
        now = dt.datetime.now().isoformat(timespec="seconds")
        with app_main.conn() as db:
            db.execute(
                """
                UPDATE exercise_state
                SET cycle='21-25', day_index=1, next_available_on=?, pending_test=0
                WHERE exercise='pushups'
                """,
                (app_main.iso_today(),),
            )
            cursor = db.execute(
                """
                INSERT INTO workout_sessions
                (session_date, status, current_step_index, payload_json, progress_json, created_at, updated_at)
                VALUES (?, 'in_progress', 0, ?, ?, ?, ?)
                """,
                (
                    app_main.iso_today(),
                    json.dumps({"date": app_main.iso_today(), "items": items}),
                    json.dumps({"done": {}}),
                    now,
                    now,
                ),
            )
            db.commit()
            return int(cursor.lastrowid)

    @staticmethod
    def workout_progress() -> dict:
        return {
            "done": {
                "0": {"kind": "set", "exercise": "pushups", "value": 5, "success": True},
                "1": {"kind": "set", "exercise": "pushups", "value": 8, "success": True},
            },
            "currentStepIndex": 2,
        }

    def test_progress_replay_and_stale_revision(self) -> None:
        session = self.create_session([{"exercise": "pushups", "sets": [5, 6]}])
        progress = {"done": {"0": self.workout_progress()["done"]["0"]}}
        payload = {"session_id": session, "current_step_index": 1, "progress": progress,
                   "expected_revision": 0, "request_id": "first-save"}
        first = asyncio.run(app_main.save_progress(payload))
        replay = asyncio.run(app_main.save_progress(payload))
        self.assertEqual(first["revision"], 1)
        self.assertEqual(replay, first)
        with self.assertRaises(HTTPException) as error:
            asyncio.run(app_main.save_progress({**payload, "request_id": "other-tab"}))
        self.assertEqual(error.exception.status_code, 409)
        with app_main.conn() as db:
            row = db.execute("SELECT * FROM workout_sessions WHERE id=?", (session,)).fetchone()
            self.assertEqual(row["revision"], 1)
            self.assertEqual(json.loads(row["progress_json"])["done"], progress["done"])

    def test_progress_cannot_remove_or_edit_saved_sets(self) -> None:
        session = self.create_session([{"exercise": "pushups", "sets": [5, 6]}])
        saved = {"0": self.workout_progress()["done"]["0"]}
        asyncio.run(app_main.save_progress({"session_id": session, "current_step_index": 1, "progress": {"done": saved}}))
        for done in ({}, {"0": {**saved["0"], "value": 99}}):
            with self.assertRaises(HTTPException) as error:
                asyncio.run(app_main.save_progress({"session_id": session, "current_step_index": len(done), "progress": {"done": done}}))
            self.assertEqual(error.exception.status_code, 409)

    def test_progress_rejects_noncontiguous_or_wrong_steps(self) -> None:
        session = self.create_session([{"exercise": "pushups", "sets": [5, 6]}])
        for done in ({"1": self.workout_progress()["done"]["0"]},
                     {"0": {"kind": "set", "exercise": "abs", "value": 5}}):
            with self.assertRaises(HTTPException) as error:
                asyncio.run(app_main.save_progress({"session_id": session, "current_step_index": 1, "progress": {"done": done}}))
            self.assertEqual(error.exception.status_code, 400)

    def test_completion_cannot_overwrite_saved_results(self) -> None:
        session = self.create_session([{"exercise": "pushups", "sets": [5, 6]}])
        asyncio.run(app_main.save_progress({"session_id": session, "current_step_index": 1,
            "progress": {"done": {"0": self.workout_progress()["done"]["0"]}}}))
        progress = self.workout_progress()
        progress["done"]["0"]["value"] = 99
        with self.assertRaises(HTTPException) as error:
            asyncio.run(app_main.complete_session({"session_id": session, "progress": progress}))
        self.assertEqual(error.exception.status_code, 409)
        with app_main.conn() as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM training_events").fetchone()[0], 0)

    def test_break_does_not_reset_day_or_force_a_test(self) -> None:
        fixed_today = dt.date(2026, 9, 23)
        with patch.object(app_main, "today", return_value=fixed_today):
            with app_main.conn() as db:
                db.execute(
                    """
                    UPDATE exercise_state
                    SET cycle='6-8', day_index=4, next_available_on='2026-09-21', pending_test=0
                    WHERE exercise='pullups'
                    """
                )
                db.execute(
                    """
                    UPDATE exercise_state
                    SET cycle='61-80', day_index=4, next_available_on='2026-09-21', pending_test=0
                    WHERE exercise='squats'
                    """
                )
                db.execute(
                    "UPDATE exercise_state SET next_available_on='2026-09-24' WHERE exercise='abs'"
                )
                for exercise in ("pushups", "abs"):
                    db.execute(
                        """
                        INSERT INTO training_events
                        (event_date, type, exercise, success, measured_reps, sets_json, note)
                        VALUES ('2026-09-20', 'workout', ?, 1, NULL, '[1]', 'test fixture')
                        """,
                        (exercise,),
                    )
                db.commit()

                items = app_main.due_items(db)
                states = {
                    row["exercise"]: (row["day_index"], row["pending_test"])
                    for row in db.execute(
                        "SELECT exercise, day_index, pending_test FROM exercise_state WHERE exercise IN ('pullups', 'squats')"
                    ).fetchall()
                }

        self.assertEqual([item["exercise"] for item in items], ["pullups", "squats"])
        self.assertTrue(all(item["plannedDate"] == "2026-09-21" for item in items))
        self.assertTrue(all(item["overdueDays"] == 2 for item in items))
        self.assertEqual(states, {"pullups": (4, 0), "squats": (4, 0)})

    def test_oldest_overdue_workout_stays_first_and_keeps_its_day(self) -> None:
        with app_main.conn() as db:
            db.execute("UPDATE exercise_state SET next_available_on='2026-10-10', pending_test=0")
            db.execute(
                "UPDATE exercise_state SET day_index=2, next_available_on='2026-09-20' WHERE exercise='pushups'"
            )
            db.execute(
                "UPDATE exercise_state SET day_index=3, next_available_on='2026-09-22' WHERE exercise IN ('pullups', 'squats')"
            )
            db.execute(
                """
                INSERT INTO training_events(event_date, type, exercise, success, measured_reps, sets_json, note)
                VALUES ('2026-09-26', 'workout', 'pushups', 1, NULL, '[5]', 'test fixture')
                """
            )

        with patch.object(app_main, "today", return_value=dt.date(2026, 9, 27)):
            with app_main.conn() as db:
                first = app_main.due_items(db)
        with patch.object(app_main, "today", return_value=dt.date(2026, 9, 30)):
            with app_main.conn() as db:
                later = app_main.due_items(db)
                state = db.execute(
                    "SELECT day_index, next_available_on FROM exercise_state WHERE exercise='pushups'"
                ).fetchone()

        self.assertEqual([item["exercise"] for item in first], ["pushups"])
        self.assertEqual([item["exercise"] for item in later], ["pushups"])
        self.assertEqual(first[0]["dayIndex"], 2)
        self.assertEqual(later[0]["dayIndex"], 2)
        self.assertEqual(first[0]["plannedDate"], "2026-09-20")
        self.assertEqual(later[0]["plannedDate"], "2026-09-20")
        self.assertEqual((state["day_index"], state["next_available_on"]), (2, "2026-09-20"))

    def test_overdue_workout_advances_from_the_actual_completion_date(self) -> None:
        with app_main.conn() as db:
            db.execute("UPDATE exercise_state SET next_available_on='2026-10-10', pending_test=0")
            db.execute(
                "UPDATE exercise_state SET day_index=2, next_available_on='2026-09-20' WHERE exercise='pushups'"
            )

        with patch.object(app_main, "today", return_value=dt.date(2026, 9, 30)):
            session = asyncio.run(app_main.start_session(None))["session"]
            item = session["payload"]["items"][0]
            done = {
                str(index): {
                    "kind": "set",
                    "exercise": "pushups",
                    "value": reps,
                    "success": True,
                }
                for index, reps in enumerate(item["sets"])
            }
            asyncio.run(
                app_main.complete_session(
                    {"session_id": session["id"], "progress": {"done": done}},
                    None,
                )
            )
            with app_main.conn() as db:
                state = db.execute(
                    "SELECT day_index, next_available_on FROM exercise_state WHERE exercise='pushups'"
                ).fetchone()

        self.assertEqual(state["day_index"], 3)
        self.assertEqual(state["next_available_on"], "2026-10-02")

    def test_overdue_test_waits_and_starts_the_cycle_after_full_rest(self) -> None:
        with app_main.conn() as db:
            db.execute("UPDATE exercise_state SET next_available_on='2026-10-10', pending_test=0")
            db.execute(
                """
                UPDATE exercise_state
                SET day_index=1, next_available_on='2026-09-20', pending_test=1
                WHERE exercise='pushups'
                """
            )

        with patch.object(app_main, "today", return_value=dt.date(2026, 9, 27)):
            with app_main.conn() as db:
                first = app_main.due_items(db)
                plan_item = next(item for item in app_main.plan_status_items(db) if item["exercise"] == "pushups")
        with patch.object(app_main, "today", return_value=dt.date(2026, 9, 30)):
            session = asyncio.run(app_main.start_session(None))["session"]
            item = session["payload"]["items"][0]
            self.assertTrue(item["isTest"])
            asyncio.run(
                app_main.complete_session(
                    {
                        "session_id": session["id"],
                        "progress": {
                            "done": {
                                "0": {
                                    "kind": "test",
                                    "exercise": "pushups",
                                    "value": 22,
                                    "success": True,
                                }
                            }
                        },
                    },
                    None,
                )
            )
            with app_main.conn() as db:
                state = db.execute(
                    "SELECT day_index, next_available_on, pending_test FROM exercise_state WHERE exercise='pushups'"
                ).fetchone()

        self.assertEqual([item["exercise"] for item in first], ["pushups"])
        self.assertTrue(first[0]["isTest"])
        self.assertEqual(first[0]["plannedDate"], "2026-09-20")
        self.assertEqual(plan_item["statusLabel"], "Test zalegly")
        self.assertEqual((state["day_index"], state["pending_test"]), (1, 0))
        self.assertEqual(state["next_available_on"], "2026-10-03")

    def test_saved_draft_is_available_when_session_is_resumed(self) -> None:
        session_id = self.create_session(
            [{"exercise": "pushups", "sets": [5, 6], "restSeconds": 60, "isTest": False}]
        )
        progress = {
            "done": {
                "0": {"kind": "set", "exercise": "pushups", "value": 5, "success": True}
            },
            "currentStepIndex": 1,
            "draft": {"index": 1, "maxSetValue": 9},
        }

        asyncio.run(
            app_main.save_progress(
                {"session_id": session_id, "current_step_index": 1, "progress": progress},
                None,
            )
        )

        with app_main.conn() as db:
            resumed = app_main.active_session(db)
        self.assertIsNotNone(resumed)
        self.assertEqual(resumed["current_step_index"], 1)
        self.assertEqual(resumed["progress"]["draft"]["maxSetValue"], 9)
        self.assertEqual(len(resumed["progress"]["done"]), 1)

    def test_saved_rest_deadline_is_available_when_session_is_resumed(self) -> None:
        session_id = self.create_session(
            [{"exercise": "pushups", "sets": [5, 6], "restSeconds": 60, "isTest": False}]
        )
        rest_until = (dt.datetime.now() + dt.timedelta(seconds=45)).isoformat()
        progress = {
            "done": {
                "0": {"kind": "set", "exercise": "pushups", "value": 5, "success": True}
            },
            "currentStepIndex": 1,
            "restUntil": rest_until,
        }

        asyncio.run(
            app_main.save_progress(
                {"session_id": session_id, "current_step_index": 1, "progress": progress},
                None,
            )
        )

        with app_main.conn() as db:
            resumed = app_main.active_session(db)
        self.assertEqual(resumed["progress"]["restUntil"], rest_until)

    def test_completion_is_backed_up_and_returns_the_next_plan(self) -> None:
        session_id = self.create_session(
            [{"exercise": "pushups", "sets": [5, 6], "restSeconds": 60, "isTest": False}]
        )

        result = asyncio.run(
            app_main.complete_session(
                {"session_id": session_id, "progress": self.workout_progress()},
                None,
            )
        )

        self.assertTrue(result["summary"]["backupVerified"])
        self.assertTrue(result["summary"]["postCompletionBackupVerified"])
        item = result["summary"]["items"][0]
        self.assertEqual(item["totalReps"], 13)
        self.assertEqual(item["nextPlan"]["dayIndex"], 2)
        self.assertEqual(
            item["nextPlan"]["nextAvailableOn"],
            (app_main.today() + dt.timedelta(days=2)).isoformat(),
        )
        with app_main.conn() as db:
            reasons = [row[0] for row in db.execute("SELECT reason FROM app_backups ORDER BY id")]
        self.assertEqual(reasons, ["before-workout-complete", "after-workout-complete"])

    def test_completing_same_session_twice_does_not_duplicate_results(self) -> None:
        session_id = self.create_session(
            [{"exercise": "pushups", "sets": [5, 6], "restSeconds": 60, "isTest": False}]
        )
        payload = {"session_id": session_id, "progress": self.workout_progress()}

        first = asyncio.run(app_main.complete_session(payload, None))
        second = asyncio.run(app_main.complete_session(payload, None))

        self.assertFalse(first["alreadyCompleted"])
        self.assertTrue(second["alreadyCompleted"])
        with app_main.conn() as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM training_events").fetchone()[0], 1)
            self.assertEqual(
                db.execute("SELECT day_index FROM exercise_state WHERE exercise='pushups'").fetchone()[0],
                2,
            )
            self.assertEqual(
                db.execute("SELECT next_available_on FROM exercise_state WHERE exercise='pushups'").fetchone()[0],
                (app_main.today() + dt.timedelta(days=2)).isoformat(),
            )
            self.assertEqual(
                db.execute("SELECT status FROM workout_sessions WHERE id=?", (session_id,)).fetchone()[0],
                "completed",
            )

    def test_delayed_phone_series_cannot_change_a_session_completed_in_browser(self) -> None:
        session_id = self.create_session(
            [{"exercise": "pushups", "sets": [5, 6], "restSeconds": 60, "isTest": False}]
        )
        browser_progress = self.workout_progress()
        phone_set = {**browser_progress["done"]["0"], "value": 9}
        delayed_phone_save = {
            "session_id": session_id,
            "expected_revision": 0,
            "current_step_index": 1,
            "request_id": "phone-offline-series",
            "progress": {"done": {"0": phone_set}},
        }

        asyncio.run(app_main.complete_session({"session_id": session_id, "progress": browser_progress}, None))

        with self.assertRaises(HTTPException) as error:
            asyncio.run(app_main.save_progress(delayed_phone_save))
        self.assertEqual(error.exception.status_code, 409)
        with app_main.conn() as db:
            history = db.execute("SELECT sets_json FROM training_events").fetchall()
            self.assertEqual([json.loads(row["sets_json"]) for row in history], [[5, 8]])
            state = db.execute("SELECT day_index FROM exercise_state WHERE exercise='pushups'").fetchone()
            self.assertEqual(state["day_index"], 2)

    def test_incomplete_session_cannot_be_completed(self) -> None:
        session_id = self.create_session(
            [{"exercise": "pushups", "sets": [5, 6], "restSeconds": 60, "isTest": False}]
        )
        payload = {
            "session_id": session_id,
            "progress": {
                "done": {
                    "0": {"kind": "set", "exercise": "pushups", "value": 5, "success": True}
                }
            },
        }

        with self.assertRaises(HTTPException) as error:
            asyncio.run(app_main.complete_session(payload, None))

        self.assertEqual(error.exception.status_code, 409)
        with app_main.conn() as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM training_events").fetchone()[0], 0)
            self.assertEqual(
                db.execute("SELECT status FROM workout_sessions WHERE id=?", (session_id,)).fetchone()[0],
                "in_progress",
            )

    def test_test_session_requires_positive_max_result(self) -> None:
        session_id = self.create_session(
            [{"exercise": "pushups", "sets": [], "restSeconds": 0, "isTest": True}]
        )
        payload = {
            "session_id": session_id,
            "progress": {
                "done": {
                    "0": {"kind": "test", "exercise": "pushups", "value": 0, "success": True}
                }
            },
        }

        with self.assertRaises(HTTPException) as error:
            asyncio.run(app_main.complete_session(payload, None))

        self.assertEqual(error.exception.status_code, 400)


    def test_failed_workout_restarts_only_current_cycle_after_two_full_rest_days(self) -> None:
        session_id = self.create_session(
            [{"exercise": "pushups", "sets": [5, 6], "restSeconds": 60, "isTest": False}]
        )
        with app_main.conn() as db:
            db.execute("UPDATE exercise_state SET day_index=4 WHERE exercise='pushups'")
            db.commit()
        progress = self.workout_progress()
        progress["done"]["1"] = {"kind": "set", "exercise": "pushups", "value": 3, "success": False}

        result = asyncio.run(app_main.complete_session({"session_id": session_id, "progress": progress}, None))

        self.assertFalse(result["recorded"][0]["success"])
        with app_main.conn() as db:
            event = db.execute("SELECT success, sets_json FROM training_events").fetchone()
            state = db.execute(
                "SELECT day_index, next_available_on, pending_test, failure_streak FROM exercise_state WHERE exercise='pushups'"
            ).fetchone()
        self.assertEqual((event["success"], json.loads(event["sets_json"])), (0, [5, 3]))
        self.assertEqual(state["day_index"], 1)
        self.assertEqual(state["next_available_on"], (app_main.today() + dt.timedelta(days=3)).isoformat())
        self.assertEqual((state["pending_test"], state["failure_streak"]), (0, 1))

    def test_failed_abs_cycle_can_restart_next_day(self) -> None:
        session_id = self.create_session(
            [{"exercise": "abs", "sets": [5, 6], "restSeconds": 60, "isTest": False}]
        )
        with app_main.conn() as db:
            db.execute("UPDATE exercise_state SET day_index=4 WHERE exercise='abs'")
            db.commit()
        progress = {
            "done": {
                "0": {"kind": "set", "exercise": "abs", "value": 5, "success": True},
                "1": {"kind": "set", "exercise": "abs", "value": 2, "success": False},
            }
        }

        asyncio.run(app_main.complete_session({"session_id": session_id, "progress": progress}, None))

        with app_main.conn() as db:
            state = db.execute(
                "SELECT day_index, next_available_on, pending_test FROM exercise_state WHERE exercise='abs'"
            ).fetchone()
        self.assertEqual(state["day_index"], 1)
        self.assertEqual(state["next_available_on"], (app_main.today() + dt.timedelta(days=1)).isoformat())
        self.assertEqual(state["pending_test"], 0)

    def test_completed_cycle_schedules_test_after_two_full_rest_days(self) -> None:
        with app_main.conn() as db:
            row = db.execute("SELECT cycle FROM exercise_state WHERE exercise='pushups'").fetchone()
            max_day = app_main._cycle_max_day("pushups", row["cycle"])
            self.assertGreater(max_day, 0)
            db.execute("UPDATE exercise_state SET day_index=? WHERE exercise='pushups'", (max_day,))
            app_main.advance_state(db, "pushups")
            db.commit()
            state = db.execute(
                "SELECT day_index, next_available_on, pending_test FROM exercise_state WHERE exercise='pushups'"
            ).fetchone()
        self.assertEqual(state["day_index"], 1)
        self.assertEqual(state["next_available_on"], (app_main.today() + dt.timedelta(days=3)).isoformat())
        self.assertEqual(state["pending_test"], 1)

    def abs_test_day(self, abs_date="2026-11-04", pushups_date="2026-11-04") -> None:
        with app_main.conn() as db:
            db.execute("UPDATE exercise_state SET next_available_on='2099-01-01',pending_test=0")
            db.execute("UPDATE exercise_state SET cycle='21-25',day_index=4,next_available_on=? WHERE exercise='pushups'", (pushups_date,))
            db.execute("UPDATE exercise_state SET cycle='41-50',day_index=1,next_available_on=?,pending_test=1 WHERE exercise='abs'", (abs_date,))

    def finish_items(self, session: dict, test_value=60) -> None:
        done = {}
        for item in session["payload"]["items"]:
            if item.get("isTest"):
                done[str(len(done))] = {"kind": "test", "exercise": item["exercise"], "value": test_value, "success": True}
            else:
                for reps in item["sets"]:
                    done[str(len(done))] = {"kind": "set", "exercise": item["exercise"], "value": reps, "success": True}
        asyncio.run(app_main.complete_session({"session_id": session["id"], "progress": {"done": done}}))

    def test_abs_max_accompanies_available_pushups_regardless_of_which_is_older(self) -> None:
        with patch.object(app_main, "today", return_value=dt.date(2026, 11, 4)):
            for abs_date, pushups_date in (("2026-11-04", "2026-11-04"), ("2026-11-02", "2026-11-04"), ("2026-11-04", "2026-11-02")):
                with self.subTest(abs_date=abs_date, pushups_date=pushups_date):
                    self.abs_test_day(abs_date, pushups_date)
                    with app_main.conn() as db:
                        before = [tuple(row) for row in db.execute("SELECT * FROM exercise_state ORDER BY exercise")]
                        items = app_main.due_items(db)
                        self.assertEqual([item["exercise"] for item in items], ["pushups", "abs"])
                        self.assertTrue(items[1]["isTest"])
                        self.assertEqual(items[0]["plannedDate"], pushups_date)
                        self.assertEqual(items[1]["plannedDate"], abs_date)
                        self.assertEqual(items[0]["dayIndex"], 4)
                        self.assertEqual([tuple(row) for row in db.execute("SELECT * FROM exercise_state ORDER BY exercise")], before)
                    session = asyncio.run(app_main.start_session())["session"]
                    self.assertEqual([item["exercise"] for item in session["payload"]["items"]], ["pushups", "abs"])
                    with app_main.conn() as db:
                        db.execute("UPDATE workout_sessions SET status='abandoned'")

    def test_abs_max_accompanies_pullups_and_squats_without_adding_pushups(self) -> None:
        with patch.object(app_main, "today", return_value=dt.date(2026, 11, 4)):
            self.abs_test_day(pushups_date="2026-11-05")
            with app_main.conn() as db:
                db.execute("UPDATE exercise_state SET next_available_on='2026-11-04' WHERE exercise IN ('pullups','squats')")
                items = app_main.due_items(db)
            self.assertEqual([item["exercise"] for item in items], ["pullups", "squats", "abs"])
            self.assertTrue(items[-1]["isTest"])

    def test_mixed_abs_max_and_pushups_records_both_then_finishes_day(self) -> None:
        with patch.object(app_main, "today", return_value=dt.date(2026, 11, 4)):
            self.abs_test_day()
            session = asyncio.run(app_main.start_session())["session"]
            self.finish_items(session)
            # A lost completion reply cannot write another MAX or workout.
            asyncio.run(app_main.complete_session({"session_id": session["id"], "progress": {"done": {}}}))
            result = asyncio.run(app_main.dashboard())
            self.assertTrue(result["completedToday"])
            self.assertEqual(result["today"], [])
            self.assertIsNone(asyncio.run(app_main.start_session())["session"])
            with app_main.conn() as db:
                events = db.execute("SELECT exercise,type,measured_reps FROM training_events ORDER BY id").fetchall()
                states = {r["exercise"]: dict(r) for r in db.execute("SELECT * FROM exercise_state")}
            self.assertEqual([tuple(row) for row in events], [("pushups", "workout", None), ("abs", "test", 60)])
            self.assertEqual(states["pushups"]["day_index"], 5)
            self.assertEqual(states["pushups"]["next_available_on"], "2026-11-06")
            self.assertEqual(states["abs"]["next_available_on"], "2026-11-07")
            self.assertEqual((states["abs"]["cycle"], states["abs"]["day_index"]), ("51-60", 1))

    def test_existing_abs_only_session_is_frozen_but_completion_leaves_pushups_available(self) -> None:
        with patch.object(app_main, "today", return_value=dt.date(2026, 11, 4)):
            self.abs_test_day()
            with app_main.conn() as db:
                abs_item = app_main.workout_item_for_state(db, db.execute("SELECT * FROM exercise_state WHERE exercise='abs'").fetchone())
            session_id = self.create_session([abs_item])
            # Simulate the exact old payload without adding steps mid-session.
            with app_main.conn() as db:
                db.execute("UPDATE exercise_state SET day_index=4 WHERE exercise='pushups'")
            frozen = asyncio.run(app_main.start_session())["session"]
            self.assertEqual(frozen["id"], session_id)
            self.assertEqual([item["exercise"] for item in frozen["payload"]["items"]], ["abs"])
            self.finish_items(frozen)
            for _ in range(2):
                dashboard = asyncio.run(app_main.dashboard())
                self.assertFalse(dashboard["completedToday"])
                self.assertEqual([item["exercise"] for item in dashboard["today"]], ["pushups"])
                self.assertEqual(dashboard["today"][0]["dayIndex"], 4)
            continuation = asyncio.run(app_main.start_session())["session"]
            self.assertNotEqual(continuation["id"], session_id)
            self.finish_items(continuation)
            self.assertTrue(asyncio.run(app_main.dashboard())["completedToday"])
            with app_main.conn() as db:
                self.assertEqual(db.execute("SELECT COUNT(*) FROM training_events WHERE exercise='abs' AND type='test'").fetchone()[0], 1)

    def test_abs_only_workout_does_not_hide_main_workout_or_repeat_abs(self) -> None:
        with patch.object(app_main, "today", return_value=dt.date(2026, 11, 4)):
            self.abs_test_day()
            with app_main.conn() as db:
                db.execute("INSERT INTO training_events(event_date,type,exercise,sets_json) VALUES('2026-11-04','workout','abs','[10]')")
            dashboard = asyncio.run(app_main.dashboard())
            self.assertFalse(dashboard["completedToday"])
            self.assertEqual([item["exercise"] for item in dashboard["today"]], ["pushups"])

    def test_abs_max_alone_finishes_day_when_main_workouts_are_resting(self) -> None:
        with patch.object(app_main, "today", return_value=dt.date(2026, 11, 4)):
            self.abs_test_day(pushups_date="2099-01-01")
            session = asyncio.run(app_main.start_session())["session"]
            self.assertEqual([item["exercise"] for item in session["payload"]["items"]], ["abs"])
            self.finish_items(session)
            dashboard = asyncio.run(app_main.dashboard())
            self.assertTrue(dashboard["completedToday"])
            self.assertEqual(dashboard["today"], [])

    def test_completed_workout_does_not_offer_second_session_same_day(self) -> None:
        with app_main.conn() as db:
            db.execute(
                """
                INSERT INTO training_events(event_date, type, exercise, success, measured_reps, sets_json, note)
                VALUES (?, 'workout', 'pushups', 1, NULL, '[5]', 'test fixture')
                """,
                (app_main.iso_today(),),
            )
            db.execute("UPDATE exercise_state SET next_available_on=?", (app_main.iso_today(),))
            db.commit()
            items = app_main.due_items(db)
        self.assertEqual(items, [])
    def test_dashboard_distinguishes_completed_training_from_rest_day(self) -> None:
        day = dt.date(2026, 10, 27)
        with patch.object(app_main, "today", return_value=day):
            with app_main.conn() as db:
                db.execute("UPDATE exercise_state SET next_available_on='2099-01-01'")
            for event_type in ("skip", "workout", "test"):
                with self.subTest(event_type=event_type):
                    with app_main.conn() as db:
                        db.execute("DELETE FROM training_events")
                        db.execute("INSERT INTO training_events(event_date,type,exercise,sets_json) VALUES(?,?,?,?)",
                                   (day.isoformat(), event_type, "pushups", "[5]"))
                    first = asyncio.run(app_main.dashboard())
                    reloaded = asyncio.run(app_main.dashboard())
                    self.assertEqual(first["today"], [])
                    self.assertEqual(first["completedToday"], event_type in {"workout", "test"})
                    self.assertEqual(reloaded["completedToday"], first["completedToday"])
            with patch.object(app_main, "today", return_value=day + dt.timedelta(days=1)):
                self.assertFalse(asyncio.run(app_main.dashboard())["completedToday"])

    def test_unfinished_and_abandoned_sessions_do_not_count_as_completed_today(self) -> None:
        session = self.create_session([{"exercise": "pushups", "sets": [5, 6]}])
        self.assertFalse(asyncio.run(app_main.dashboard())["completedToday"])
        asyncio.run(app_main.save_progress({"session_id": session, "current_step_index": 1,
            "progress": {"done": {"0": self.workout_progress()["done"]["0"]}}}))
        self.assertFalse(asyncio.run(app_main.dashboard())["completedToday"])
        with app_main.conn() as db:
            db.execute("UPDATE workout_sessions SET status='abandoned' WHERE id=?", (session,))
        self.assertFalse(asyncio.run(app_main.dashboard())["completedToday"])

    def test_completing_session_updates_dashboard_from_saved_events(self) -> None:
        session = self.create_session([{"exercise": "pushups", "sets": [5, 6]}])
        self.assertFalse(asyncio.run(app_main.dashboard())["completedToday"])
        asyncio.run(app_main.complete_session({"session_id": session, "progress": self.workout_progress()}))
        result = asyncio.run(app_main.dashboard())
        self.assertTrue(result["completedToday"])
        self.assertEqual(result["today"], [])

    def test_plan_status_shows_frozen_overdue_day(self) -> None:
        fixed_today = dt.date(2026, 9, 24)
        with patch.object(app_main, "today", return_value=fixed_today):
            with app_main.conn() as db:
                db.execute(
                    """
                    UPDATE exercise_state
                    SET cycle='21-25', day_index=4, next_available_on='2026-09-21', pending_test=0
                    WHERE exercise='pushups'
                    """
                )
                db.commit()
                items = app_main.plan_status_items(db)

        pushups = next(item for item in items if item["exercise"] == "pushups")
        self.assertEqual(pushups["status"], "overdue")
        self.assertEqual(pushups["dayIndex"], 4)
        self.assertEqual(pushups["overdueDays"], 3)
        self.assertEqual(pushups["nextAvailableOn"], "2026-09-21")

    def test_plan_status_shows_test_waiting_for_rest(self) -> None:
        fixed_today = dt.date(2026, 9, 24)
        with patch.object(app_main, "today", return_value=fixed_today):
            with app_main.conn() as db:
                db.execute(
                    """
                    UPDATE exercise_state
                    SET next_available_on='2026-09-26', pending_test=1
                    WHERE exercise='pullups'
                    """
                )
                db.commit()
                items = app_main.plan_status_items(db)

        pullups = next(item for item in items if item["exercise"] == "pullups")
        self.assertEqual(pullups["status"], "rest")
        self.assertTrue(pullups["pendingTest"])
        self.assertEqual(pullups["daysUntil"], 2)

    def test_backup_is_a_verified_sqlite_database(self) -> None:
        backup = app_main.create_backup("unit-test")
        path = Path(backup["path"])
        self.assertTrue(backup["verified"])
        self.assertTrue(path.exists())
        import sqlite3
        with closing(sqlite3.connect(path)) as db:
            self.assertEqual(db.execute("PRAGMA integrity_check").fetchone()[0], "ok")
    def test_schema_migrates_legacy_backup_table(self) -> None:
        with app_main.conn() as db:
            db.execute("DROP TABLE app_backups")
            db.execute(
                """
                CREATE TABLE app_backups (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    backup_path TEXT NOT NULL,
                    reason TEXT NOT NULL,
                    size_bytes INTEGER NOT NULL,
                    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
                )
                """
            )
            db.commit()

        app_main.ensure_schema()
        backup = app_main.create_backup("legacy-test")

        with app_main.conn() as db:
            self.assertIn("path", app_main.columns(db, "app_backups"))
            row = db.execute("SELECT backup_path, path, size_bytes FROM app_backups").fetchone()
        self.assertEqual(row["backup_path"], backup["path"])
        self.assertEqual(row["path"], backup["path"])
        self.assertGreater(row["size_bytes"], 0)
if __name__ == "__main__":
    unittest.main()
