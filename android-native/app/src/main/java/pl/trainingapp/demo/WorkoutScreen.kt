package pl.trainingapp.demo

import android.app.Activity
import android.view.WindowManager
import androidx.activity.compose.BackHandler
import androidx.activity.compose.LocalActivity
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.background
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlin.math.ceil

@OptIn(ExperimentalMaterial3Api::class)
@Composable fun WorkoutScreen(model: TrainingModel) {
    val session = model.session ?: return
    val steps = workoutSteps(session)
    val index = session.optInt("current_step_index")
    val step = steps.getOrNull(index)
    val progress = session.obj("progress")
    var tick by remember { mutableIntStateOf(0) }
    var screenAwake by remember { mutableStateOf(true) }
    var alarmSettings by remember { mutableStateOf(false) }
    val activity = LocalActivity.current ?: return
    val context = LocalContext.current
    val rest = remember(session, tick) { ceil(model.restRemainingMillis(session) / 1000.0).toInt().coerceAtLeast(0) }
    val draft = progress.string("nativeDraft")
    val webDraft = progress.optJSONObject("draft")?.takeIf { it.optInt("index", -1) == index }
    val webValue = if (step?.kind == "test") "testValue" else if (step?.last == true) "maxSetValue" else ""
    val input = if (progress.has("nativeDraft")) draft else if (webDraft != null && webDraft.has(webValue)) webDraft.string(webValue)
        else if (step != null && step.kind == "set") step.target.toString() else ""
    val value = input.toIntOrNull()
    BackHandler { model.leaveWorkout() }
    DisposableEffect(screenAwake) {
        if (screenAwake) activity.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        else activity.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        onDispose { activity.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) }
    }
    LaunchedEffect(progress.restDeadline()) { while (true) { tick++; delay(500) } }
    Column(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background).statusBarsPadding().navigationBarsPadding().imePadding().padding(20.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            IconButton(onClick = model::leaveWorkout) { Icon(Icons.Outlined.ArrowBack, "Zapisz i wyjdź") }
            Text("Twój trening", Modifier.weight(1f), fontSize = 19.sp, fontWeight = FontWeight.Bold)
            IconButton(onClick = { alarmSettings = true }) { Icon(if (model.preferences.restAlerts) Icons.Outlined.NotificationsActive else Icons.Outlined.NotificationsOff, "Ustawienia sygnału przerwy") }
            IconButton(onClick = { screenAwake = !screenAwake }) { Icon(if (screenAwake) Icons.Outlined.LightMode else Icons.Outlined.Bedtime, if (screenAwake) "Wyłącz utrzymanie ekranu" else "Utrzymuj ekran włączony") }
        }
        LinearProgressIndicator(progress = { if (steps.isEmpty()) 0f else index.toFloat() / steps.size }, modifier = Modifier.fillMaxWidth().padding(vertical = 18.dp), color = Accent, trackColor = Line, gapSize = 0.dp, drawStopIndicator = {})
        SmallText("$index z ${steps.size} zapisanych serii · ${if (model.pending != null) "zapis lokalny, oczekuje na wysłanie" else "zsynchronizowano"}")
        if (model.error.isNotBlank()) Notice(model.error, true)
        if (model.restAlarmError.isNotBlank()) Notice(model.restAlarmError, true)
        if (model.conflict) {
            Spacer(Modifier.height(20.dp))
            Notice("Sesja zmieniła się na innym urządzeniu. Zachowamy kopię lokalną przed wczytaniem wersji serwera.", true)
            NativeButton("Wczytaj zapis serwera", !model.busy, model::loadServerWorkout)
        } else if (model.pending != null) {
            Spacer(Modifier.height(20.dp))
            Notice("Twoja seria jest zachowana na telefonie. Dokończ synchronizację, aby przejść dalej.")
            NativeButton(if (model.busy) "Synchronizacja…" else "Ponów wysyłanie", !model.busy, model::retryWorkout)
        }
        Column(
            Modifier.weight(1f).fillMaxWidth().padding(vertical = 16.dp)
                .background(MaterialTheme.colorScheme.surface, RoundedCornerShape(22.dp))
                .verticalScroll(rememberScrollState()).padding(18.dp),
            verticalArrangement = Arrangement.Center, horizontalAlignment = Alignment.CenterHorizontally
        ) {
            when {
                step == null -> {
                    Icon(Icons.Outlined.TaskAlt, null, Modifier.size(50.dp))
                    Text("Dobra robota.", fontSize = 30.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = 20.dp))
                    SmallText("Wszystkie serie zapisane. Zatwierdź zakończenie, aby wyniki trafiły do historii.", Modifier.padding(top = 14.dp))
                }
                rest > 0 -> {
                    Text("Odpoczynek", fontSize = 20.sp, fontWeight = FontWeight.SemiBold)
                    Text("${rest / 60}:${(rest % 60).toString().padStart(2, '0')}", fontSize = 92.sp, lineHeight = 86.sp, fontFamily = DisplayFont, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(vertical = 15.dp))
                    SmallText("Następnie: ${step.name} · seria ${step.set} z ${step.sets}")
                    if (model.preferences.restAlerts && (!RestSignals.allowed(context) || !AndroidRestAlarmOutput.canSchedule(context))) {
                        TextButton(onClick = { alarmSettings = true }) { Text("Włącz sygnał w tle") }
                    } else SmallText(if (model.preferences.restAlerts) "Sygnał końca przerwy włączony" else "Sygnał końca przerwy wyłączony", Modifier.padding(top = 12.dp))
                }
                else -> {
                    Text(step.name.uppercase(), fontSize = 34.sp, fontFamily = DisplayFont, fontWeight = FontWeight.SemiBold)
                    SmallText(if (step.kind == "test") "Test MAX · jedna seria" else "Seria ${step.set} z ${step.sets}${if (step.last) " · ostatnia, wykonaj minimum i zapisz wynik" else ""}", Modifier.padding(top = 8.dp))
                    Text(if (step.kind == "test") "MAX" else "${step.target}${if (step.last) "+" else ""}", fontSize = 96.sp, lineHeight = 90.sp, fontFamily = DisplayFont, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(vertical = 14.dp))
                    if (step.kind == "test") {
                        val reference = step.reference.optJSONObject("lastTest")
                        SmallText(reference?.let { "Ostatni test: ${it.optInt("value")} powt. · ${dateLabel(it.string("date"))}" } ?: "Zapisz rzeczywistą liczbę powtórzeń.")
                    }
                    OutlinedTextField(input, onValueChange = { if (it.length <= 4 && it.all(Char::isDigit)) model.saveDraft(it) }, label = { Text("Wykonane powtórzenia") },
                        modifier = Modifier.fillMaxWidth().padding(top = 18.dp), singleLine = true, enabled = !model.busy && model.pending == null && !model.conflict,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number))
                    if (value != null && step.kind == "set" && value < step.target) SmallText("Wynik poniżej planu: ćwiczenie zostanie zapisane jako niewykonane w całości.", Modifier.padding(top = 12.dp))
                }
            }
        }
        if (model.pending == null && !model.conflict) {
            when {
                step == null -> NativeButton(if (model.busy) "Zapisywanie…" else "Zakończ trening", !model.busy, model::finishWorkout)
                rest > 0 -> OutlinedButton(onClick = model::skipRest, enabled = !model.busy, modifier = Modifier.fillMaxWidth()) { Text("Pomiń resztę przerwy") }
                else -> NativeButton("Zapisz serię", !model.busy && value != null && (value > 0 || step.kind == "set")) { model.recordSet(value!!, step.kind == "test" || value >= step.target) }
            }
        }
        TextButton(onClick = model::leaveWorkout, modifier = Modifier.fillMaxWidth()) { Text("Zapisz i wyjdź", color = Muted) }
    }
    if (alarmSettings) ModalBottomSheet(onDismissRequest = { alarmSettings = false }) {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 24.dp).padding(bottom = 28.dp)) {
            Text("Koniec przerwy", fontSize = 22.sp, fontWeight = FontWeight.Bold)
            RestAlarmSettings(model.preferences, model::updatePreferences)
            TextButton(onClick = { alarmSettings = false }, modifier = Modifier.fillMaxWidth()) { Text("Wróć do treningu") }
        }
    }
}
