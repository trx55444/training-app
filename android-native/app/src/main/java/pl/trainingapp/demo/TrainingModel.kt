package pl.trainingapp.demo

import android.app.Application
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import org.json.JSONObject
import java.time.YearMonth
import java.util.UUID

private val ACCOUNT_TOKEN = Regex("""v1\.([0-9a-f]{32})\.[A-Za-z0-9_-]+$""")

data class AppData(val dashboard: JSONObject = JSONObject(), val plan: List<JSONObject> = emptyList(),
    val progress: List<JSONObject> = emptyList(), val profile: JSONObject = JSONObject(),
    val history: List<JSONObject> = emptyList(), val analytics: JSONObject = JSONObject(), val updated: Long = 0)

class TrainingModel @JvmOverloads constructor(app: Application, private val vault: AppStorage = SecureVault(app),
    requestService: TrainingService? = null, autoLoad: Boolean = true,
    private val restTimer: RestTimer = RestTimer.android(app)) : AndroidViewModel(app) {
    private var token: String? = null
    private var accountStorage = ""
    var preferences by mutableStateOf(Preferences.read(app)); private set
    val api = requestService ?: TrainingApi { token }
    var logged by mutableStateOf(false); private set
    var user by mutableStateOf(""); private set
    var data by mutableStateOf(AppData()); private set
    var busy by mutableStateOf(false); private set
    var error by mutableStateOf(""); private set
    var month by mutableStateOf(YearMonth.now(warsaw)); private set
    var session by mutableStateOf<JSONObject?>(null); private set
    var workoutVisible by mutableStateOf(false); private set
    var pending by mutableStateOf<JSONObject?>(null); private set
    var conflict by mutableStateOf(false); private set
    var notice by mutableStateOf(""); private set
    var measurementPending by mutableStateOf<JSONObject?>(null); private set
    var measurementConflict by mutableStateOf(false); private set
    private var starting = false
    private var foreground = false
    private var refreshOnIdle = false
    private var restJob: Job? = null
    var restAlarmError by mutableStateOf(""); private set

    init {
        try {
            token = vault.read("token")
            user = vault.read("username") ?: ""
            accountStorage = storageScope(token, user)
            logged = !token.isNullOrBlank()
            if (logged) {
                restoreWorkout()
                if (autoLoad) {
                    if (preferences.reminders) ReminderScheduler.schedule(app, preferences)
                    refresh()
                }
            }
        } catch (_: Exception) { error = "Nie można odczytać zabezpieczonego zapisu telefonu. Nie odinstalowuj aplikacji, jeśli masz niezapisany trening." }
    }

    private fun storageScope(token: String?, username: String): String =
        ACCOUNT_TOKEN.matchEntire(token.orEmpty())?.groupValues?.get(1)?.let { "account:$it" } ?: username

    private fun workoutKey() = "workout:$accountStorage"

    private fun reconcileAccountChange() {
        restJob?.cancel()
        restTimer.cancel()
    }
    private fun restoreWorkout() {
        vault.read(workoutKey())?.let {
            val stored = JSONObject(it)
            session = stored.obj("session").takeIf { s -> s.has("id") }
            pending = stored.optJSONObject("pending")
        }
        measurementPending = vault.read("measurement:$accountStorage")?.let(::JSONObject)
        reconcileRestTimer()
    }
    private fun persist(s: JSONObject?, job: JSONObject?) {
        vault.write(workoutKey(), if (s == null) null else json("session" to s, "pending" to job).toString())
    }
    private fun failure(e: Exception, workoutOperation: Boolean = false) {
        if (e is CancellationException) throw e
        when (e) {
            is MobileApiUnavailable -> { error = e.message ?: "Mobilne API nie jest dostępne." }
            is ApiFailure -> {
                if (e.status == 401) { token = null; vault.write("token", null); logged = false; workoutVisible = false; data = AppData() }
                if (e.status == 409 && pending != null && workoutOperation) { conflict = true; reconcileRestTimer() }
                error = e.message
            }
            else -> error = if (e is java.io.IOException) "Brak połączenia. Lokalny zapis pozostaje na telefonie. Spróbuj ponownie." else e.message ?: "Nie udało się wykonać operacji."
        }
    }
    fun clearError() { error = "" }
    fun updatePreferences(value: AppPreferences) {
        try {
            val previous = preferences
            Preferences.save(getApplication(), value)
            preferences = value
            reconcileRestTimer()
            if (value.reminders && logged) ReminderScheduler.schedule(getApplication(), value)
            else if (previous.reminders) ReminderScheduler.cancel(getApplication())
        } catch (e: Exception) { failure(e) }
    }
    fun resumed() {
        foreground = true
        reconcileRestTimer()
        if (!logged) return
        if (busy) { refreshOnIdle = true; return }
        refreshOnIdle = false
        if (preferences.reminders) ReminderScheduler.schedule(getApplication(), preferences)
        if (pending != null && !conflict) { refreshOnIdle = true; retryWorkout() }
        else refresh()
    }
    private fun requestFinished() {
        busy = false
        if (refreshOnIdle && foreground && logged) { refreshOnIdle = false; refresh() }
    }
    fun paused() { foreground = false; restJob?.cancel(); restJob = null }
    fun restRemainingMillis(s: JSONObject): Long = try {
        restTimer.remainingMillis(s.optLong("id"), s.optInt("current_step_index"), s.obj("progress").restDeadline())
    } catch (_: Exception) { (s.obj("progress").restDeadline() - System.currentTimeMillis()).coerceAtLeast(0) }
    private fun reconcileRestTimer() {
        restJob?.cancel(); restJob = null
        try {
            val alarm = restTimer.synchronize(session, preferences.restAlerts && !conflict)
            restAlarmError = ""
            if (foreground && alarm != null && !alarm.delivered && alarm.signals) restJob = viewModelScope.launch {
                try {
                    delay(restTimer.remainingMillis(alarm.sessionId, alarm.step, alarm.wallDeadline))
                    restTimer.deliver(alarm.id, preferences.restAlerts && !conflict)
                } catch (e: CancellationException) { throw e }
                catch (_: Exception) { restAlarmError = "Nie udało się uruchomić sygnału końca przerwy. Sprawdź ustawienia alarmu." }
            }
        } catch (_: Exception) { restAlarmError = "Nie udało się zapisać alarmu przerwy. Wynik serii jest zachowany." }
    }
    fun login(username: String, password: String) = signIn("/api/auth/login", username, password)

    fun register(username: String, password: String, confirmation: String) {
        if (password.length < 12 || password != confirmation) {
            error = "Użyj co najmniej 12 znaków i wpisz to samo hasło w obu polach."
            return
        }
        signIn("/api/auth/register", username, password)
    }

    private fun signIn(path: String, username: String, password: String) {
        if (busy) return
        busy = true; error = ""
        viewModelScope.launch {
            try {
                val name = username.trim()
                val response = api.request(path, json("username" to name, "password" to password), false)
                val value = response.getString("access_token")
                val nextAccount = storageScope(value, name)
                if (accountStorage != nextAccount) reconcileAccountChange()
                vault.write("username", name); vault.write("token", value)
                accountStorage = nextAccount; token = value; user = name; logged = true
                if (preferences.reminders) ReminderScheduler.schedule(getApplication(), preferences)
                data = AppData(); session = null; pending = null; conflict = false; measurementConflict = false; restoreWorkout()
            } catch (e: Exception) { failure(e) }
            finally { requestFinished() }
            if (logged) refresh()
        }
    }
    fun refresh() {
        if (!logged || busy) return
        busy = true; error = ""
        viewModelScope.launch {
            try {
                // Commit each successful read independently; a late failure is
                // visible and never marks previous content as freshly synced.
                data = data.copy(dashboard = api.request("/api/dashboard"))
                synchronizeWorkout()
                data = data.copy(plan = api.request("/api/plan").items())
                data = data.copy(progress = api.request("/api/progress").items())
                data = data.copy(profile = api.request("/api/profile"))
                data = data.copy(history = api.request("/api/history").items())
                data = data.copy(analytics = api.request("/api/analytics?mode=month&year=${month.year}&month=${month.monthValue}"), updated = System.currentTimeMillis())
            } catch (e: Exception) { failure(e) }
            finally { requestFinished() }
        }
    }
    /** GET is authoritative only for acknowledged local progress. Unsent
     * operations retain their original revision/request ID until resolved.
     */
    private suspend fun synchronizeWorkout(): JSONObject? {
        val response = api.request("/api/workout-session/current")
        check(response.has("session")) { "Serwer nie zwrócił stanu sesji. Zachowano lokalny zapis." }
        val remote = response.optJSONObject("session")
        check(response.isNull("session") || remote != null) { "Nieprawidłowy stan sesji. Zachowano lokalny trening." }
        if (remote != null) check(remote.optLong("id") > 0 && remote.has("revision") && remote.optJSONObject("payload") != null && remote.optJSONObject("progress") != null) {
            "Niepełny zapis sesji z serwera. Zachowano lokalny trening."
        }
        if (pending == null && !conflict) {
            val local = session
            val same = local != null && remote != null && local.getLong("id") == remote.getLong("id")
            // Same revision: keep local input and a locally skipped rest.
            // An older read must never roll back an acknowledged series.
            val changed = when {
                local == null -> remote != null
                !same -> true
                else -> remote!!.optInt("revision") > local.optInt("revision")
            }
            if (changed) {
                if (local != null) archiveWorkout()
                persist(remote, null)
                session = remote
                if (!same) workoutVisible = false
                reconcileRestTimer()
                if (local != null && !same) notice = "Poprzednia sesja nie jest już aktywna. Odświeżono trening z serwera."
                else if (local != null) notice = "Wczytano postęp treningu zapisany na innym urządzeniu."
            }
        }
        // Avoid an older dashboard snapshot keeping a completed session visible.
        data = data.copy(dashboard = data.dashboard.copyJson().put("activeSession", remote ?: JSONObject.NULL))
        return remote
    }
    private fun archiveWorkout() {
        vault.read(workoutKey())?.let {
            vault.write("archived-workout:$accountStorage:${System.currentTimeMillis()}:${UUID.randomUUID()}", it)
        }
    }
    fun changeMonth(amount: Long) {
        if (busy) return
        val next = month.plusMonths(amount)
        if (next > YearMonth.now(warsaw) || next.year < 2000) return
        month = next
        data = data.copy(analytics = JSONObject())
        refresh()
    }
    fun logout() {
        if (busy) return
        if (pending != null || session != null || data.dashboard.optJSONObject("activeSession") != null || measurementPending != null) {
            error = "Najpierw dokończ trening i zsynchronizuj oczekujące zapisy."; return
        }
        busy = true
        viewModelScope.launch {
            try {
                api.request("/api/auth/logout", JSONObject()); vault.write("token", null); token = null; logged = false; data = AppData()
                restTimer.cancel()
                if (preferences.reminders) ReminderScheduler.cancel(getApplication())
            }
            catch (e: Exception) { failure(e) }
            finally { requestFinished() }
        }
    }
    fun startWorkout() {
        if (starting || busy) return
        if (session != null && (pending != null || conflict)) { workoutVisible = true; reconcileRestTimer(); return }
        val savedId = session?.getLong("id")
        starting = true; busy = true; error = ""
        viewModelScope.launch {
            var cleared = false
            try {
                if (savedId != null) {
                    synchronizeWorkout()
                    if (session?.optLong("id") == savedId) workoutVisible = true else cleared = true
                } else {
                    val fresh = api.request("/api/workout-session/start", JSONObject()).optJSONObject("session")
                    if (fresh == null) notice = "Nie ma treningu do rozpoczęcia. Odśwież plan."
                    else { persist(fresh, null); session = fresh; workoutVisible = true; conflict = false; reconcileRestTimer() }
                }
            } catch (e: Exception) {
                failure(e)
                if (logged && savedId != null && session?.optLong("id") == savedId) workoutVisible = true
            }
            finally { starting = false; requestFinished() }
            if (cleared) refresh()
        }
    }
    fun leaveWorkout() { workoutVisible = false }
    fun skipRest() {
        val s = session?.copyJson() ?: return
        if (pending != null) return
        try { s.put("progress", s.obj("progress").copyJson().put("restUntil", JSONObject.NULL)); persist(s, null); session = s; reconcileRestTimer() }
        catch (e: Exception) { failure(e) }
    }
    fun saveDraft(value: String) {
        if (pending != null || conflict) return
        val s = session?.copyJson() ?: return
        try {
            val progress = s.obj("progress").copyJson().put("nativeDraft", value)
            s.put("progress", progress); persist(s, null); session = s
        } catch (e: Exception) { failure(e) }
    }
    fun recordSet(value: Int, success: Boolean) {
        if (busy || pending != null || conflict) return
        val s = session?.copyJson() ?: return
        val index = s.optInt("current_step_index")
        val step = workoutSteps(s).getOrNull(index) ?: return
        if (value < 0 || step.kind == "test" && value == 0) { error = "Wpisz poprawną liczbę powtórzeń."; return }
        try {
            val progress = s.obj("progress").copyJson()
            val done = progress.obj("done").copyJson().put(index.toString(), json("exercise" to step.exercise, "kind" to step.kind, "value" to value, "success" to success))
            val rest = if (step.rest > 0 && index + 1 < workoutSteps(s).size) System.currentTimeMillis() + step.rest * 1000L else 0L
            progress.put("done", done).put("currentStepIndex", index + 1)
                .put("restUntil", if (rest > 0) java.time.Instant.ofEpochMilli(rest).toString() else JSONObject.NULL)
                .put("savedAt", java.time.Instant.now().toString())
            progress.remove("nativeDraft")
            progress.remove("draft")
            s.put("progress", progress).put("current_step_index", index + 1)
            queue(s, "progress")
        } catch (e: Exception) { failure(e) }
    }
    fun finishWorkout() {
        if (busy || pending != null || conflict) return
        val s = session?.copyJson() ?: return
        if (s.optInt("current_step_index") != workoutSteps(s).size) return
        try { queue(s, "complete") } catch (e: Exception) { failure(e) }
    }
    private fun queue(s: JSONObject, kind: String) {
        val job = json("kind" to kind, "body" to json("session_id" to s.getLong("id"),
            "expected_revision" to s.optInt("revision"), "current_step_index" to s.optInt("current_step_index"),
            "request_id" to UUID.randomUUID().toString(), "progress" to s.obj("progress")))
        persist(s, job) // must finish durably before sending or advancing UI
        session = s; pending = job
        reconcileRestTimer()
        retryWorkout()
    }
    fun retryWorkout() {
        val job = pending?.copyJson() ?: return
        if (busy || conflict || !logged) return
        busy = true; error = ""
        viewModelScope.launch {
            var finished = false
            try {
                val response = api.request("/api/workout-session/${job.getString("kind")}", job.getJSONObject("body"))
                if (job.string("kind") == "complete") {
                    persist(null, null); session = null; pending = null; workoutVisible = false; finished = true
                    reconcileRestTimer()
                    notice = "Trening ukończony. Wyniki zapisane na serwerze."
                } else {
                    val s = session!!.copyJson().put("revision", response.getInt("revision"))
                    persist(s, null); session = s; pending = null
                    reconcileRestTimer()
                }
            } catch (e: Exception) { failure(e, workoutOperation = true) }
            finally { requestFinished() }
            if (finished) refresh()
        }
    }
    fun loadServerWorkout() {
        if (busy) return
        busy = true; error = ""
        viewModelScope.launch {
            var loaded = false
            try {
                val s = api.request("/api/workout-session/current").optJSONObject("session")
                // Preserve the local version for manual recovery before
                // explicitly accepting a conflicting server version.
                archiveWorkout()
                persist(s, null); session = s; pending = null; conflict = false
                data = data.copy(dashboard = data.dashboard.copyJson().put("activeSession", s ?: JSONObject.NULL))
                reconcileRestTimer()
                if (s == null) workoutVisible = false
                loaded = true
            } catch (e: Exception) { failure(e) }
            finally { requestFinished() }
            if (loaded) refresh()
        }
    }
    fun resumeSavedWorkout(expectedId: Long) {
        if (!logged || busy) return
        session?.takeIf { pending != null || conflict }?.let { saved ->
            if (saved.optLong("id") == expectedId) { workoutVisible = true; reconcileRestTimer() }
            else notice = "Powiadomienie dotyczy poprzedniej sesji."
            return
        }
        busy = true
        viewModelScope.launch {
            try {
                val current = synchronizeWorkout()
                if (current?.optLong("id") == expectedId) {
                    workoutVisible = true
                } else notice = "Ten trening nie jest już aktywny."
            } catch (e: Exception) {
                failure(e)
                if (logged && session?.optLong("id") == expectedId) workoutVisible = true
            }
            finally { requestFinished() }
        }
    }
    fun saveWeight(value: Double) {
        if (busy) return
        try {
            if (measurementPending == null) {
                val date = data.dashboard.string("date", today().toString())
                val existing = data.profile.items("measurements").find { it.string("measuredOn", it.string("measured_on")) == date }
                val draft = json("measured_on" to date, "weight_kg" to value, "request_id" to UUID.randomUUID().toString())
                if (existing != null) {
                    draft.put("id", existing.getInt("id")).put("revision", existing.optInt("revision"))
                    for ((source, target) in listOf("height_cm" to "height_cm", "waist_cm" to "waist_cm", "note" to "note")) {
                        if (!existing.isNull(source)) draft.put(target, existing.get(source))
                    }
                }
                vault.write("measurement:$accountStorage", draft.toString()); measurementPending = draft
            }
            busy = true; error = ""
            viewModelScope.launch {
                try {
                    val profile = api.request("/api/profile/measurements", measurementPending!!)
                    vault.write("measurement:$accountStorage", null); measurementPending = null; measurementConflict = false
                    data = data.copy(profile = profile); notice = "Pomiar wagi zapisany."
                } catch (e: Exception) {
                    if (e is ApiFailure && e.status == 409) measurementConflict = true
                    failure(e)
                }
                finally { requestFinished() }
            }
        } catch (e: Exception) { failure(e) }
    }
    fun loadServerMeasurement() {
        if (busy) return
        busy = true
        viewModelScope.launch {
            try {
                val profile = api.request("/api/profile")
                measurementPending?.let { vault.write("archived-measurement:$accountStorage:${System.currentTimeMillis()}", it.toString()) }
                vault.write("measurement:$accountStorage", null)
                measurementPending = null; measurementConflict = false; error = ""
                data = data.copy(profile = profile); notice = "Wczytano pomiar serwera. Lokalna kopia została zachowana."
            } catch (e: Exception) { failure(e) }
            finally { requestFinished() }
        }
    }
}
