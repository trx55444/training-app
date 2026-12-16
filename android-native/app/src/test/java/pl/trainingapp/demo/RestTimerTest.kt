package pl.trainingapp.demo

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class MemoryRestStore : RestAlarmStore {
    var value: RestAlarm? = null
    var fail = false
    override fun read() = value
    override fun write(value: RestAlarm?) { check(!fail) { "storage full" }; this.value = value }
}
class FakeRestClock : RestClock {
    var wall = System.currentTimeMillis()
    var elapsed = 10_000L
    var boot = 1
    override fun wall() = wall
    override fun elapsed() = elapsed
    override fun boot() = boot
    fun advance(ms: Long) { wall += ms; elapsed += ms }
}
class FakeRestOutput : RestAlarmOutput {
    var permission = true
    val scheduled = mutableListOf<RestAlarm>()
    val cancelled = mutableListOf<RestAlarm>()
    val delivered = mutableListOf<RestAlarm>()
    var beforeSchedule: (() -> Unit)? = null
    override fun canSchedule() = permission
    override fun schedule(alarm: RestAlarm) { beforeSchedule?.invoke(); scheduled += alarm }
    override fun cancel(alarm: RestAlarm) { cancelled += alarm }
    override fun clearNotification() { }
    override fun notifyEnd(alarm: RestAlarm): Boolean { delivered += alarm; return true }
}
fun restingSession(deadline: Long): JSONObject = json("id" to 123, "current_step_index" to 1,
    "progress" to json("restUntil" to deadline),
    "payload" to json("items" to listOf(json("exercise" to "pushups", "sets" to org.json.JSONArray(listOf(8, 8)), "restSeconds" to 60)).array()))

class RestTimerTest {
    private val store = MemoryRestStore()
    private val clock = FakeRestClock()
    private val output = FakeRestOutput()
    private val timer = RestTimer(store, clock, output)
    private fun start(enabled: Boolean = true) = timer.synchronize(restingSession(clock.wall + 60_000), enabled)!!

    @Test fun alarmIsDurableBeforeSchedulingAndUsesElapsedTime() {
        output.beforeSchedule = { assertNotNull(store.value) }
        val alarm = start()
        assertEquals(70_000L, alarm.elapsedDeadline)
        assertEquals(alarm, output.scheduled.single())
        clock.wall += 3_600_000
        assertEquals(60_000L, timer.remainingMillis(123, 1, alarm.wallDeadline))
        clock.advance(60_000)
        assertTrue(timer.deliver(alarm.id, true))
    }
    @Test fun receiverAndForegroundClaimTheSameAlarmOnlyOnceAcrossRecreation() {
        val alarm = start(); clock.advance(60_000)
        val recreated = RestTimer(store, clock, output)
        assertTrue(recreated.deliver(alarm.id, true))
        assertFalse(timer.deliver(alarm.id, true))
        assertEquals(1, output.delivered.size)
        timer.restore(true)
        assertTrue(store.value!!.delivered)
    }
    @Test fun skipCancelsAndAnOldBroadcastCannotCompleteAnotherRest() {
        val first = start(); timer.synchronize(restingSession(0), true)
        assertNull(store.value); assertTrue(output.cancelled.any { it.id == first.id })
        clock.advance(1_000); val second = start(); clock.advance(60_000)
        assertFalse(timer.deliver(first.id, true)); assertTrue(timer.deliver(second.id, true))
        assertEquals(second.id, output.delivered.single().id)
    }
    @Test fun disabledCueCanBeEnabledBeforeDeadlineButNeverRetroactively() {
        val alarm = start(false)
        assertTrue(output.scheduled.isEmpty())
        timer.restore(true); assertEquals(alarm.id, output.scheduled.single().id)
        timer.restore(false); clock.advance(60_000); timer.restore(true)
        assertTrue(store.value!!.delivered)
        assertFalse(timer.deliver(alarm.id, true)); assertTrue(output.delivered.isEmpty())
    }
    @Test fun turningOffEvenAfterBroadcastWasQueuedSuppressesIt() {
        val alarm = start(); clock.advance(60_000)
        timer.restore(false)
        assertFalse(timer.deliver(alarm.id, false)); assertTrue(output.delivered.isEmpty())
    }
    @Test fun futureRestIsRestoredAfterBootAndVeryLateCuesAreSilent() {
        val alarm = start(); clock.advance(20_000); clock.boot++; clock.elapsed = 500
        val restored = timer.restore(true)!!
        assertEquals(40_500L, restored.elapsedDeadline)
        clock.advance(71_000)
        assertFalse(timer.deliver(alarm.id, true)); assertTrue(store.value!!.delivered)
        assertTrue(output.delivered.isEmpty())
    }
    @Test fun absentExactAlarmPermissionStillAllowsForegroundCue() {
        output.permission = false
        val alarm = start(); assertTrue(output.scheduled.isEmpty())
        assertFalse(timer.deliver(alarm.id, true))
        clock.advance(60_000); assertTrue(timer.deliver(alarm.id, true))
    }
    @Test fun failureToPersistNeverSchedulesOrRings() {
        store.fail = true
        assertThrows(IllegalStateException::class.java) { start() }
        assertTrue(output.scheduled.isEmpty())
        store.fail = false; val alarm = start(); clock.advance(60_000); store.fail = true
        assertThrows(IllegalStateException::class.java) { timer.deliver(alarm.id, true) }
        assertTrue(output.delivered.isEmpty())
    }
    @Test fun finalSeriesAndCompletedSessionHaveNoAlarm() {
        val alarm = start()
        assertNull(timer.synchronize(restingSession(alarm.wallDeadline).put("current_step_index", 2), true))
        assertNull(store.value); assertTrue(output.delivered.isEmpty())
        assertNull(timer.synchronize(null, true))
    }
    @Test fun delayedSyncDoesNotLoseCueWhenActivityIsInBackground() {
        val alarm = start(); clock.advance(60_000)
        // A server ACK may arrive at the deadline while no activity is resumed.
        timer.restore(true)
        assertEquals(alarm.id, output.scheduled.last().id)
        assertTrue(timer.deliver(alarm.id, true))
    }
    @Test fun zeroLengthRestBetweenStepsDoesNotRing() {
        val session = restingSession(clock.wall)
        session.obj("payload").items().first().put("restSeconds", 0)
        assertNull(timer.synchronize(session, true))
        assertTrue(output.scheduled.isEmpty())
    }
}
