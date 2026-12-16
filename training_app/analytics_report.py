"""Read-only activity reports; calendar gaps never advance the training plan."""
from __future__ import annotations

import calendar
import datetime as dt
import json
import math

from fastapi import HTTPException


def strict_date(value):
    try:
        parsed = dt.date.fromisoformat(value)
        return parsed if value == parsed.isoformat() else None
    except (ValueError, TypeError):
        return None


def period(today, mode="year", year=None, month=None, start=None, end=None):
    if mode == "range" and year is not None:
        raise HTTPException(400, "Nie lacz roznych filtrow okresu.")
    year = today.year if year is None else year
    if mode not in {"year", "month", "range"}:
        raise HTTPException(400, "Wybierz miesiac, rok albo zakres dat.")
    if mode != "range":
        if type(year) is not int or not 1900 <= year <= today.year:
            raise HTTPException(400, "Wybierz rok od 1900 do biezacego roku.")
        if start is not None or end is not None or (mode == "year" and month is not None):
            raise HTTPException(400, "Nie lacz roznych filtrow okresu.")
        if mode == "month":
            month = today.month if month is None else month
            if type(month) is not int or not 1 <= month <= 12:
                raise HTTPException(400, "Wybierz prawidlowy miesiac.")
            first = dt.date(year, month, 1)
            last = dt.date(year, month, calendar.monthrange(year, month)[1])
        else:
            first, last = dt.date(year, 1, 1), dt.date(year, 12, 31)
    else:
        if month is not None:
            raise HTTPException(400, "Nie lacz roznych filtrow okresu.")
        first, last = strict_date(start), strict_date(end)
        if not first or not last or first < dt.date(1900, 1, 1) or last > today:
            raise HTTPException(400, "Wpisz prawidlowy zakres dat, nie pozniejszy niz dzisiaj.")
    if first > last or first > today:
        raise HTTPException(400, "Poczatek okresu nie moze byc pozniejszy niz koniec ani dzisiaj.")
    last = min(last, today)
    if (last - first).days + 1 > 3660:
        raise HTTPException(400, "Zakres moze obejmowac najwyzej 3660 dni.")
    return {"mode": mode, "start": first.isoformat(), "end": last.isoformat(), "days": (last - first).days + 1}


def integer(value, minimum=0):
    if isinstance(value, bool):
        return None
    try:
        result = int(value)
        return result if result >= minimum and float(value) == result else None
    except (ValueError, TypeError, OverflowError):
        return None


def recorded_sets(raw):
    try:
        values = json.loads(raw or "[]")
    except (ValueError, TypeError):
        return None
    if not isinstance(values, list) or not values:
        return None
    result = [integer(value) for value in values]
    return result if all(value is not None for value in result) else None


def test_max(row):
    if row["measured_reps"] not in (None, ""):
        return integer(row["measured_reps"], 1)
    values = recorded_sets(row["sets_json"])
    return integer(values[0], 1) if values is not None and len(values) == 1 else None


def comparison(points, decimals=0):
    first, last = (points[0], points[-1]) if points else (None, None)
    # Same-day attempts are visible, but do not imply change over time.
    change = round(last["value"] - first["value"], decimals) if first and first["date"] != last["date"] else None
    return {"count": len(points), "first": first, "last": last, "change": change}


def weight_points(db, selected):
    points = []
    for row in db.execute("SELECT id,measured_on,weight_kg FROM body_measurements WHERE measured_on>=? AND measured_on<=? ORDER BY measured_on,id",
                          (selected["start"], selected["end"])):
        date = strict_date(row["measured_on"])
        try:
            value = float(row["weight_kg"])
        except (ValueError, TypeError, OverflowError):
            continue
        if date and math.isfinite(value) and 10 <= value <= 500:
            points.append({"id": row["id"], "date": date.isoformat(), "value": value})
    return points


def report(db, display, canonical, today, mode="year", year=None, month=None, start=None, end=None):
    selected = period(today, mode, year, month, start, end)
    years = {today.year}
    for row in db.execute("SELECT event_date FROM training_events WHERE type IN ('workout','test') UNION SELECT measured_on FROM body_measurements WHERE weight_kg IS NOT NULL"):
        date = strict_date(row[0])
        if date and dt.date(1900, 1, 1) <= date <= today:
            years.add(date.year)
    rows = db.execute("SELECT * FROM training_events WHERE event_date>=? AND event_date<=? ORDER BY event_date,id",
                      (selected["start"], selected["end"])).fetchall()
    entries = {key: [] for key in display}
    days, weekly, seen_tests = {}, {}, set()
    for row in rows:
        date = strict_date(row["event_date"])
        if not date or not row["exercise"] or not str(row["exercise"]).strip():
            continue
        exercise = canonical(row["exercise"])
        if exercise not in display or row["type"] not in {"workout", "test"}:
            continue
        sets = recorded_sets(row["sets_json"]) if row["type"] == "workout" else None
        value = test_max(row) if row["type"] == "test" else None
        if row["type"] == "test" and value is not None:
            duplicate = (exercise, row["event_date"], value)
            if duplicate in seen_tests:
                continue
            seen_tests.add(duplicate)
        entry = {"id": row["id"], "type": row["type"], "exercise": exercise, "displayName": display[exercise],
                 "date": date.isoformat(), "sets": sets, "value": value, "success": row["success"],
                 "missingSquatMax": exercise == "squats" and sets is not None and len(sets) == 4}
        entries[exercise].append(entry)
        day = days.setdefault(date.isoformat(), {"date": date.isoformat(), "workout": False, "test": False, "entries": []})
        day[row["type"]] = True
        day["entries"].append(entry)
        if row["type"] == "workout":
            monday = (date - dt.timedelta(days=date.weekday())).isoformat()
            week = weekly.setdefault(monday, {"date": monday, **dict.fromkeys(display, 0)})
            week[exercise] = week[exercise] + sum(sets) if sets is not None and week[exercise] is not None else None

    per_exercise = []
    for exercise, label in display.items():
        workouts = [entry for entry in entries[exercise] if entry["type"] == "workout"]
        tests = [entry for entry in entries[exercise] if entry["type"] == "test"]
        known_sets = [entry["sets"] for entry in workouts if entry["sets"] is not None]
        values = [value for sets in known_sets for value in sets]
        test_values = [entry["value"] for entry in tests if entry["value"] is not None]
        training_days = len({entry["date"] for entry in workouts})
        incomplete = sum(entry["sets"] is None or entry["missingSquatMax"] for entry in workouts)
        # Totals are recorded repetitions only, never invented missing MAX sets.
        total = sum(values) if values or not workouts else None
        per_exercise.append({"exercise": exercise, "displayName": label, "totalReps": total,
                             "trainingDays": training_days, "workouts": len(workouts), "tests": len(tests),
                             "incompleteWorkouts": incomplete,
                             "averagePerTrainingDay": round(total / training_days, 1) if training_days and total is not None and not incomplete else None,
                             "averagePerWorkout": round(total / len(workouts), 1) if workouts and total is not None and not incomplete else None,
                             "bestSet": max(values) if values else None, "bestTest": max(test_values) if test_values else None,
                             "maxComparison": comparison([{"id": entry["id"], "date": entry["date"], "value": entry["value"]} for entry in tests if entry["value"] is not None])})

    cursor = strict_date(selected["start"])
    cursor -= dt.timedelta(days=cursor.weekday())
    last = strict_date(selected["end"])
    weeks = []
    while cursor <= last:
        date = cursor.isoformat()
        iso_year, iso_week, _ = cursor.isocalendar()
        weeks.append({"week": f"{iso_year}-W{iso_week:02d}", **weekly.get(date, {"date": date, **dict.fromkeys(display, 0)})})
        cursor += dt.timedelta(days=7)
    workout_days = sum(day["workout"] for day in days.values())
    test_days = sum(day["test"] for day in days.values())
    weights = weight_points(db, selected)
    return {"today": today.isoformat(), "year": today.year, "range": selected, "availableYears": sorted(years, reverse=True),
            "daysElapsed": selected["days"], "activeDays": len(days), "workoutDays": workout_days, "testDays": test_days,
            "completedExerciseEntries": sum(len([entry for entry in values if entry["type"] == "workout"]) for values in entries.values()),
            "perExercise": per_exercise, "weekly": weeks, "calendarDays": list(days.values()),
            "weight": {**comparison(weights, 1), "points": weights}}
