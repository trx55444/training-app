from __future__ import annotations

import json
from copy import deepcopy
from dataclasses import dataclass, field
from datetime import date, timedelta
from pathlib import Path
from typing import Dict, Iterable, List, Optional, Tuple


PROGRAM_FILES = {
    "pushups": "pompki.json",
    "pullups": "podciaganie.json",
    "squats": "przysiady.json",
    "abs": "brzuszki.json",
}

EXERCISE_LABELS = {
    "pushups": "Pompki",
    "pullups": "Podciaganie",
    "squats": "Przysiady",
    "abs": "Brzuszki",
}

UPPER_BODY = {"pushups", "pullups"}
DEFAULT_HORIZON_DAYS = 28


@dataclass(frozen=True)
class WorkoutDay:
    day_name: str
    sets: List[int]
    rest_seconds: int
    post_rest_days: int


@dataclass(frozen=True)
class Cycle:
    key: str
    min_reps: int
    max_reps: Optional[int]
    days: List[WorkoutDay]


@dataclass
class ExerciseState:
    cycle_key: str
    day_index: int = 0
    next_available_on: date = field(default_factory=date.today)
    pending_test: bool = False
    awaiting_test_result: bool = False
    failure_streak: int = 0


@dataclass(frozen=True)
class PlannedSession:
    when: date
    exercise: str
    session_type: str
    cycle_key: str
    day_name: str
    sets: List[int]
    rest_seconds: int

    @property
    def label(self) -> str:
        return EXERCISE_LABELS.get(self.exercise, self.exercise)

    @property
    def sets_text(self) -> str:
        return ", ".join(str(value) for value in self.sets)


class TrainingPlanner:
    def __init__(self, program_dir: Path):
        self.program_dir = program_dir
        self.programs = self._load_programs()
        self.state: Dict[str, ExerciseState] = {}

    def load_state_rows(self, rows: Iterable[dict]) -> None:
        loaded: Dict[str, ExerciseState] = {}
        for row in rows:
            exercise = str(row["exercise"])
            if exercise not in self.programs:
                continue
            loaded[exercise] = ExerciseState(
                cycle_key=str(row["cycle_key"]),
                day_index=int(row["day_index"]),
                next_available_on=date.fromisoformat(str(row["next_available_on"])),
                pending_test=bool(row["pending_test"]),
                awaiting_test_result=bool(row["awaiting_test_result"]),
                failure_streak=int(row["failure_streak"]),
            )
        self.state = loaded

    def export_state_rows(self) -> List[dict]:
        return [
            {
                "exercise": exercise,
                "cycle_key": state.cycle_key,
                "day_index": state.day_index,
                "next_available_on": state.next_available_on.isoformat(),
                "pending_test": int(state.pending_test),
                "awaiting_test_result": int(state.awaiting_test_result),
                "failure_streak": state.failure_streak,
            }
            for exercise, state in self.state.items()
        ]

    def initialize_from_tests(self, tests: Dict[str, int], start_on: date) -> None:
        self.state.clear()
        for exercise, reps in tests.items():
            cycle = self.choose_cycle(exercise, reps)
            self.state[exercise] = ExerciseState(
                cycle_key=cycle.key,
                day_index=0,
                next_available_on=start_on,
            )

    def choose_cycle(self, exercise: str, reps: int) -> Cycle:
        cycles = self.programs[exercise]
        for cycle in cycles:
            if cycle.max_reps is None and reps >= cycle.min_reps:
                return cycle
            if cycle.max_reps is not None and cycle.min_reps <= reps <= cycle.max_reps:
                return cycle
        return cycles[0]

    def sessions_for_day(self, day: date) -> List[PlannedSession]:
        return self._pick_sessions_for_day(self._available_sessions_for_day(day))

    def plan_days(self, start_on: date, horizon_days: int = DEFAULT_HORIZON_DAYS) -> List[PlannedSession]:
        if not self.state:
            return []

        schedule: List[PlannedSession] = []
        original_state = deepcopy(self.state)

        try:
            for offset in range(horizon_days):
                day = start_on + timedelta(days=offset)
                picked = self.sessions_for_day(day)
                for session in picked:
                    self._apply_planned_session(session)
                schedule.extend(picked)
        finally:
            self.state = original_state

        return schedule

    def record_result(
        self,
        exercise: str,
        session_type: str,
        on_day: date,
        success: bool,
        measured_reps: Optional[int] = None,
    ) -> None:
        state = self.state[exercise]

        if session_type == "test":
            if measured_reps is None:
                raise ValueError("Podaj wynik testu.")
            next_cycle = self.choose_cycle(exercise, measured_reps)
            state.cycle_key = next_cycle.key
            state.day_index = 0
            state.pending_test = False
            state.awaiting_test_result = False
            state.failure_streak = 0
            state.next_available_on = on_day + timedelta(days=2)
            return

        if state.pending_test:
            raise ValueError(f"{EXERCISE_LABELS[exercise]} czeka na test.")

        if success:
            state.failure_streak = 0
            cycle = self._cycle_for_key(exercise, state.cycle_key)
            day_cfg = cycle.days[state.day_index]
            state.next_available_on = on_day + timedelta(days=day_cfg.post_rest_days)
            state.day_index += 1

            if state.day_index >= len(cycle.days):
                state.day_index = 0
                state.pending_test = True
                state.awaiting_test_result = False
                state.next_available_on = on_day + timedelta(days=2)
            return

        state.failure_streak += 1
        state.day_index = 0
        cooldown = 2 if state.failure_streak == 1 else 3
        state.next_available_on = on_day + timedelta(days=cooldown)

    def _load_programs(self) -> Dict[str, List[Cycle]]:
        programs: Dict[str, List[Cycle]] = {}

        for exercise, file_name in PROGRAM_FILES.items():
            raw = json.loads((self.program_dir / file_name).read_text(encoding="utf-8"))
            cycles: List[Cycle] = []

            for key, by_day in raw.items():
                min_reps, max_reps = self._parse_range_key(key)
                days = []
                for day_name, values in by_day.items():
                    sets = [int(value) for value in values[:-2]]
                    days.append(
                        WorkoutDay(
                            day_name=day_name,
                            sets=sets,
                            rest_seconds=int(values[-2]),
                            post_rest_days=int(values[-1]),
                        )
                    )

                days.sort(key=lambda item: int(item.day_name.split()[-1]))
                cycles.append(Cycle(key=key, min_reps=min_reps, max_reps=max_reps, days=days))

            cycles.sort(key=lambda cycle: cycle.min_reps)
            programs[exercise] = cycles

        return programs

    @staticmethod
    def _parse_range_key(key: str) -> Tuple[int, Optional[int]]:
        if key.endswith("+"):
            return int(key[:-1]), None
        left, right = key.split("-")
        return int(left), int(right)

    def _available_sessions_for_day(self, day: date) -> List[PlannedSession]:
        sessions: List[PlannedSession] = []

        for exercise, state in self.state.items():
            if day < state.next_available_on:
                continue

            if state.pending_test:
                if not state.awaiting_test_result:
                    sessions.append(
                        PlannedSession(
                            when=day,
                            exercise=exercise,
                            session_type="test",
                            cycle_key=state.cycle_key,
                            day_name="TEST",
                            sets=[],
                            rest_seconds=0,
                        )
                    )
                continue

            cycle = self._cycle_for_key(exercise, state.cycle_key)
            workout_day = cycle.days[state.day_index]
            sessions.append(
                PlannedSession(
                    when=day,
                    exercise=exercise,
                    session_type="workout",
                    cycle_key=state.cycle_key,
                    day_name=workout_day.day_name,
                    sets=workout_day.sets,
                    rest_seconds=workout_day.rest_seconds,
                )
            )

        return sessions

    def _pick_sessions_for_day(self, candidates: List[PlannedSession]) -> List[PlannedSession]:
        if not candidates:
            return []

        picked: List[PlannedSession] = []
        upper = [item for item in candidates if item.exercise in UPPER_BODY]
        other = [item for item in candidates if item.exercise not in UPPER_BODY]

        if upper:
            upper.sort(
                key=lambda item: (
                    0 if item.session_type == "test" else 1,
                    self.state[item.exercise].next_available_on,
                    self.state[item.exercise].day_index,
                    item.exercise,
                )
            )
            picked.append(upper[0])

        picked.extend(sorted(other, key=lambda item: item.exercise))
        return picked

    def _apply_planned_session(self, session: PlannedSession) -> None:
        state = self.state[session.exercise]

        if session.session_type == "test":
            state.awaiting_test_result = True
            return

        cycle = self._cycle_for_key(session.exercise, state.cycle_key)
        day_cfg = cycle.days[state.day_index]
        state.next_available_on = session.when + timedelta(days=day_cfg.post_rest_days)
        state.day_index += 1

        if state.day_index >= len(cycle.days):
            state.day_index = 0
            state.pending_test = True
            state.awaiting_test_result = False
            state.next_available_on = session.when + timedelta(days=2)

    def _cycle_for_key(self, exercise: str, cycle_key: str) -> Cycle:
        for cycle in self.programs[exercise]:
            if cycle.key == cycle_key:
                return cycle
        raise KeyError(f"Nieznany cykl: {exercise}/{cycle_key}")
