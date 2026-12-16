package pl.trainingapp.demo

import org.junit.Assert.*
import org.junit.Test
import java.time.LocalDate

class ForecastTest {
    private val now = LocalDate.of(2026, 6, 30)
    private fun series(vararg values: Int): List<MaxPoint> = values.mapIndexed { i, value -> MaxPoint(now.minusDays((values.lastIndex - i) * 14L), value, i.toLong()) }
    @Test fun noTestDoesNotInventStartingValue() {
        val result = ForecastEngine.calculate(emptyList(), 100, now)
        assertEquals("empty", result.status); assertNull(result.perWeek); assertNull(result.goalWindow)
    }
    @Test fun duplicateDayDoesNotManufactureEvidence() {
        val result = ForecastEngine.calculate(listOf(MaxPoint(now, 10, 1), MaxPoint(now, 20, 2), MaxPoint(now, 30, 3)), 100, now)
        assertEquals(1, result.samples); assertEquals("learning", result.status); assertNull(result.goalWindow)
    }
    @Test fun lastAttemptPerDayIsUsedRatherThanBestAttempt() {
        val values = series(10, 20, 30)
        assertEquals(ForecastEngine.calculate(values, 50, now), ForecastEngine.calculate(listOf(values[0].copy(value = 99, id = -1)) + values, 50, now))
    }
    @Test fun twoTestsExplainMissingEvidenceInsteadOfGuessingADate() {
        val result = ForecastEngine.calculate(series(10, 20), 100, now)
        assertEquals(5.0, result.perWeek!!, .001); assertNull(result.goalWindow); assertTrue(result.explanation.contains("2 z 3"))
    }
    @Test fun oneSmallDropDoesNotEraseBroadPositiveTrend() {
        val result = ForecastEngine.calculate(series(10, 15, 20, 19, 25), 35, now)
        assertNotNull(result.goalWindow); assertTrue(result.perWeek!! > 0)
    }
    @Test fun flatDecliningAndReboundAloneDoNotProduceDates() {
        for (points in listOf(series(20, 20, 20), series(30, 20, 10), series(30, 10, 20))) {
            val result = ForecastEngine.calculate(points, 100, now)
            assertNull(result.goalWindow); assertEquals("variable", result.status)
        }
    }
    @Test fun longTermGoalDoesNotInventAnIntermediateTarget() {
        val result = ForecastEngine.calculate(series(20, 22, 24, 26, 28), 100, now)
        assertNull(result.goalWindow); assertEquals("long_term", result.status)
        assertTrue(result.explanation.contains("celu programu"))
        assertEquals(1.0, result.perWeek!!, .001)
    }
    @Test fun rangeIncludesRealSpreadEvenForPerfectlyLinearSamples() {
        val result = ForecastEngine.calculate(series(10, 20, 30), 50, now)
        assertTrue(result.goalWindow!!.from < result.goalWindow.to)
    }
    @Test fun datesRemainAnchoredToMeasurementRatherThanSlidingWithToday() {
        val values = series(10, 20, 30, 40)
        assertEquals(ForecastEngine.calculate(values, 60, now).goalWindow,
            ForecastEngine.calculate(values, 60, now.plusDays(2)).goalWindow)
    }
    @Test fun staleFutureAndShortSpanCannotProduceDates() {
        assertEquals("stale", ForecastEngine.calculate(series(10, 20, 30), 100, now.plusDays(61)).status)
        assertEquals("future", ForecastEngine.calculate(series(10, 20, 30), 100, now.minusDays(1)).status)
        val short = listOf(MaxPoint(now.minusDays(2), 10), MaxPoint(now.minusDays(1), 20), MaxPoint(now, 30))
        assertNull(ForecastEngine.calculate(short, 50, now).goalWindow)
    }
    @Test fun oldRecordDoesNotClaimCurrentAchievement() {
        val result = ForecastEngine.calculate(listOf(MaxPoint(now.minusYears(1), 100)) + series(10, 20, 30), 100, now)
        assertNotEquals("achieved", result.status)
    }
    @Test fun longBreakResetsTheObservedTrainingPhase() {
        val values = listOf(MaxPoint(now.minusDays(150), 10), MaxPoint(now.minusDays(120), 20), MaxPoint(now, 30))
        assertEquals(1, ForecastEngine.calculate(values, 100, now).samples)
    }
    @Test fun expiredScenarioRequiresANewMeasurement() {
        val result = ForecastEngine.calculate(series(10, 20, 30), 35, now.plusDays(15))
        assertNull(result.goalWindow)
    }
    @Test fun anOngoingWindowRemainsAnchoredAndDoesNotClaimAchievement() {
        val points = series(10, 20, 30)
        val original = ForecastEngine.calculate(points, 35, now)
        val during = ForecastEngine.calculate(points, 35, now.plusDays(7))
        assertEquals(original.goalWindow, during.goalWindow)
        assertNotNull(during.goalWindow)
        assertNotEquals("achieved", during.status)
        assertTrue(during.explanation.contains("zgodnie z planem"))
    }
    @Test fun largerObservationSpanCanSupportAWindowBeyond180Days() {
        val points = (0..5).map { MaxPoint(now.minusDays((5 - it) * 30L), 10 + it * 5) }
        val result = ForecastEngine.calculate(points, 65, now)
        assertNotNull(result.goalWindow)
        assertTrue(result.goalWindow!!.to > now.plusDays(180))
    }
}
