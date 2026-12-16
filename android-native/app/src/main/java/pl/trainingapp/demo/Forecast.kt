package pl.trainingapp.demo

import java.time.LocalDate
import java.time.temporal.ChronoUnit.DAYS
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min

data class MaxPoint(val date: LocalDate, val value: Int, val id: Long = 0)
data class DateWindow(val from: LocalDate, val to: LocalDate)
data class Forecast(
    val status: String, val explanation: String, val samples: Int = 0,
    val perWeek: Double? = null, val goalWindow: DateWindow? = null,
    val lastDate: LocalDate? = null, val confidence: String = "Za mało danych",
)

/** Observed MAX tests only. A scenario range is not a statistical confidence interval.
 * No fabricated tests, no moving the estimate forward with today's date.
 */
object ForecastEngine {
    fun calculate(points: List<MaxPoint>, goal: Int, asOf: LocalDate): Forecast {
        if (goal <= 0) return Forecast("unconfigured", "Brak ustawionego celu dla tego ćwiczenia.")
        val ordered = points.sortedWith(compareBy<MaxPoint> { it.date }.thenBy { it.id })
        val latest = ordered.lastOrNull() ?: return Forecast("empty", "Pierwszy test MAX wyznaczy punkt startowy.")
        if (latest.date > asOf) return Forecast("future", "Sprawdź datę ostatniego testu — jest w przyszłości.")
        val daily = ordered.groupBy { it.date }.map { it.value.last() }
            .filter { DAYS.between(it.date, asOf) <= 365 }
        val segment = mutableListOf<MaxPoint>()
        for (point in daily) {
            if (segment.isNotEmpty() && DAYS.between(segment.last().date, point.date) > 90) segment.clear()
            segment += point
        }
        val recent = segment.takeLast(8)
        val n = recent.size
        if (latest.value >= goal) return Forecast("achieved", "Cel potwierdzony w ostatnim teście MAX.", n, lastDate = latest.date, confidence = "Wynik zmierzony")
        if (DAYS.between(latest.date, asOf) > 60) return Forecast("stale", "Ostatni test ma ponad 60 dni. Nowy pomiar pozwoli odświeżyć tempo.", n, lastDate = latest.date)
        val slopes = recent.flatMapIndexed { i, a -> recent.drop(i + 1).map { b ->
            (b.value - a.value).toDouble() / DAYS.between(a.date, b.date)
        } }.sorted()
        val slope = if (slopes.isEmpty()) null else quantile(slopes, .5)
        val base = Forecast("learning", "", n, slope?.times(7), lastDate = latest.date)
        if (n < 3) return base.copy(explanation = "Masz $n z 3 potrzebnych dni z testem MAX. Kolejny test wykonaj zgodnie z planem.")
        val span = DAYS.between(recent.first().date, recent.last().date)
        if (span < 14) return base.copy(explanation = "Pomiary obejmują $span dni. Do daty orientacyjnej potrzeba co najmniej 14 dni obserwacji.")
        // A single plateau or dip does not erase the longer observed trend.
        // Require broad agreement between pairs and positive net growth.
        val agreement = slopes.count { it > 0 }.toDouble() / slopes.size
        if (slope == null || slope <= 0 || agreement < .7 || latest.value <= recent.first().value) {
            return base.copy(status = "variable", explanation = "Wyniki są płaskie lub zmienne. Na razie porównuj kolejne testy; danych nie wystarcza do wyznaczenia daty.", confidence = "Trend zmienny")
        }
        // Use the central spread of observed rates with a minimum 25% scenario
        // spread, even for perfectly linear samples. Never imply exact timing.
        val slow = min(slope * .75, quantile(slopes, .25))
        val fast = max(slope * 1.25, quantile(slopes, .75))
        if (slow <= 0) return base.copy(status = "variable", explanation = "Tempo zbyt mocno się zmienia. Nowy test pomoże zawęzić zakres.", confidence = "Trend zmienny")
        val horizon = min(365L, max(90L, span * 4))
        fun window(value: Int): DateWindow? {
            val distance = value - latest.value
            val early = ceil(distance / fast).toLong().coerceAtLeast(1)
            val late = ceil(distance / slow).toLong().coerceAtLeast(early)
            if (late > horizon) return null
            val from = latest.date.plusDays(early)
            val to = latest.date.plusDays(late)
            if (to < asOf) return null // an elapsed range needs a new measurement
            return DateWindow(from, to)
        }
        val goalWindow = window(goal)
        val confidence = if (n >= 5 && span >= 42 && agreement >= .85) "Umiarkowana" else "Wstępna"
        return base.copy(status = if (goalWindow != null) "estimated" else "long_term",
            goalWindow = goalWindow, confidence = confidence,
            explanation = when {
                goalWindow?.let { it.from <= asOf } == true -> "Jesteś w szacowanym oknie osiągnięcia celu. Potwierdzi go kolejny test MAX wykonany zgodnie z planem."
                goalWindow != null -> "Orientacyjny zakres przy utrzymaniu ostatniego tempa. To scenariusz, a nie obiecany termin."
                else -> "Wyniki rosną, ale obecne pomiary nie uzasadniają jeszcze daty osiągnięcia celu programu."
            })
    }

    private fun quantile(sorted: List<Double>, fraction: Double): Double {
        val index = (sorted.size - 1) * fraction
        val low = index.toInt()
        val high = min(low + 1, sorted.lastIndex)
        return sorted[low] + (sorted[high] - sorted[low]) * (index - low)
    }
}
