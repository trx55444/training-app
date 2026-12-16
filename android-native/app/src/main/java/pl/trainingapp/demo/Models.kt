package pl.trainingapp.demo

import org.json.JSONArray
import org.json.JSONObject
import java.time.LocalDate
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

val warsaw: ZoneId = ZoneId.of("Europe/Warsaw")
fun today(): LocalDate = LocalDate.now(warsaw)
fun dateLabel(value: String): String = runCatching { LocalDate.parse(value).format(DateTimeFormatter.ofPattern("d MMM yyyy", Locale.forLanguageTag("pl"))) }.getOrDefault(value)
fun JSONObject.string(key: String, default: String = ""): String = if (isNull(key)) default else optString(key, default)
fun JSONObject.obj(key: String): JSONObject = optJSONObject(key) ?: JSONObject()
fun JSONObject.items(key: String = "items"): List<JSONObject> = optJSONArray(key).objects()
fun JSONArray?.objects(): List<JSONObject> = if (this == null) emptyList() else (0 until length()).mapNotNull { optJSONObject(it) }
fun JSONObject.numbers(key: String): List<Int> = optJSONArray(key)?.let { a -> (0 until a.length()).map { a.optInt(it) } } ?: emptyList()
fun JSONObject.copyJson(): JSONObject = JSONObject(toString())
// WWW stores an ISO deadline; older Android releases stored epoch milliseconds.
fun JSONObject.restDeadline(): Long = when (val value = opt("restUntil")) {
    is Number -> value.toLong()
    is String -> value.toLongOrNull() ?: runCatching { Instant.parse(value).toEpochMilli() }.getOrDefault(0L)
    else -> 0L
}
fun json(vararg entries: Pair<String, Any?>): JSONObject = JSONObject().apply { entries.forEach { put(it.first, it.second ?: JSONObject.NULL) } }
fun List<JSONObject>.array(): JSONArray = JSONArray().apply { forEach { put(it) } }
fun JSONObject.maxPoints(): List<MaxPoint> = items("points").mapNotNull {
    runCatching { MaxPoint(LocalDate.parse(it.string("date")), it.getInt("value"), it.optLong("id")) }.getOrNull()
}.filter { it.value > 0 }

data class WorkoutStep(val exercise: String, val name: String, val kind: String, val target: Int,
    val set: Int, val sets: Int, val rest: Int, val last: Boolean, val reference: JSONObject)
fun workoutSteps(session: JSONObject): List<WorkoutStep> = session.obj("payload").items().flatMap { item ->
    val sets = item.numbers("sets")
    if (item.optBoolean("isTest") || sets.isEmpty()) listOf(WorkoutStep(item.string("exercise"), item.string("displayName"), "test", 0, 1, 1, 0, true, item.obj("testReference")))
    else sets.mapIndexed { i, count -> WorkoutStep(item.string("exercise"), item.string("displayName"), "set", count, i + 1, sets.size, item.optInt("restSeconds", 60), i == sets.lastIndex, JSONObject()) }
}
