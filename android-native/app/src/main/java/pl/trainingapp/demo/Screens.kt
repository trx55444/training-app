package pl.trainingapp.demo

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import org.json.JSONObject
import java.time.LocalDate
import java.time.YearMonth
import java.time.format.DateTimeFormatter
import java.util.Locale

private val pl = Locale.forLanguageTag("pl")
private val exerciseIcons = mapOf("pushups" to Icons.Outlined.FitnessCenter, "pullups" to Icons.Outlined.SportsGymnastics,
    "squats" to Icons.Outlined.AccessibilityNew, "abs" to Icons.Outlined.Bolt)

@Composable fun TodayScreen(data: AppData, hasLocal: Boolean, busy: Boolean, onStart: () -> Unit, onPlan: () -> Unit, onWeight: () -> Unit) {
    val dashboard = data.dashboard
    if (!dashboard.has("date")) {
        Notice(if (busy) "Wczytywanie Twojego treningu…" else "Nie pobrano jeszcze planu. Odśwież dane, aby sprawdzić dzisiejszy trening.")
        return
    }
    val date = runCatching { LocalDate.parse(dashboard.string("date")) }.getOrDefault(today())
    val items = dashboard.items("today")
    val active = hasLocal || dashboard.optJSONObject("activeSession") != null
    val complete = dashboard.optBoolean("completedToday") && items.isEmpty() && !active
    val name = data.profile.string("displayName", data.profile.string("username", "Twój profil"))
    Row(Modifier.fillMaxWidth().padding(top = 8.dp, bottom = 22.dp), verticalAlignment = Alignment.CenterVertically) {
        Avatar(name)
        Column(Modifier.padding(start = 11.dp).weight(1f)) {
            Text(name, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
            SmallText(date.format(DateTimeFormatter.ofPattern("EEEE, d MMMM", pl)))
        }
    }
    if (data.plan.isNotEmpty()) Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceEvenly) {
        data.plan.forEach { exercise ->
            val ready = exercise.string("status") != "rest"
            Column(Modifier.widthIn(min = 60.dp).clickable(onClick = onPlan), horizontalAlignment = Alignment.CenterHorizontally) {
                Box(Modifier.size(62.dp).border(1.5.dp, if (ready) Accent else Line, CircleShape)
                    .padding(5.dp).background(if (ready) AccentSurface else Soft, CircleShape), contentAlignment = Alignment.Center) {
                    Icon(exerciseIcons[exercise.string("exercise")] ?: Icons.Outlined.FitnessCenter, null, Modifier.size(25.dp), tint = if (ready) Accent else Muted)
                }
                Text(exercise.string("displayName"), fontSize = 10.sp, modifier = Modifier.padding(top = 7.dp))
            }
        }
    }
    HorizontalDivider(Modifier.padding(top = 22.dp), color = Line)
    SectionTitle("Twój trening", "Zobacz plan", onPlan)
    Row(Modifier.fillMaxWidth().padding(bottom = 20.dp), horizontalArrangement = Arrangement.SpaceBetween) {
        val monday = date.minusDays(date.dayOfWeek.value.toLong() - 1)
        repeat(7) { i ->
            val day = monday.plusDays(i.toLong())
            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                SmallText(listOf("pn", "wt", "śr", "cz", "pt", "so", "nd")[i])
                Box(Modifier.padding(top = 8.dp).size(32.dp).background(if (day == date) Hero else Color.Transparent, RoundedCornerShape(10.dp)), contentAlignment = Alignment.Center) {
                    Text(day.dayOfMonth.toString(), fontSize = 12.sp, color = if (day == date) HeroInk else Ink, fontWeight = if (day == date) FontWeight.Bold else FontWeight.Normal)
                }
            }
        }
    }
    if (active || items.isNotEmpty()) {
        Surface(color = Hero, contentColor = HeroInk, shape = RoundedCornerShape(22.dp), modifier = Modifier.fillMaxWidth()) {
            Column(Modifier.padding(20.dp)) {
                Text(
                    if (active) "Trening w toku" else items.map { it.string("displayName") }.distinct().joinToString(" + ").uppercase(pl),
                    fontFamily = DisplayFont, fontWeight = FontWeight.SemiBold, fontSize = 35.sp, lineHeight = 38.sp
                )
                Text(
                    if (active) "Wróć do zapisanej serii." else "${items.sumOf { if (it.optBoolean("isTest")) 1 else it.numbers("sets").size }} serii / testów",
                    color = HeroMuted, fontSize = 12.sp, modifier = Modifier.padding(top = 6.dp, bottom = 16.dp)
                )
                NativeButton(if (active) "Wznów trening" else "Rozpocznij trening", !busy, onStart)
            }
        }
        if (!active) {
            SectionTitle("Ćwiczenia na dziś")
            items.forEach { item ->
                Row(Modifier.fillMaxWidth().padding(vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.size(36.dp).background(AccentSurface, RoundedCornerShape(10.dp)), contentAlignment = Alignment.Center) {
                        Icon(exerciseIcons[item.string("exercise")] ?: Icons.Outlined.FitnessCenter, null, Modifier.size(20.dp), tint = Accent)
                    }
                    Column(Modifier.padding(start = 12.dp).weight(1f)) {
                        Text(item.string("displayName"), fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
                        SmallText(if (item.optBoolean("isTest")) "Test MAX · jedna seria" else "${item.numbers("sets").size} serii · ${item.optInt("restSeconds")} s przerwy", Modifier.padding(top = 4.dp))
                    }
                    if (item.optInt("overdueDays") > 0) SmallText("Czeka")
                }
            }
        }
    } else {
        Icon(if (complete) Icons.Outlined.CheckCircle else Icons.Outlined.NightsStay, null, Modifier.padding(bottom = 12.dp).size(32.dp))
        Text(if (complete) "Na dziś zrobione." else "Dzisiaj regeneracja.", fontSize = 24.sp, fontWeight = FontWeight.Bold)
        SmallText(if (complete) "Trening ukończony. Twoje wyniki są zapisane." else "Sprawdź, kiedy wracają poszczególne ćwiczenia.", Modifier.padding(top = 8.dp, bottom = 18.dp))
        OutlinedButton(onClick = onPlan, modifier = Modifier.fillMaxWidth(), shape = RoundedCornerShape(10.dp)) { Text("Najbliższe treningi") }
    }
    HorizontalDivider(Modifier.padding(top = 26.dp), color = Line)
    SectionTitle("Twoja waga", "Dodaj pomiar", onWeight)
    val weight = data.profile.obj("latest").optJSONObject("weight_kg")
    Row(Modifier.fillMaxWidth().padding(bottom = 12.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(weight?.let { "${decimal(it.optDouble("value"))} kg" } ?: "Brak pomiaru", fontWeight = FontWeight.Bold, fontSize = 28.sp)
        Spacer(Modifier.weight(1f))
        SmallText(weight?.let { dateLabel(it.string("date")) } ?: "Zacznij od pierwszego wpisu")
    }
}

@Composable fun PlanScreen(items: List<JSONObject>, busy: Boolean, onToday: () -> Unit) {
    SmallText("Terminy liczymy od ukończenia ćwiczenia. Przerwa nie przesuwa Cię automatycznie do kolejnego dnia.")
    val ready = items.filter { it.string("status") != "rest" }
    val resting = items.filter { it.string("status") == "rest" }
    SectionTitle("Dostępne ćwiczenia")
    if (ready.isEmpty()) Notice("W tej chwili nie ma ćwiczeń do wykonania. Poniżej znajdziesz terminy dostępności.")
    ready.forEach { item -> PlanExercise(item, false) }
    if (ready.isNotEmpty()) { Spacer(Modifier.height(12.dp)); NativeButton("Przejdź do dzisiejszej sesji", !busy, onToday) }
    if (resting.isNotEmpty()) {
        SectionTitle("Odpoczynek")
        resting.sortedBy { it.string("nextAvailableOn") }.forEach { PlanExercise(it, true) }
    }
}
@Composable private fun PlanExercise(item: JSONObject, resting: Boolean) {
    Column(Modifier.fillMaxWidth().padding(vertical = 17.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Icon(if (resting) Icons.Outlined.NightsStay else exerciseIcons[item.string("exercise")] ?: Icons.Outlined.FitnessCenter, null,
                Modifier.size(24.dp), tint = if (resting) Muted else Ink)
            Column(Modifier.weight(1f).padding(start = 13.dp)) {
                Text(if (resting) "Odpoczynek · ${item.string("displayName")}" else item.string("displayName"), fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
                SmallText(if (resting) "${if (item.optBoolean("pendingTest")) "Test MAX" else "Następny trening"} od ${dateLabel(item.string("nextAvailableOn"))}"
                    else if (item.optBoolean("pendingTest")) "Test MAX · jedna seria" else "Dzień ${item.optInt("dayIndex")} z ${item.optInt("cycleDays")} · cykl ${item.string("cycle")}", Modifier.padding(top = 5.dp))
            }
        }
        if (!resting && !item.optBoolean("pendingTest")) Text(item.numbers("sets").joinToString("  ·  "), fontSize = 17.sp, fontWeight = FontWeight.Medium, modifier = Modifier.padding(start = 37.dp, top = 14.dp))
    }
    HorizontalDivider(color = Line)
}

@Composable fun ResultsScreen(data: AppData, month: YearMonth, busy: Boolean, onMonth: (Long) -> Unit) {
    var section by rememberSaveable { mutableIntStateOf(0) }
    Row(Modifier.fillMaxWidth().padding(bottom = 16.dp), horizontalArrangement = Arrangement.spacedBy(26.dp)) {
        listOf("Postęp", "Analityka", "Historia").forEachIndexed { index, text ->
            Column(Modifier.clickable { section = index }.padding(vertical = 10.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                Text(text, fontSize = 14.sp, color = if (section == index) Accent else Muted, fontWeight = if (section == index) FontWeight.Bold else FontWeight.Normal)
                Spacer(Modifier.height(10.dp))
                Box(Modifier.width(30.dp).height(2.dp).background(if (section == index) Accent else Color.Transparent))
            }
        }
    }
    when (section) {
        0 -> ProgressScreen(data.progress, data.dashboard.string("date", today().toString()))
        1 -> AnalyticsScreen(data.analytics, month, busy, onMonth)
        else -> HistoryScreen(data.history)
    }
}
@Composable fun ProgressScreen(items: List<JSONObject>, asOf: String) {
    var selected by rememberSaveable { mutableStateOf<String?>(null) }
    val current = items.find { it.string("exercise") == selected }
    BackHandler(current != null) { selected = null }
    if (current != null) {
        TextButton(onClick = { selected = null }, contentPadding = PaddingValues(0.dp)) {
            Icon(Icons.Outlined.ArrowBack, null, Modifier.size(18.dp)); Spacer(Modifier.width(8.dp)); Text("Wszystkie ćwiczenia", color = Ink)
        }
        ExerciseProgress(current, asOf, true)
    } else {
        SmallText("Rzeczywiste testy MAX, tempo zmian i cel programu. Dotknij ćwiczenia, aby zobaczyć wykres.")
        if (items.isEmpty()) Notice("Nie udało się jeszcze pobrać wyników. Odśwież widok.")
        items.forEach { item ->
            Column(Modifier.clickable { selected = item.string("exercise") }.padding(vertical = 22.dp)) { ExerciseProgress(item, asOf, false) }
            HorizontalDivider(color = Line)
        }
    }
}
private fun windowText(window: DateWindow): String = "${dateLabel(window.from.toString())} – ${dateLabel(window.to.toString())}"
@Composable private fun ExerciseProgress(item: JSONObject, asOf: String, detail: Boolean) {
    val points = item.maxPoints()
    val last = points.maxWithOrNull(compareBy<MaxPoint> { it.date }.thenBy { it.id })
    val goal = item.optInt("goal")
    val forecast = ForecastEngine.calculate(points, goal, runCatching { LocalDate.parse(asOf) }.getOrDefault(today()))
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text(item.string("displayName"), Modifier.weight(1f), fontSize = 18.sp, fontWeight = FontWeight.Bold)
        if (!detail) Icon(Icons.Outlined.ChevronRight, null, Modifier.size(20.dp), tint = Muted)
    }
    Row(Modifier.fillMaxWidth().padding(top = 15.dp, bottom = 12.dp), verticalAlignment = Alignment.Bottom) {
        Text(last?.value?.toString() ?: "—", fontSize = 38.sp, fontWeight = FontWeight.Bold)
        Text(" / $goal powt.", fontSize = 14.sp, color = Muted, modifier = Modifier.padding(bottom = 7.dp))
        Spacer(Modifier.weight(1f))
        SmallText(last?.let { dateLabel(it.date.toString()) } ?: "Brak testu MAX")
    }
    LinearProgressIndicator(progress = { if (goal > 0 && last != null) (last.value.toFloat() / goal).coerceIn(0f, 1f) else 0f },
        modifier = Modifier.fillMaxWidth().height(3.dp), color = Ink, trackColor = Line, gapSize = 0.dp, drawStopIndicator = {})
    if (detail) {
        SectionTitle("Historia testów MAX")
        TrendChart(points.map { ChartPoint(it.date, it.value.toDouble()) }, "powt.")
        Row(Modifier.fillMaxWidth().padding(vertical = 22.dp), horizontalArrangement = Arrangement.SpaceAround) {
            Metric(points.maxOfOrNull { it.value }?.toString() ?: "—", "rekord MAX")
            Metric(forecast.perWeek?.let { "${if (it > 0) "+" else ""}${decimal(it)}" } ?: "—", "powt. / tydzień")
            Metric(forecast.samples.toString(), "ostatnie testy")
        }
    }
    val shownWindow = forecast.goalWindow
    Column(Modifier.fillMaxWidth().padding(top = 16.dp).then(if (detail) Modifier.background(Soft, RoundedCornerShape(12.dp)).padding(16.dp) else Modifier)) {
        if (shownWindow != null) {
            Text("Cel programu: $goal powtórzeń", fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
            Text(windowText(shownWindow), fontWeight = FontWeight.Medium, fontSize = 13.sp, modifier = Modifier.padding(top = 6.dp))
            SmallText("Pewność: ${forecast.confidence.lowercase(pl)} · ${forecast.samples} testów", Modifier.padding(top = 5.dp))
        } else Text(when (forecast.status) {
            "achieved" -> "Cel osiągnięty w teście"
            "learning" -> "Poznajemy Twoje tempo"
            "stale" -> "Czas na aktualny test"
            "variable" -> "Wyniki bez wyraźnego kierunku"
            "empty" -> "Punkt startowy przed Tobą"
            else -> "Cel programu: $goal powtórzeń"
        }, fontWeight = FontWeight.SemiBold, fontSize = 13.sp)
        SmallText(forecast.explanation, Modifier.padding(top = 6.dp))
        if (!detail && forecast.perWeek != null) SmallText("Tempo: ${if (forecast.perWeek > 0) "+" else ""}${decimal(forecast.perWeek)} powt. / tydzień", Modifier.padding(top = 7.dp))
    }
    if (detail) {
        SmallText("Zakres jest scenariuszem ze zmienności ostatnich pomiarów, a nie statystycznym przedziałem ufności. Nie uwzględnia przyszłych przerw ani zmian planu.", Modifier.padding(top = 15.dp))
        SectionTitle("Zapisane testy")
        points.sortedByDescending { it.date }.forEach { point ->
            Row(Modifier.fillMaxWidth().padding(vertical = 13.dp), horizontalArrangement = Arrangement.SpaceBetween) {
                Text(dateLabel(point.date.toString()), fontSize = 13.sp)
                Text("${point.value} powt.", fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
            }
            HorizontalDivider(color = Line)
        }
    }
}
@Composable fun AnalyticsScreen(data: JSONObject, month: YearMonth, busy: Boolean, onMonth: (Long) -> Unit) {
    Row(Modifier.fillMaxWidth().padding(vertical = 5.dp), verticalAlignment = Alignment.CenterVertically) {
        IconButton(onClick = { onMonth(-1) }, enabled = !busy) { Icon(Icons.Outlined.ChevronLeft, "Poprzedni miesiąc") }
        Text(month.format(DateTimeFormatter.ofPattern("LLLL yyyy", pl)), Modifier.weight(1f), fontSize = 16.sp, fontWeight = FontWeight.Bold, textAlign = androidx.compose.ui.text.style.TextAlign.Center)
        IconButton(onClick = { onMonth(1) }, enabled = !busy && month < YearMonth.now(warsaw)) { Icon(Icons.Outlined.ChevronRight, "Następny miesiąc") }
    }
    if (!data.has("range")) { SmallText("Wczytywanie danych za wybrany miesiąc…"); return }
    Row(Modifier.fillMaxWidth().padding(vertical = 25.dp), horizontalArrangement = Arrangement.SpaceAround) {
        Metric(data.optInt("workoutDays").toString(), "dni z treningiem")
        Metric(data.optInt("testDays").toString(), "dni z testem")
        Metric(data.optInt("activeDays").toString(), "aktywnych dni")
    }
    SectionTitle("Regularność")
    val days = data.items("calendarDays").associateBy { it.string("date") }
    val first = month.atDay(1).dayOfWeek.value - 1
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(Modifier.fillMaxWidth()) { listOf("pn", "wt", "śr", "cz", "pt", "so", "nd").forEach { Box(Modifier.weight(1f), contentAlignment = Alignment.Center) { SmallText(it) } } }
        repeat((first + month.lengthOfMonth() + 6) / 7) { week ->
            Row(Modifier.fillMaxWidth()) {
                repeat(7) { i ->
                    val number = week * 7 + i - first + 1
                    val day = if (number in 1..month.lengthOfMonth()) month.atDay(number) else null
                    val record = day?.let { days[it.toString()] }
                    val active = record?.optBoolean("workout") == true || record?.optBoolean("test") == true
                    Box(Modifier.weight(1f), contentAlignment = Alignment.Center) {
                        Box(Modifier.size(31.dp).background(if (active) AccentSurface else Color.Transparent, CircleShape), contentAlignment = Alignment.Center) {
                            Text(if (day == null) "" else number.toString(), fontSize = 12.sp, color = if (active) Accent else if (day != null && day > today()) Line else Ink)
                        }
                    }
                }
            }
        }
    }
    SmallText("●  Dzień z zapisanym treningiem lub testem MAX.", Modifier.padding(top = 14.dp))
    HorizontalDivider(Modifier.padding(top = 24.dp), color = Line)
    SectionTitle("Zmiana wagi")
    val weight = data.obj("weight")
    val points = weight.items("points").mapNotNull { p -> runCatching { ChartPoint(LocalDate.parse(p.string("date")), p.getDouble("value")) }.getOrNull() }
    TrendChart(points, "kg")
    if (points.isNotEmpty()) {
        val change = points.last().value - points.first().value
        Text("${decimal(points.last().value)} kg", Modifier.padding(top = 18.dp), fontSize = 25.sp, fontWeight = FontWeight.Bold)
        SmallText(if (points.map { it.date }.distinct().size > 1) "${if (change > 0) "+" else ""}${decimal(change)} kg w wybranym okresie · ${points.size} pomiarów" else "Jeden dzień pomiarów — jeszcze bez porównania zmiany.")
    }
    SectionTitle("Ćwiczenia w tym miesiącu")
    data.items("perExercise").forEach { item ->
        MenuRow(exerciseIcons[item.string("exercise")] ?: Icons.Outlined.FitnessCenter, item.string("displayName"),
            "${item.optInt("trainingDays")} dni treningowych · ${if (item.isNull("totalReps")) "brak pełnych danych" else "${item.optInt("totalReps")} powtórzeń"}")
        HorizontalDivider(color = Line)
    }
}
@Composable fun HistoryScreen(items: List<JSONObject>) {
    var limit by rememberSaveable { mutableIntStateOf(50) }
    SmallText("Ostatnie wpisy z konta. Zmiany planu wynikają z ukończenia całej sesji.")
    if (items.isEmpty()) Notice("Nie ma jeszcze zapisanych wyników.")
    items.take(limit).forEach { item ->
        Row(Modifier.fillMaxWidth().padding(vertical = 17.dp), verticalAlignment = Alignment.CenterVertically) {
            Icon(if (item.string("type") == "test") Icons.Outlined.TrackChanges else Icons.Outlined.FitnessCenter, null, Modifier.size(22.dp))
            Column(Modifier.weight(1f).padding(horizontal = 13.dp)) {
                Text(item.string("displayName"), fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
                SmallText("${dateLabel(item.string("event_date"))} · ${if (item.string("type") == "test") "Test MAX" else if (item.string("type") == "skipped") "Pominięty" else "Trening"}")
            }
            Text(if (item.string("type") == "test") "${item.optInt("measured_reps")} powt." else item.numbers("sets").joinToString(" / "), fontSize = 12.sp, fontWeight = FontWeight.Medium, modifier = Modifier.widthIn(max = 135.dp))
        }
        HorizontalDivider(color = Line)
    }
    if (items.size > limit) TextButton(onClick = { limit += 50 }) { Text("Pokaż starsze wpisy (${items.size - limit})", color = Accent) }
}
@Composable fun ProfileScreen(data: AppData, onWeight: () -> Unit, onResults: () -> Unit, onAccess: () -> Unit, onLogout: () -> Unit, onSettings: () -> Unit = {}) {
    val profile = data.profile
    val name = profile.string("displayName").ifBlank { profile.string("username", "Twój profil") }
    Row(Modifier.padding(top = 8.dp, bottom = 22.dp), verticalAlignment = Alignment.CenterVertically) {
        Avatar(name, 74)
        Column(Modifier.padding(start = 18.dp)) {
            Text(name, fontSize = 21.sp, fontWeight = FontWeight.Bold)
            SmallText("@${profile.string("username", "training")}", Modifier.padding(top = 4.dp))
        }
    }
    Row(Modifier.fillMaxWidth().padding(bottom = 24.dp), horizontalArrangement = Arrangement.SpaceAround) {
        Metric(data.progress.sumOf { it.items("points").size }.toString(), "testów MAX")
        Metric(profile.obj("latest").optJSONObject("weight_kg")?.let { decimal(it.optDouble("value")) } ?: "—", "kg")
        Metric(if (profile.isNull("age")) "—" else profile.optInt("age").toString(), "lat")
    }
    NativeButton("Dodaj pomiar wagi", onClick = onWeight)
    SectionTitle("Twoje konto")
    MenuRow(Icons.Outlined.Settings, "Ustawienia", "Wygląd i powiadomienia", onSettings)
    HorizontalDivider(color = Line)
    MenuRow(Icons.Outlined.Insights, "Wyniki i analityka", "Testy MAX, historia i tempo zmian", onResults)
    HorizontalDivider(color = Line)
    MenuRow(Icons.Outlined.Straighten, "Pomiary", profile.obj("latest").optJSONObject("height_cm")?.let { "Wzrost ${decimal(it.optDouble("value"))} cm" } ?: "Wagę zapiszesz przyciskiem powyżej")
    HorizontalDivider(color = Line)
    MenuRow(Icons.Outlined.CloudDone, "Połączenie z serwerem", "Mobilne API · dotknij, aby odświeżyć", onAccess)
    HorizontalDivider(color = Line)
    MenuRow(Icons.Outlined.Logout, "Wyloguj się", onClick = onLogout)
    SmallText("Training ${BuildConfig.VERSION_NAME} · natywny Android\nTe same dane co w przeglądarce", Modifier.padding(top = 22.dp))
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable fun WeightSheet(profile: JSONObject, pending: JSONObject?, busy: Boolean, error: String,
    conflict: Boolean, onResolve: () -> Unit, onClose: () -> Unit, onSave: (Double) -> Unit) {
    var input by rememberSaveable { mutableStateOf(pending?.optDouble("weight_kg")?.let { decimal(it) } ?: "") }
    val value = input.replace(',', '.').toDoubleOrNull()
    val valid = value != null && value in 10.0..500.0 && kotlin.math.abs(value * 10 - kotlin.math.round(value * 10)) < .000001
    ModalBottomSheet(onDismissRequest = { if (!busy) onClose() }, containerColor = MaterialTheme.colorScheme.surface) {
        Column(Modifier.padding(horizontal = 22.dp).padding(bottom = 28.dp).imePadding(), verticalArrangement = Arrangement.spacedBy(16.dp)) {
            Text("Zapisz wagę", fontSize = 23.sp, fontWeight = FontWeight.Bold)
            SmallText("${dateLabel(profile.string("today", today().toString()))} · jeden pomiar na dzień")
            OutlinedTextField(input, onValueChange = { if (pending == null) input = it }, label = { Text("Waga w kg") }, singleLine = true,
                modifier = Modifier.fillMaxWidth(), keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal), enabled = !busy && pending == null,
                shape = RoundedCornerShape(10.dp))
            if (pending != null) SmallText("Oczekujący pomiar jest zachowany. Ponów ten sam zapis, aby uniknąć duplikatu.")
            if (error.isNotBlank()) Notice(error, true)
            NativeButton(if (busy) "Zapisywanie…" else if (pending != null) "Ponów zapis pomiaru" else "Zapisz pomiar", !busy && (valid || pending != null)) { onSave(value ?: pending!!.getDouble("weight_kg")) }
            if (conflict) OutlinedButton(onClick = onResolve, enabled = !busy, modifier = Modifier.fillMaxWidth()) {
                Text("Zachowaj kopię lokalną i wczytaj serwer")
            }
        }
    }
}
