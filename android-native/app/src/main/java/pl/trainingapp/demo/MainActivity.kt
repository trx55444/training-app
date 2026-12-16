package pl.trainingapp.demo

import android.graphics.Color as AndroidColor
import android.os.Bundle
import android.content.Intent
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen

class MainActivity : ComponentActivity() {
    private var openToday by mutableIntStateOf(0)
    private var openWorkout by mutableStateOf<Pair<String, Long>?>(null)
    private fun consumeNotification(intent: Intent) {
        when (intent.action) {
            TrainingNotifications.OPEN_TRAINING -> openToday++
            RestSignals.OPEN_WORKOUT -> {
                val id = intent.getLongExtra(RestSignals.SESSION_ID, 0)
                if (id > 0) openWorkout = java.util.UUID.randomUUID().toString() to id else openToday++
            }
        }
        intent.action = null
    }
    override fun onCreate(savedInstanceState: Bundle?) {
        val settings = Preferences.read(this)
        Preferences.applyAppearance(this, settings.dark)
        setTheme(if (settings.dark) R.style.Theme_Training_Starting_Dark else R.style.Theme_Training_Starting_Light)
        installSplashScreen()
        super.onCreate(savedInstanceState)
        savedInstanceState?.getString("workout-request")?.let { openWorkout = it to savedInstanceState.getLong("workout-session") }
        consumeNotification(intent)
        setContent {
            val model: TrainingModel = viewModel()
            val dark = model.preferences.dark
            SideEffect {
                val color = if (dark) AndroidColor.rgb(17, 17, 17) else AndroidColor.WHITE
                enableEdgeToEdge(statusBarStyle = if (dark) SystemBarStyle.dark(color) else SystemBarStyle.light(color, color),
                    navigationBarStyle = if (dark) SystemBarStyle.dark(color) else SystemBarStyle.light(color, color))
                Preferences.applyAppearance(this, dark)
            }
            TrainingTheme(dark) { TrainingRoot(model, openToday, openWorkout) }
        }
    }
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        consumeNotification(intent)
    }
    override fun onSaveInstanceState(outState: Bundle) {
        openWorkout?.let { outState.putString("workout-request", it.first); outState.putLong("workout-session", it.second) }
        super.onSaveInstanceState(outState)
    }
}

@Composable fun TrainingRoot(model: TrainingModel, openToday: Int = 0, openWorkout: Pair<String, Long>? = null) {
    LifecycleResumeEffect(model.logged) {
        model.resumed()
        onPauseOrDispose { model.paused() }
    }
    var destination by rememberSaveable { mutableStateOf(Destination.Today) }
    var settingsOpen by rememberSaveable { mutableStateOf(false) }
    var weight by rememberSaveable { mutableStateOf(false) }
    var profileMenu by remember { mutableStateOf(false) }
    var weightWasPending by remember { mutableStateOf(false) }
    var consumedWorkout by rememberSaveable { mutableStateOf("") }
    LaunchedEffect(openWorkout, model.logged, model.busy) {
        if (openWorkout != null && openWorkout.first != consumedWorkout && model.logged && !model.busy) {
            consumedWorkout = openWorkout.first
            destination = Destination.Today; settingsOpen = false
            model.resumeSavedWorkout(openWorkout.second)
        }
    }
    LaunchedEffect(model.measurementPending) {
        if (model.measurementPending != null) weightWasPending = true
        else if (weightWasPending) { weight = false; weightWasPending = false }
    }
    LaunchedEffect(openToday) { if (openToday > 0) { destination = Destination.Today; settingsOpen = false } }
    BackHandler(model.logged && !model.workoutVisible && (settingsOpen || destination != Destination.Today)) {
        if (settingsOpen) settingsOpen = false else destination = Destination.Today
    }
    if (!model.logged) LoginScreen(model)
    else if (model.workoutVisible) WorkoutScreen(model)
    else Scaffold(
        contentWindowInsets = WindowInsets.safeDrawing,
        bottomBar = { Column(Modifier.navigationBarsPadding()) { BottomBar(destination) { destination = it; settingsOpen = false } } },
        topBar = {
            Row(Modifier.fillMaxWidth().statusBarsPadding().height(58.dp).padding(horizontal = 20.dp), verticalAlignment = Alignment.CenterVertically) {
                if (settingsOpen) IconButton(onClick = { settingsOpen = false }) { Icon(Icons.Outlined.ArrowBack, "Wróć do profilu") }
                Text(if (settingsOpen) "Ustawienia" else if (destination == Destination.Today) "training" else destination.label, Modifier.weight(1f), fontWeight = FontWeight.Bold, fontSize = if (destination == Destination.Today && !settingsOpen) 27.sp else 23.sp)
                if (model.busy) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp, color = Ink)
                else if (destination != Destination.Profile) IconButton(onClick = model::refresh) { Icon(Icons.Outlined.Refresh, "Odśwież dane", Modifier.size(22.dp)) }
                if (destination == Destination.Profile && !settingsOpen) Box {
                    IconButton(onClick = { profileMenu = true }) { Icon(Icons.Outlined.Menu, "Menu profilu", Modifier.size(23.dp)) }
                    DropdownMenu(profileMenu, onDismissRequest = { profileMenu = false }) {
                        DropdownMenuItem(text = { Text("Ustawienia") }, onClick = { profileMenu = false; settingsOpen = true })
                        DropdownMenuItem(text = { Text("Odśwież dane") }, onClick = { profileMenu = false; model.refresh() })
                        DropdownMenuItem(text = { Text("Wyloguj się") }, onClick = { profileMenu = false; model.logout() })
                    }
                }
            }
        }
    ) { padding ->
        Box(Modifier.fillMaxSize().padding(padding), contentAlignment = Alignment.TopCenter) {
            key(destination, settingsOpen) {
                Column(Modifier.widthIn(max = 620.dp).fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 20.dp).padding(bottom = 24.dp)) {
                    if (model.error.isNotBlank()) Notice(model.error, true, model::refresh)
                    if (model.notice.isNotBlank()) SmallText(model.notice, Modifier.padding(vertical = 8.dp))
                    if (settingsOpen) SettingsScreen(model.preferences, model::updatePreferences) else when (destination) {
                        Destination.Today -> TodayScreen(model.data, model.session != null, model.busy, model::startWorkout, { destination = Destination.Plan }, { weight = true })
                        Destination.Plan -> PlanScreen(model.data.plan, model.busy) { destination = Destination.Today }
                        Destination.Results -> ResultsScreen(model.data, model.month, model.busy, model::changeMonth)
                        Destination.Profile -> ProfileScreen(model.data, { weight = true }, { destination = Destination.Results }, model::refresh, model::logout, { settingsOpen = true })
                    }
                }
            }
        }
    }
    if (model.logged && weight && !model.workoutVisible) WeightSheet(model.data.profile, model.measurementPending, model.busy, model.error,
        conflict = model.measurementConflict, onResolve = model::loadServerMeasurement,
        onClose = { weight = false }, onSave = model::saveWeight)
}

@Composable private fun LoginScreen(model: TrainingModel) {
    var username by rememberSaveable { mutableStateOf(model.user) }
    var password by remember { mutableStateOf("") }
    Column(Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding().imePadding().verticalScroll(rememberScrollState()).padding(26.dp), verticalArrangement = Arrangement.Center) {
        Text("training", fontSize = 42.sp, fontWeight = FontWeight.Bold)
        SmallText("Twój plan. Twoje tempo.", Modifier.padding(top = 8.dp, bottom = 38.dp))
        Text("Zaloguj się", fontSize = 23.sp, fontWeight = FontWeight.Bold)
        SmallText("Korzystasz z tego samego konta i wyników co w przeglądarce.", Modifier.padding(top = 8.dp, bottom = 20.dp))
        if (model.error.isNotBlank()) Notice(model.error, true)
        OutlinedTextField(username, { username = it }, label = { Text("Login") }, modifier = Modifier.fillMaxWidth(), singleLine = true, enabled = !model.busy)
        OutlinedTextField(password, { password = it }, label = { Text("Hasło") }, modifier = Modifier.fillMaxWidth().padding(top = 12.dp), singleLine = true,
            visualTransformation = PasswordVisualTransformation(), keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password), enabled = !model.busy)
        Spacer(Modifier.height(22.dp))
        NativeButton(if (model.busy) "Logowanie…" else "Zaloguj się", !model.busy && username.isNotBlank() && password.isNotBlank()) { model.login(username, password); password = "" }
        SmallText("Połączenie z API Nodexa. Wpisz dotychczasowy login i hasło do Training.", Modifier.padding(top = 20.dp))
    }
}
