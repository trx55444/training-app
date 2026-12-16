package pl.trainingapp.demo

import android.graphics.Bitmap
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.text.font.FontWeight
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File
import java.time.YearMonth

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w393dp-h851dp-mdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class ScreensTest {
    @get:Rule val ui = createAndroidComposeRule<ComponentActivity>()
    private val fixture = screenFixture()
    private fun screen(destination: Destination, dark: Boolean = false) {
        ui.setContent {
            TrainingTheme(dark) {
                var tab by remember { mutableStateOf(destination) }
                Scaffold(topBar = { Text(if (tab == Destination.Today) "training" else tab.label, Modifier.padding(20.dp), fontSize = if (tab == Destination.Today) 27.sp else 23.sp, fontWeight = FontWeight.Bold) },
                    bottomBar = { BottomBar(tab) { tab = it } }) { padding ->
                    Column(Modifier.fillMaxSize().padding(padding).verticalScroll(rememberScrollState()).padding(horizontal = 20.dp).padding(bottom = 24.dp)) {
                        when (tab) {
                            Destination.Today -> TodayScreen(fixture, false, false, {}, { tab = Destination.Plan }, {})
                            Destination.Plan -> PlanScreen(fixture.plan, false) { tab = Destination.Today }
                            Destination.Results -> ResultsScreen(fixture, YearMonth.of(2026, 6), false, {})
                            Destination.Profile -> ProfileScreen(fixture, {}, { tab = Destination.Results }, {}, {})
                        }
                    }
                }
            }
        }
    }
    private fun capture(name: String, dialog: Boolean = false) {
        val directory = File(System.getProperty("training.screenshots")!!).apply { mkdirs() }
        ui.runOnIdle {
            val view = if (dialog) org.robolectric.shadows.ShadowDialog.getLatestDialog().window!!.decorView else ui.activity.window.decorView
            val image = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
            view.draw(android.graphics.Canvas(image))
            File(directory, "$name.png").outputStream().use { image.compress(Bitmap.CompressFormat.PNG, 100, it) }
        }
    }
    @Test fun todayHasRealSessionActionAndBottomNavigationWorks() {
        screen(Destination.Today)
        ui.onNodeWithText("Rozpocznij trening").assertExists()
        capture("today")
        ui.onNodeWithContentDescription("Plan").performMouseInput { enter(); moveTo(center) }
        capture("navigation-hover-light")
        ui.onNodeWithContentDescription("Plan").performMouseInput { exit() }
        ui.onNodeWithContentDescription("Plan").performClick()
        ui.onNodeWithContentDescription("Plan").assertIsSelected()
        ui.onNodeWithContentDescription("Dzisiaj").assertIsNotSelected()
        capture("navigation-plan-active")
        ui.onNodeWithContentDescription("Profil").performClick()
        ui.onNodeWithText("Konto treningowe").assertExists()
        ui.onNodeWithText("Połączenie z serwerem").assertExists()
        capture("profile")
    }
    @Test fun planClearlySeparatesRestFromAvailableExercises() {
        screen(Destination.Plan)
        ui.onNodeWithText("Odpoczynek · Podciąganie").assertExists()
        ui.onNodeWithText("Dostępne ćwiczenia").assertExists()
        capture("plan")
    }
    @Test fun progressShowsOnlyTheProgramGoalAndNeverInventsIntermediateTargets() {
        screen(Destination.Results)
        ui.onAllNodesWithText("Najbliższy próg", substring = true).assertCountEquals(0)
        ui.onAllNodesWithText("Cel programu: 100 powtórzeń").onFirst().assertExists()
        capture("progress")
        ui.onNodeWithText("Pompki").performClick()
        ui.onNodeWithText("Historia testów MAX").assertExists()
        capture("exercise-detail")
    }
    @Test fun darkThemeIncludesNavigationChartsAndProfile() {
        screen(Destination.Today, dark = true)
        capture("today-dark")
        ui.onNodeWithContentDescription("Wyniki").performClick()
        capture("progress-dark")
        ui.onNodeWithText("Analityka").performClick()
        capture("analytics-dark")
        ui.onNodeWithContentDescription("Profil").performClick()
        ui.onNodeWithContentDescription("Profil").assertIsSelected()
        capture("profile-dark")
    }
    @Test fun settingsSwitchThemeImmediatelyAndSaveTheChosenTime() {
        ui.setContent {
            var settings by remember { mutableStateOf(AppPreferences()) }
            TrainingTheme(settings.dark) {
                Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(20.dp)) {
                    SettingsScreen(settings) { settings = it }
                }
            }
        }
        ui.onNodeWithText("Ciemny").performClick()
        capture("settings-dark")
        ui.onNodeWithText("Godzina przypomnienia").performScrollTo().performClick()
        ui.onNodeWithText("Zapisz").performClick()
        ui.onNodeWithText("18:00").assertExists()
        ui.onNodeWithText("Jasny").performScrollTo().performClick()
        capture("settings-light")
    }
    @Test fun analyticsUsesMonthlyDataAndHasWeightChart() {
        screen(Destination.Results)
        ui.onNodeWithText("Analityka").performClick()
        ui.onNodeWithText("Zmiana wagi").assertExists()
        ui.onNodeWithText("Regularność").assertExists()
        capture("analytics")
    }
    @Test fun workoutRecordsTheEditedActualCountAndCompletesOnlyOnConfirmation() {
        val storage = MemoryStorage().apply { write("username", "test-user"); write("token", "synthetic-token") }
        val service = FakeService()
        lateinit var model: TrainingModel
        ui.runOnUiThread {
            model = TrainingModel(ui.activity.application, storage, service, false)
            model.startWorkout()
        }
        ui.setContent { TrainingTheme { if (model.session != null) WorkoutScreen(model) else Text("Sesja zapisana") } }
        ui.onNodeWithText("Wykonane powtórzenia").assertExists()
        capture("workout")
        ui.onNodeWithText("Wykonane powtórzenia").performTextReplacement("5")
        ui.onNodeWithText("Zapisz serię").performClick()
        ui.onNodeWithText("Zakończ trening").assertExists()
        ui.runOnIdle {
            org.junit.Assert.assertFalse(service.requests.any { it.first.endsWith("/complete") })
            val saved = service.requests.first { it.first.endsWith("/progress") }.second!!.obj("progress").obj("done").obj("0")
            org.junit.Assert.assertEquals(5, saved.getInt("value"))
            org.junit.Assert.assertFalse(saved.getBoolean("success"))
        }
        capture("workout-finish")
        ui.onNodeWithText("Zakończ trening").performClick()
        ui.onNodeWithText("Sesja zapisana").assertExists()
    }
    @Test fun restSettingsAreAvailableDuringWorkoutWithoutLosingTheCountdown() {
        val storage = MemoryStorage().apply {
            write("username", "test-user"); write("token", "synthetic-token")
            write("workout:test-user", json("session" to restingSession(System.currentTimeMillis() + 60_000)).toString())
        }
        org.robolectric.Shadows.shadowOf(ui.activity.application).denyPermissions(android.Manifest.permission.POST_NOTIFICATIONS)
        org.robolectric.shadows.ShadowAlarmManager.setCanScheduleExactAlarms(false)
        lateinit var model: TrainingModel
        ui.runOnUiThread { model = TrainingModel(ui.activity.application, storage, FakeService(), false) }
        ui.setContent { TrainingTheme(dark = true) { WorkoutScreen(model) } }
        ui.onNodeWithText("Odpoczynek").assertExists()
        ui.onNodeWithText("Włącz sygnał w tle").performClick()
        ui.onNodeWithText("Zezwól na sygnał").assertExists()
        ui.onNodeWithText("Zezwól na alarm w tle").assertExists()
        capture("workout-rest-permissions-dark", dialog = true)
        ui.onNodeWithContentDescription("Sygnał końca przerwy").performClick()
        ui.runOnIdle { org.junit.Assert.assertFalse(Preferences.read(ui.activity).restAlerts) }
        ui.onNodeWithText("Wróć do treningu").performClick()
        ui.onNodeWithText("Sygnał końca przerwy wyłączony").assertExists()
        ui.onNodeWithText("Pomiń resztę przerwy").performClick()
        ui.onNodeWithText("Zapisz serię").assertExists()
        capture("workout-rest-skipped-dark")
    }
    @Test fun browserCompletionRemovesResumeAndShowsCompletedDay() {
        val storage = MemoryStorage().apply { write("username", "test-user"); write("token", "synthetic-token") }
        val service = FakeService()
        lateinit var model: TrainingModel
        ui.runOnUiThread {
            model = TrainingModel(ui.activity.application, storage, service, false)
            model.startWorkout(); model.leaveWorkout()
        }
        ui.setContent { TrainingTheme { TrainingRoot(model) } }
        ui.onNodeWithText("Wznów trening").assertExists()
        ui.runOnIdle {
            service.currentSession = null; service.completed = true
            model.resumed()
        }
        ui.onNodeWithText("Na dziś zrobione.").assertExists()
        ui.onAllNodesWithText("Wznów trening").assertCountEquals(0)
        ui.onAllNodesWithText("Rozpocznij trening").assertCountEquals(0)
        capture("today-completed-in-browser")
    }
}

fun screenFixture(): AppData {
    val exercises = listOf("pushups" to "Pompki", "pullups" to "Podciąganie", "squats" to "Przysiady", "abs" to "Brzuszki")
    val plan = exercises.mapIndexed { i, (id, name) -> json("exercise" to id, "displayName" to name, "status" to if (i == 1) "rest" else "ready", "cycle" to "21–25", "dayIndex" to 2, "cycleDays" to 6, "nextAvailableOn" to "2026-07-02", "pendingTest" to (i == 1), "restSeconds" to 90, "sets" to JSONArray(listOf(12, 14, 11, 11, 16))) }
    val progress = exercises.map { (id, name) -> json("exercise" to id, "displayName" to name, "goal" to 100,
        "points" to (0..4).map { i -> json("date" to java.time.LocalDate.of(2026, 6, 30).minusDays((4 - i) * 14L).toString(), "value" to (20 + 2 * i), "id" to i) }.array()) }
    return AppData(dashboard = json("date" to "2026-06-30", "today" to listOf(plan[0], plan[3]).array()), plan = plan, progress = progress,
        profile = json("displayName" to "Konto treningowe", "username" to "sport", "age" to 27,
            "latest" to json("weight_kg" to json("value" to 72.4, "date" to "2026-06-30"), "height_cm" to json("value" to 176.0))),
        analytics = json("range" to json("start" to "2026-06-01", "end" to "2026-06-30"), "workoutDays" to 12, "testDays" to 3, "activeDays" to 15,
            "calendarDays" to (1..30).map { day -> json("date" to "2026-06-${day.toString().padStart(2, '0')}", "workout" to (day % 2 == 0)) }.array(),
            "weight" to json("points" to listOf(1 to 73.1, 8 to 72.8, 15 to 73.0, 22 to 72.6, 30 to 72.4).map { (day, value) -> json("date" to "2026-06-${day.toString().padStart(2, '0')}", "value" to value) }.array()), "perExercise" to plan))
}
