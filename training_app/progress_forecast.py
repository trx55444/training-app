"""Conservative, read-only extrapolation of recent measured MAX tests."""

import datetime as dt
from math import ceil
from statistics import median

MIN_TESTS = 3
MAX_TESTS = 5
WINDOW_DAYS = 180
MAX_GAP_DAYS = 60
MAX_TEST_AGE_DAYS = 60
MIN_SPAN_DAYS = 14
MAX_FORECAST_DAYS = 180

MESSAGES = {
    "no_tests": "Brak testow MAX",
    "achieved": "Cel osiagniety w tescie",
    "future_test": "Data testu jest w przyszlosci",
    "stale": "Ostatni test jest nieaktualny",
    "insufficient": "Potrzeba 3 testow z roznych dni",
    "short_span": "Zbyt krotki okres pomiarow",
    "declining": "Ostatni wynik spadl",
    "flat": "Ostatni wynik bez wzrostu",
    "unstable": "Trend nie jest jeszcze stabilny",
    "distant": "Cel poza horyzontem 180 dni",
    "expired": "Termin prognozy minal; potrzebny nowy pomiar",
    "estimated": "Szacunek przy utrzymaniu tempa",
}


def max_test_forecast(points: list[dict], goal: int, as_of: dt.date) -> dict:
    result = {
        "status": "no_tests", "message": MESSAGES["no_tests"],
        "date": None, "daysRemaining": None, "weeksRemaining": None,
        "perWeek": None, "sampleCount": 0, "firstTestDate": None,
        "lastTestDate": None, "asOf": as_of.isoformat(),
    }

    def finish(status):
        return {**result, "status": status, "message": MESSAGES[status]}

    if not points:
        return result

    ordered = sorted(points, key=lambda point: (point["date"], point.get("id", 0)))
    last = ordered[-1]
    last_date = dt.date.fromisoformat(last["date"])
    result["lastTestDate"] = last["date"]
    if last_date > as_of:
        return finish("future_test")
    if last["value"] >= goal:
        return finish("achieved")

    # Keep the last measurement per day. Repeated same-day attempts cannot
    # manufacture extra elapsed time or satisfy the three-day requirement.
    days = {}
    for point in ordered:
        date = dt.date.fromisoformat(point["date"])
        if (as_of - date).days <= WINDOW_DAYS:
            days[date] = point
    recent = []
    for date, point in sorted(days.items()):
        if recent and (date - recent[-1][0]).days > MAX_GAP_DAYS:
            recent = []
        recent.append((date, point["value"]))
    recent = recent[-MAX_TESTS:]
    result["sampleCount"] = len(recent)
    result["firstTestDate"] = recent[0][0].isoformat() if recent else None
    if (as_of - last_date).days > MAX_TEST_AGE_DAYS:
        return finish("stale")

    if len(recent) >= 2:
        # Median pairwise slope limits the influence of any one interval.
        rates = [(value_b - value_a) / (date_b - date_a).days
                 for i, (date_a, value_a) in enumerate(recent)
                 for date_b, value_b in recent[i + 1:]]
        per_day = median(rates)
        result["perWeek"] = round(per_day * 7, 2)
        if recent[-1][1] < recent[-2][1]:
            return finish("declining")
        if recent[-1][1] == recent[-2][1]:
            return finish("flat")
    if len(recent) < MIN_TESTS:
        return finish("insufficient")
    if (recent[-1][0] - recent[0][0]).days < MIN_SPAN_DAYS:
        return finish("short_span")
    if any(value_b <= value_a for (_, value_a), (_, value_b) in zip(recent, recent[1:])):
        return finish("unstable")

    days_to_goal = ceil((goal - last["value"]) / per_day)
    if days_to_goal > MAX_FORECAST_DAYS:
        return finish("distant")
    estimated = last_date + dt.timedelta(days=days_to_goal)
    if estimated <= as_of:
        return finish("expired")
    remaining = (estimated - as_of).days
    result.update(date=estimated.isoformat(), daysRemaining=remaining,
                  weeksRemaining=round(remaining / 7, 1))
    return finish("estimated")
