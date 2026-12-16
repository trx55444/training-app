package pl.trainingapp.demo

import android.app.Application
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.*
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.io.IOException

@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class TrainingModelTest {
    private lateinit var storage: MemoryStorage
    private lateinit var service: FakeService
    private val dispatcher = StandardTestDispatcher()
    @Before fun setup() {
        Dispatchers.setMain(dispatcher)
        storage = MemoryStorage(); service = FakeService()
        storage.write("username", "test-user"); storage.write("token", "synthetic-token")
    }
    @After fun cleanup() { Dispatchers.resetMain() }
    private fun model(): TrainingModel = TrainingModel(RuntimeEnvironment.getApplication(), storage, service, false)
    private suspend fun started(model: TrainingModel) { model.startWorkout(); dispatcher.scheduler.advanceUntilIdle() }

    @Test fun lostReplyReusesDurableRequestAndRevisionAfterProcessRecreation() = runTest(dispatcher) {
        val first = model(); started(first)
        service.failProgress = IOException("offline")
        first.recordSet(8, true); advanceUntilIdle()
        val original = service.requests.last().second!!.toString()
        assertNotNull(first.pending)
        val restarted = model()
        service.failProgress = null
        restarted.retryWorkout(); advanceUntilIdle()
        assertEquals(original, service.requests.last().second!!.toString())
        assertNull(restarted.pending); assertEquals(1, restarted.session!!.optInt("revision"))
    }
    @Test fun failedLocalWriteNeverSendsOrAdvancesTheSeries() = runTest(dispatcher) {
        val model = model(); started(model)
        storage.fail = true
        val requests = service.requests.size
        model.recordSet(8, true); advanceUntilIdle()
        assertEquals(requests, service.requests.size); assertEquals(0, model.session!!.optInt("current_step_index"))
        assertTrue(model.error.isNotBlank())
    }
    @Test fun conflictKeepsLocalResultsAndNeverAutomaticallyOverwritesServer() = runTest(dispatcher) {
        val model = model(); started(model)
        service.failProgress = ApiFailure(409, "conflict")
        model.recordSet(8, true); advanceUntilIdle()
        assertTrue(model.conflict); assertNotNull(model.pending)
        val count = service.requests.size
        model.retryWorkout(); advanceUntilIdle(); assertEquals(count, service.requests.size)
        model.loadServerWorkout(); advanceUntilIdle()
        assertNull(model.pending); assertFalse(model.conflict)
        assertTrue(storage.values.keys.any { it.startsWith("archived-workout:") })
    }
    @Test fun completionLostReplyDoesNotCreateAnotherSessionOrRequest() = runTest(dispatcher) {
        val model = model(); started(model)
        model.recordSet(8, true); advanceUntilIdle()
        service.failComplete = IOException("reply lost")
        model.finishWorkout(); advanceUntilIdle()
        val id = model.pending!!.obj("body").string("request_id")
        val restart = model(); service.failComplete = null
        restart.retryWorkout(); advanceUntilIdle()
        assertNull(restart.session); assertNull(restart.pending)
        val completions = service.requests.filter { it.first.endsWith("/complete") }
        assertEquals(2, completions.size); assertTrue(completions.all { it.second!!.string("request_id") == id })
        assertEquals(1, service.requests.count { it.first.endsWith("/start") })
    }
    @Test fun expiredAccountKeepsAnUnsentWorkoutForRelogin() = runTest(dispatcher) {
        val model = model(); started(model)
        service.failProgress = ApiFailure(401, "expired")
        model.recordSet(8, true); advanceUntilIdle()
        assertFalse(model.logged); assertNotNull(model.pending)
        assertTrue(storage.values.containsKey("workout:test-user"))
        assertFalse(storage.values.containsKey("token"))
    }
    @Test fun blockedMobileApiDoesNotDiscardTheAppAccountOrPendingRequest() = runTest(dispatcher) {
        val model = model(); started(model)
        service.failProgress = MobileApiUnavailable()
        model.recordSet(8, true); advanceUntilIdle()
        assertTrue(model.logged); assertTrue(model.error.isNotBlank()); assertNotNull(model.pending)
        val id = model.pending!!.obj("body").string("request_id")
        service.failProgress = null; model.retryWorkout(); advanceUntilIdle()
        assertNull(model.pending)
        assertEquals(id, service.requests.last().second!!.string("request_id"))
    }
    @Test fun weightUpdatePreservesExistingHeightWaistAndRevision() = runTest(dispatcher) {
        val model = model(); model.refresh(); advanceUntilIdle()
        model.saveWeight(70.5); advanceUntilIdle()
        val body = service.requests.first { it.first.endsWith("/measurements") }.second!!
        assertEquals(7, body.getInt("id")); assertEquals(3, body.getInt("revision"))
        assertEquals(175.0, body.getDouble("height_cm"), .001); assertEquals(80.0, body.getDouble("waist_cm"), .001)
        assertEquals("test note", body.getString("note"))
    }
    @Test fun weightLostReplyIsRestoredWithTheSameRequestIdAndValue() = runTest(dispatcher) {
        val model = model(); model.refresh(); advanceUntilIdle()
        service.failWeight = IOException("lost")
        model.saveWeight(70.5); advanceUntilIdle()
        val expected = model.measurementPending!!.toString()
        val restart = model(); service.failWeight = null
        restart.saveWeight(99.9); advanceUntilIdle()
        assertEquals(expected, service.requests.last().second!!.toString()); assertNull(restart.measurementPending)
    }
    @Test fun logoutIsBlockedWhileAWorkoutNeedsSynchronization() = runTest(dispatcher) {
        val model = model(); started(model)
        model.logout(); advanceUntilIdle()
        assertTrue(model.logged); assertFalse(service.requests.any { it.first.endsWith("/logout") })
    }
    @Test fun draftSurvivesProcessRestartIncludingAnEmptyInput() = runTest(dispatcher) {
        val model = model(); started(model); model.saveDraft("12")
        assertEquals("12", model().session!!.obj("progress").string("nativeDraft"))
        model.saveDraft("")
        assertTrue(model().session!!.obj("progress").has("nativeDraft"))
        assertEquals("", model().session!!.obj("progress").string("nativeDraft"))
    }
    @Test fun returningFromBackgroundRetriesTheSameUnsentSeries() = runTest(dispatcher) {
        val model = model(); started(model)
        service.failProgress = IOException("offline")
        model.recordSet(8, true); advanceUntilIdle()
        val id = model.pending!!.obj("body").string("request_id")
        service.failProgress = null; model.resumed(); advanceUntilIdle()
        assertNull(model.pending); assertEquals(id, service.requests.last { it.first == "/api/workout-session/progress" }.second!!.string("request_id"))
    }
    @Test fun measurementConflictCanLoadServerWithoutDiscardingLocalCopy() = runTest(dispatcher) {
        val model = model(); model.refresh(); advanceUntilIdle()
        service.failWeight = ApiFailure(409, "measurement changed")
        model.saveWeight(70.5); advanceUntilIdle()
        assertTrue(model.measurementConflict); assertNotNull(model.measurementPending)
        model.loadServerMeasurement(); advanceUntilIdle()
        assertNull(model.measurementPending); assertFalse(model.measurementConflict)
        assertTrue(storage.values.keys.any { it.startsWith("archived-measurement:") })
    }
    @Test fun seriesIsDurableBeforeAlarmAndSkippingCancelsWithoutErasingTheResult() = runTest(dispatcher) {
        service.session.obj("payload").items().first().put("sets", JSONArray(listOf(8, 8)))
        val store = MemoryRestStore(); val clock = FakeRestClock(); val output = FakeRestOutput()
        output.beforeSchedule = {
            val saved = JSONObject(storage.values.getValue("workout:test-user")).obj("session")
            assertEquals(1, saved.getInt("current_step_index"))
            assertEquals(8, saved.obj("progress").obj("done").obj("0").getInt("value"))
        }
        val timer = RestTimer(store, clock, output)
        val model = TrainingModel(RuntimeEnvironment.getApplication(), storage, service, false, timer)
        started(model); model.recordSet(8, true); advanceUntilIdle()
        val alarm = store.value!!; assertTrue(alarm.elapsedDeadline > clock.elapsed)
        // Reopening retains the same monotonic deadline instead of starting 60s again.
        clock.advance(10_000)
        TrainingModel(RuntimeEnvironment.getApplication(), storage, service, false, timer)
        assertEquals(alarm.elapsedDeadline, store.value!!.elapsedDeadline)
        model.skipRest()
        assertNull(store.value); assertTrue(output.cancelled.any { it.id == alarm.id })
        assertEquals(8, model.session!!.obj("progress").obj("done").obj("0").getInt("value"))
        model.recordSet(8, true); advanceUntilIdle(); model.finishWorkout(); advanceUntilIdle()
        assertNull(store.value); assertNull(model.session)
    }
    @Test fun alarmStorageFailureDoesNotPreventSavingSeries() = runTest(dispatcher) {
        service.session.obj("payload").items().first().put("sets", JSONArray(listOf(8, 8)))
        val store = MemoryRestStore()
        val model = TrainingModel(RuntimeEnvironment.getApplication(), storage, service, false,
            RestTimer(store, FakeRestClock(), FakeRestOutput()))
        started(model); store.fail = true
        model.recordSet(8, true); advanceUntilIdle()
        assertNull(model.pending); assertEquals(1, model.session!!.getInt("current_step_index"))
        assertTrue(service.requests.any { it.first.endsWith("/progress") })
        assertTrue(model.restAlarmError.isNotBlank())
    }
    @Test fun conflictedSessionCancelsTheCueUntilResolved() = runTest(dispatcher) {
        service.session.obj("payload").items().first().put("sets", JSONArray(listOf(8, 8)))
        val store = MemoryRestStore(); val output = FakeRestOutput()
        val model = TrainingModel(RuntimeEnvironment.getApplication(), storage, service, false,
            RestTimer(store, FakeRestClock(), output))
        started(model); service.failProgress = ApiFailure(409, "conflict")
        model.recordSet(8, true); advanceUntilIdle()
        assertTrue(model.conflict); assertFalse(store.value!!.signals)
        assertTrue(output.cancelled.isNotEmpty())
    }
    @Test fun notificationOnlyResumesMatchingSessionAndNeverStartsANewWorkout() = runTest(dispatcher) {
        val model = model()
        model.resumeSavedWorkout(999); advanceUntilIdle()
        assertFalse(model.workoutVisible)
        model.resumeSavedWorkout(123); advanceUntilIdle()
        assertTrue(model.workoutVisible); assertEquals(123L, model.session!!.getLong("id"))
        assertTrue(service.requests.all { it.first.endsWith("/current") && it.second == null })
    }
    @Test fun completedInBrowserClearsLocalSessionEvenWhenWorkoutScreenWasStillOpen() = runTest(dispatcher) {
        val model = model(); started(model)
        assertTrue(model.workoutVisible)
        service.currentSession = null; service.completed = true
        model.resumed(); advanceUntilIdle()
        assertNull(model.session); assertFalse(model.workoutVisible)
        assertNull(storage.read("workout:test-user"))
        assertTrue(model.data.dashboard.optBoolean("completedToday"))
        assertNull(model.data.dashboard.optJSONObject("activeSession"))
        assertNull(model().session)
        assertEquals(1, service.requests.count { it.first.endsWith("/start") })
        assertTrue(storage.values.keys.any { it.startsWith("archived-workout:") })
    }
    @Test fun staleResumeButtonChecksServerWithoutCreatingANewSession() = runTest(dispatcher) {
        val model = model(); started(model); model.leaveWorkout()
        service.currentSession = null; service.completed = true
        model.startWorkout(); advanceUntilIdle()
        assertNull(model.session); assertFalse(model.workoutVisible)
        assertTrue(model.data.dashboard.optBoolean("completedToday"))
        assertEquals(1, service.requests.count { it.first.endsWith("/start") })
    }
    @Test fun browserProgressReplacesAcknowledgedCacheAndReadsIsoRestDeadline() = runTest(dispatcher) {
        service.session.obj("payload").items().first().put("sets", JSONArray(listOf(8, 8, 8)))
        val model = model(); started(model); model.recordSet(8, true); advanceUntilIdle()
        val rest = java.time.Instant.ofEpochMilli(System.currentTimeMillis() + 60_000).toString()
        val remote = service.currentSession!!.copyJson()
        remote.obj("progress").obj("done").put("1", json("exercise" to "pushups", "kind" to "set", "value" to 9, "success" to true))
        remote.put("revision", 2).put("current_step_index", 2)
        remote.obj("progress").put("restUntil", rest)
        service.currentSession = remote
        model.refresh(); advanceUntilIdle()
        assertEquals(2, model.session!!.getInt("current_step_index"))
        assertEquals(9, model.session!!.obj("progress").obj("done").obj("1").getInt("value"))
        assertTrue(model.restRemainingMillis(model.session!!) in 1..60_000)
        assertEquals(2, model().session!!.getInt("revision"))
    }
    @Test fun unchangedRevisionKeepsLocalInputAndSkippedRest() = runTest(dispatcher) {
        service.session.obj("payload").items().first().put("sets", JSONArray(listOf(8, 8)))
        val model = model(); started(model); model.recordSet(8, true); advanceUntilIdle()
        model.skipRest(); model.saveDraft("")
        model.refresh(); advanceUntilIdle()
        assertTrue(model.session!!.obj("progress").has("nativeDraft"))
        assertEquals("", model.session!!.obj("progress").string("nativeDraft"))
        assertEquals(0L, model.restRemainingMillis(model.session!!))
        assertEquals(1, model.session!!.getInt("current_step_index"))
    }
    @Test fun refreshNeverDiscardsUnsentSeriesEvenIfBrowserCompletedTheSession() = runTest(dispatcher) {
        val model = model(); started(model); service.failProgress = IOException("offline")
        model.recordSet(8, true); advanceUntilIdle()
        val saved = storage.read("workout:test-user")
        val request = model.pending!!.toString()
        service.currentSession = null; service.completed = true
        model.refresh(); advanceUntilIdle()
        assertEquals(saved, storage.read("workout:test-user"))
        assertEquals(request, model.pending!!.toString())
        assertNotNull(model.session)
    }
    @Test fun failedReadKeepsOfflineSessionAndAllowsOpeningItWithErrorVisible() = runTest(dispatcher) {
        val model = model(); started(model); model.saveDraft("12"); model.leaveWorkout()
        val saved = storage.read("workout:test-user")
        service.failCurrent = IOException("offline")
        model.startWorkout(); advanceUntilIdle()
        assertTrue(model.logged); assertTrue(model.workoutVisible)
        assertEquals(saved, storage.read("workout:test-user"))
        assertTrue(model.error.isNotBlank())
    }
    @Test fun malformedCurrentReplyCannotBeMistakenForCompletedSession() = runTest(dispatcher) {
        val api = object : TrainingService {
            override suspend fun request(path: String, payload: JSONObject?, authenticated: Boolean): JSONObject =
                if (path.endsWith("/current")) JSONObject() else service.request(path, payload, authenticated)
        }
        val model = TrainingModel(RuntimeEnvironment.getApplication(), storage, api, false)
        started(model); val saved = storage.read("workout:test-user")
        model.refresh(); advanceUntilIdle()
        assertNotNull(model.session); assertEquals(saved, storage.read("workout:test-user"))
        assertTrue(model.error.isNotBlank())
    }
    @Test fun archiveFailureKeepsTheOriginalLocalCacheAndAlarm() = runTest(dispatcher) {
        val model = model(); started(model)
        val saved = storage.read("workout:test-user")
        service.currentSession = null; storage.fail = true
        model.refresh(); advanceUntilIdle()
        assertEquals(saved, storage.read("workout:test-user"))
        assertNotNull(model.session); assertTrue(model.error.isNotBlank())
    }
    @Test fun aNewerSessionFromAnotherDeviceReplacesOldCacheWithoutOpeningIt() = runTest(dispatcher) {
        val model = model(); started(model); model.saveDraft("12")
        service.currentSession = service.session.copyJson().put("id", 456)
        model.resumed(); advanceUntilIdle()
        assertEquals(456L, model.session!!.getLong("id")); assertFalse(model.workoutVisible)
        val archived = storage.values.filterKeys { it.startsWith("archived-workout:") }.values.single()
        assertEquals("12", JSONObject(archived).obj("session").obj("progress").string("nativeDraft"))
    }
    @Test fun returningDuringAnInflightRequestChecksAgainWhenItFinishes() = runTest(dispatcher) {
        val gate = CompletableDeferred<Unit>(); var reads = 0
        val api = object : TrainingService {
            override suspend fun request(path: String, payload: JSONObject?, authenticated: Boolean): JSONObject {
                if (path.endsWith("/current") && ++reads == 1) {
                    val old = service.currentSession!!.copyJson()
                    gate.await()
                    return json("session" to old)
                }
                return service.request(path, payload, authenticated)
            }
        }
        val model = TrainingModel(RuntimeEnvironment.getApplication(), storage, api, false)
        started(model); model.refresh(); runCurrent(); assertTrue(model.busy)
        service.currentSession = null; service.completed = true
        model.resumed(); gate.complete(Unit); advanceUntilIdle()
        assertTrue(reads >= 2); assertNull(model.session); assertFalse(model.busy)
    }
    @Test fun clearingRemotelyCompletedSessionAlsoCancelsRestAlarm() = runTest(dispatcher) {
        service.session.obj("payload").items().first().put("sets", JSONArray(listOf(8, 8)))
        val alarmStore = MemoryRestStore(); val output = FakeRestOutput()
        val model = TrainingModel(RuntimeEnvironment.getApplication(), storage, service, false,
            RestTimer(alarmStore, FakeRestClock(), output))
        started(model); model.recordSet(8, true); advanceUntilIdle()
        val alarm = alarmStore.value!!
        val body = service.requests.first { it.first.endsWith("/progress") }.second!!
        assertTrue(body.obj("progress").get("restUntil") is String)
        service.currentSession = null; service.completed = true
        model.refresh(); advanceUntilIdle()
        assertNull(alarmStore.value); assertTrue(output.cancelled.any { it.id == alarm.id })
    }
}

class MemoryStorage : AppStorage {
    val values = mutableMapOf<String, String>()
    var fail = false
    override fun read(name: String) = values[name]
    override fun write(name: String, value: String?) {
        check(!fail) { "storage full" }
        if (value == null) values.remove(name) else values[name] = value
    }
}
class FakeService : TrainingService {
    val requests = mutableListOf<Pair<String, JSONObject?>>()
    var failProgress: Exception? = null
    var failComplete: Exception? = null
    var failWeight: Exception? = null
    val session = json("id" to 123, "revision" to 0, "current_step_index" to 0,
        "progress" to json("done" to JSONObject()),
        "payload" to json("items" to listOf(json("exercise" to "pushups", "displayName" to "Pompki", "sets" to JSONArray(listOf(8)), "restSeconds" to 60)).array()))
    var currentSession: JSONObject? = session
    var failCurrent: Exception? = null
    var completed = false
    override suspend fun request(path: String, payload: JSONObject?, authenticated: Boolean): JSONObject {
        requests += path to payload?.copyJson()
        when {
            path.endsWith("/start") -> { currentSession = currentSession ?: session.copyJson(); return json("session" to currentSession!!.copyJson()) }
            path.endsWith("/current") -> { failCurrent?.let { throw it }; return json("session" to currentSession?.copyJson()) }
            path.endsWith("/progress") && payload != null -> {
                failProgress?.let { throw it }
                val revision = payload.optInt("expected_revision") + 1
                currentSession = (currentSession ?: session).copyJson().put("revision", revision)
                    .put("current_step_index", payload.getInt("current_step_index")).put("progress", payload.obj("progress").copyJson())
                return json("ok" to true, "revision" to revision)
            }
            path.endsWith("/complete") -> { failComplete?.let { throw it }; currentSession = null; completed = true; return json("ok" to true) }
            path.endsWith("/measurements") -> { failWeight?.let { throw it }; return JSONObject() }
            path == "/api/profile" -> return json("today" to today().toString(), "measurements" to listOf(json("id" to 7, "revision" to 3, "measured_on" to today().toString(), "weight_kg" to 70.0, "height_cm" to 175.0, "waist_cm" to 80.0, "note" to "test note")).array())
            path == "/api/dashboard" -> return json("date" to today().toString(), "today" to JSONArray(), "completedToday" to completed, "activeSession" to currentSession?.copyJson())
            else -> return JSONObject()
        }
    }
}
