import datetime as dt
import unittest

from training_app.progress_forecast import max_test_forecast


def point(date, value, id=0):
    return {"date": date, "value": value, "id": id}


class MaxForecastTests(unittest.TestCase):
    def setUp(self):
        self.as_of = dt.date(2026, 9, 29)
        self.rising = [point("2026-09-01", 10), point("2026-09-15", 20), point("2026-09-29", 30)]

    def forecast(self, points=None, goal=100, as_of=None):
        return max_test_forecast(self.rising if points is None else points, goal, as_of or self.as_of)

    def assert_no_date(self, result, status):
        self.assertEqual(result["status"], status)
        self.assertIsNone(result["date"])
        self.assertIsNone(result["daysRemaining"])
        self.assertIsNone(result["weeksRemaining"])
        self.assertTrue(result["message"])

    def test_no_tests_has_no_zero_measurement_or_estimate(self):
        result = self.forecast([])
        self.assert_no_date(result, "no_tests")
        self.assertIsNone(result["perWeek"])

    def test_one_test_cannot_produce_eta(self):
        result = self.forecast(self.rising[-1:])
        self.assert_no_date(result, "insufficient")
        self.assertEqual(result["sampleCount"], 1)

    def test_two_tests_show_recent_rate_but_do_not_predict(self):
        result = self.forecast(self.rising[1:])
        self.assert_no_date(result, "insufficient")
        self.assertEqual(result["perWeek"], 5)

    def test_consistent_three_tests_produce_date_and_weeks(self):
        result = self.forecast()
        self.assertEqual(result["status"], "estimated")
        self.assertEqual(result["date"], "2027-01-05")
        self.assertEqual(result["daysRemaining"], 98)
        self.assertEqual(result["weeksRemaining"], 14)
        self.assertEqual(result["perWeek"], 5)
        self.assertEqual(result["sampleCount"], 3)

    def test_date_does_not_slide_forward_every_day_without_a_new_test(self):
        first = self.forecast(goal=50)
        later = self.forecast(goal=50, as_of=dt.date(2026, 10, 6))
        self.assertEqual(first["date"], "2026-10-27")
        self.assertEqual(later["date"], first["date"])
        self.assertEqual(later["daysRemaining"], first["daysRemaining"] - 7)

    def test_goal_already_achieved_needs_only_one_actual_test(self):
        result = self.forecast([point("2026-09-29", 100)])
        self.assert_no_date(result, "achieved")

    def test_historical_record_does_not_mean_goal_still_achieved(self):
        result = self.forecast([point("2026-01-01", 100), *self.rising])
        self.assertEqual(result["status"], "estimated")

    def test_future_test_does_not_count_as_achievement_or_prediction(self):
        result = self.forecast([point("2026-09-30", 100)])
        self.assert_no_date(result, "future_test")

    def test_stale_results_require_new_measurement_not_a_fictional_date(self):
        result = self.forecast(as_of=dt.date(2026, 12, 1))
        self.assert_no_date(result, "stale")

    def test_latest_drop_blocks_forecast_despite_positive_overall_growth(self):
        result = self.forecast([point("2026-09-01", 10), point("2026-09-15", 30), point("2026-09-29", 20)])
        self.assert_no_date(result, "declining")

    def test_latest_plateau_blocks_forecast(self):
        result = self.forecast([point("2026-09-01", 10), point("2026-09-15", 20), point("2026-09-29", 20)])
        self.assert_no_date(result, "flat")

    def test_rebound_after_a_drop_does_not_imply_stable_trend(self):
        result = self.forecast([point("2026-09-01", 30), point("2026-09-15", 10), point("2026-09-29", 20)])
        self.assert_no_date(result, "unstable")

    def test_three_same_day_attempts_are_not_three_time_measurements(self):
        result = self.forecast([point("2026-09-29", 10, 1), point("2026-09-29", 20, 2), point("2026-09-29", 30, 3)])
        self.assert_no_date(result, "insufficient")
        self.assertEqual(result["sampleCount"], 1)

    def test_last_attempt_per_day_is_used_not_the_biggest_one(self):
        points = [point("2026-09-01", 50, 1), point("2026-09-01", 10, 2), *self.rising[1:]]
        self.assertEqual(self.forecast(points), self.forecast())

    def test_short_measurement_span_cannot_extrapolate_large_growth(self):
        result = self.forecast([point("2026-09-27", 10), point("2026-09-28", 20), point("2026-09-29", 30)])
        self.assert_no_date(result, "short_span")

    def test_two_week_span_is_allowed(self):
        result = self.forecast([point("2026-09-15", 10), point("2026-09-22", 20), point("2026-09-29", 30)], goal=50)
        self.assertEqual(result["status"], "estimated")

    def test_long_pause_discards_pre_pause_trend(self):
        result = self.forecast([point("2026-01-01", 90), point("2026-07-01", 100), *self.rising[1:]])
        self.assert_no_date(result, "insufficient")
        self.assertEqual(result["sampleCount"], 2)

    def test_sixty_day_gap_is_included_but_sixty_one_day_gap_is_not(self):
        included = self.forecast([point("2026-07-01", 10), point("2026-08-30", 20), point("2026-09-29", 30)], goal=40)
        excluded = self.forecast([point("2026-06-30", 10), point("2026-08-30", 20), point("2026-09-29", 30)], goal=40)
        self.assertEqual(included["status"], "estimated")
        self.assert_no_date(excluded, "insufficient")

    def test_only_last_five_measurement_days_are_used(self):
        points = [point((self.as_of - dt.timedelta(days=(8 - index) * 7)).isoformat(), 10 + index) for index in range(9)]
        result = self.forecast(points, goal=30)
        self.assertEqual(result["sampleCount"], 5)
        self.assertEqual(result["firstTestDate"], points[-5]["date"])

    def test_old_outlier_does_not_distort_recent_rate(self):
        result = self.forecast([point("2025-01-01", 99), *self.rising])
        self.assertEqual(result, self.forecast())

    def test_very_distant_goal_is_not_presented_as_a_date(self):
        self.assert_no_date(self.forecast(goal=300), "distant")

    def test_horizon_boundary_and_unrounded_rate(self):
        points = [point("2026-09-15", 10), point("2026-09-22", 17), point("2026-09-29", 24)]
        self.assertEqual(self.forecast(points, goal=204)["daysRemaining"], 180)
        self.assert_no_date(self.forecast(points, goal=205), "distant")

    def test_elapsed_forecast_is_not_claimed_as_actual_achievement(self):
        self.assert_no_date(self.forecast(goal=40, as_of=dt.date(2026, 10, 20)), "expired")

    def test_input_order_does_not_change_forecast(self):
        self.assertEqual(self.forecast(list(reversed(self.rising))), self.forecast())

    def test_inputs_are_not_mutated(self):
        before = [dict(value) for value in self.rising]
        self.forecast()
        self.assertEqual(self.rising, before)


if __name__ == "__main__":
    unittest.main()
