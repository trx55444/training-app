from __future__ import annotations

from datetime import date
from pathlib import Path

from training_app.planner import TrainingPlanner


PROGRAM_DIR = Path(__file__).resolve().parents[1] / "trening"


def test_initial_plan_does_not_pair_pushups_and_pullups_on_same_day() -> None:
    planner = TrainingPlanner(PROGRAM_DIR)
    planner.initialize_from_tests(
        {
            "pushups": 15,
            "pullups": 9,
            "squats": 60,
            "abs": 30,
        },
        start_on=date(2026, 8, 25),
    )

    plan = planner.plan_days(date(2026, 8, 25), 10)
    by_day: dict[date, set[str]] = {}
    for session in plan:
        by_day.setdefault(session.when, set()).add(session.exercise)

    for exercises in by_day.values():
        assert not {"pushups", "pullups"}.issubset(exercises)


def test_failed_workout_restarts_cycle_after_cooldown() -> None:
    planner = TrainingPlanner(PROGRAM_DIR)
    planner.initialize_from_tests({"pushups": 15}, start_on=date(2026, 8, 25))

    planner.record_result("pushups", "workout", date(2026, 8, 25), success=False)
    state = planner.state["pushups"]

    assert state.day_index == 0
    assert state.failure_streak == 1
    assert state.next_available_on == date(2026, 8, 27)


def test_test_result_selects_matching_cycle() -> None:
    planner = TrainingPlanner(PROGRAM_DIR)
    planner.initialize_from_tests({"pushups": 15}, start_on=date(2026, 8, 25))

    planner.record_result("pushups", "test", date(2026, 9, 1), success=True, measured_reps=32)

    assert planner.state["pushups"].cycle_key == "31-35"
    assert planner.state["pushups"].next_available_on == date(2026, 9, 3)
