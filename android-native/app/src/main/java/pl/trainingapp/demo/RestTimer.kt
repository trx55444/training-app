package pl.trainingapp.demo

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.SystemClock
import android.provider.Settings
import org.json.JSONObject
import java.util.UUID

data class RestAlarm(val id: String, val sessionId: Long, val step: Int, val wallDeadline: Long,
    val elapsedDeadline: Long, val boot: Int, val signals: Boolean, val delivered: Boolean = false) {
    fun json() = json("id" to id, "session" to sessionId, "step" to step, "wall" to wallDeadline,
        "elapsed" to elapsedDeadline, "boot" to boot, "signals" to signals, "delivered" to delivered)
}
interface RestClock { fun wall(): Long; fun elapsed(): Long; fun boot(): Int }
interface RestAlarmStore { fun read(): RestAlarm?; fun write(value: RestAlarm?) }
interface RestAlarmOutput {
    fun canSchedule(): Boolean
    fun schedule(alarm: RestAlarm)
    fun cancel(alarm: RestAlarm)
    fun clearNotification()
    fun notifyEnd(alarm: RestAlarm): Boolean
}

/** One durable timer shared by the foreground and private alarm receiver.
 * Claiming delivery and checking cancellation happen under the same lock.
 * Elapsed time keeps the duration stable across sleep and wall-clock changes.
 */
class RestTimer(private val store: RestAlarmStore, private val clock: RestClock, private val output: RestAlarmOutput) {
    companion object {
        private val lock = Any()
        const val GRACE_MS = 30_000L
        fun android(context: Context): RestTimer = RestTimer(SharedRestAlarmStore(context), AndroidRestClock(context), AndroidRestAlarmOutput(context))
    }
    fun synchronize(session: JSONObject?, enabled: Boolean): RestAlarm? = synchronized(lock) {
        val index = session?.optInt("current_step_index") ?: 0
        val deadline = session?.obj("progress")?.restDeadline() ?: 0
        val steps = session?.let(::workoutSteps).orEmpty()
        if (session == null || deadline <= 0 || index <= 0 || index >= steps.size || steps[index - 1].rest <= 0) {
            cancel(); return@synchronized null
        }
        configure(session.getLong("id"), index, deadline, enabled)
    }
    private fun configure(sessionId: Long, index: Int, deadline: Long, enabled: Boolean): RestAlarm {
        val previous = store.read()
        val same = previous?.let { it.sessionId == sessionId && it.step == index && it.wallDeadline == deadline } == true
        val base = if (same) previous!! else RestAlarm(UUID.randomUUID().toString(), sessionId, index, deadline,
            clock.elapsed() + (deadline - clock.wall()), clock.boot(), enabled)
        val alarm = base.copy(
            elapsedDeadline = if (base.boot == clock.boot()) base.elapsedDeadline else clock.elapsed() + (deadline - clock.wall()),
            boot = clock.boot(), signals = enabled,
            delivered = base.delivered || !base.signals && enabled && remaining(base) <= 0)
        // Save before cancel/schedule: an old broadcast can never claim a new rest.
        if (previous != alarm) store.write(alarm)
        if (!same) { previous?.let(output::cancel); output.clearNotification() }
        if (!enabled) output.clearNotification()
        if (!enabled || alarm.delivered) output.cancel(alarm)
        else if (output.canSchedule()) output.schedule(alarm)
        return alarm
    }
    fun restore(enabled: Boolean): RestAlarm? = synchronized(lock) {
        val alarm = store.read() ?: return@synchronized null
        configure(alarm.sessionId, alarm.step, alarm.wallDeadline, enabled)
    }
    fun current(): RestAlarm? = synchronized(lock) { store.read() }
    private fun remaining(alarm: RestAlarm): Long = if (alarm.boot == clock.boot()) alarm.elapsedDeadline - clock.elapsed() else alarm.wallDeadline - clock.wall()
    fun remainingMillis(sessionId: Long, step: Int, deadline: Long): Long = synchronized(lock) {
        val alarm = store.read()
        if (deadline <= 0) return@synchronized 0
        (if (alarm != null && alarm.sessionId == sessionId && alarm.step == step && alarm.wallDeadline == deadline)
            remaining(alarm) else deadline - clock.wall()).coerceAtLeast(0)
    }
    fun deliver(id: String, enabled: Boolean): Boolean = synchronized(lock) {
        val alarm = store.read() ?: return@synchronized false
        if (alarm.id != id || alarm.delivered) return@synchronized false
        val left = remaining(alarm)
        if (left > 0) return@synchronized false
        // Mark before notifying so a process restart or concurrent foreground
        // callback cannot repeat a cue. Expired cues are consumed silently.
        store.write(alarm.copy(delivered = true))
        output.cancel(alarm)
        if (!enabled || !alarm.signals || left < -GRACE_MS) return@synchronized false
        output.notifyEnd(alarm)
    }
    fun cancel() = synchronized(lock) {
        val alarm = store.read()
        store.write(null)
        alarm?.let(output::cancel)
        output.clearNotification()
    }
}

class SharedRestAlarmStore(context: Context) : RestAlarmStore {
    private val prefs = context.getSharedPreferences("rest-timer", Context.MODE_PRIVATE)
    override fun read(): RestAlarm? {
        val raw = prefs.getString("alarm", null) ?: return null
        return runCatching {
            val v = JSONObject(raw)
            RestAlarm(v.getString("id"), v.getLong("session"), v.getInt("step"), v.getLong("wall"),
                v.getLong("elapsed"), v.getInt("boot"), v.getBoolean("signals"), v.optBoolean("delivered"))
        }.getOrNull()
    }
    override fun write(value: RestAlarm?) {
        check(prefs.edit().putString("alarm", value?.json()?.toString()).commit()) { "Nie udało się zapisać alarmu przerwy." }
    }
}
class AndroidRestClock(private val context: Context) : RestClock {
    override fun wall() = System.currentTimeMillis()
    override fun elapsed() = SystemClock.elapsedRealtime()
    override fun boot() = Settings.Global.getInt(context.contentResolver, Settings.Global.BOOT_COUNT, 0)
}
class AndroidRestAlarmOutput(private val context: Context) : RestAlarmOutput {
    companion object {
        const val FIRE = "pl.trainingapp.training.REST_FINISHED"
        const val ID = "rest_alarm_id"
        fun canSchedule(context: Context) = Build.VERSION.SDK_INT < 31 || context.getSystemService(AlarmManager::class.java).canScheduleExactAlarms()
        fun intent(context: Context, alarm: RestAlarm) = Intent(context, RestAlarmReceiver::class.java)
            .setAction(FIRE).setData(Uri.parse("training-rest://alarm/${alarm.id}")).putExtra(ID, alarm.id)
    }
    private val manager get() = context.getSystemService(AlarmManager::class.java)
    private fun pending(alarm: RestAlarm, flags: Int) = PendingIntent.getBroadcast(context, 2001, intent(context, alarm), flags or PendingIntent.FLAG_IMMUTABLE)
    override fun canSchedule() = canSchedule(context)
    override fun schedule(alarm: RestAlarm) {
        if (!canSchedule()) return
        try { manager.setExactAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, alarm.elapsedDeadline, pending(alarm, PendingIntent.FLAG_UPDATE_CURRENT)) }
        catch (_: SecurityException) { /* Permission can be revoked between check and scheduling. Foreground still works. */ }
    }
    override fun cancel(alarm: RestAlarm) { pending(alarm, PendingIntent.FLAG_NO_CREATE)?.let { manager.cancel(it); it.cancel() } }
    override fun clearNotification() = RestSignals.clear(context)
    override fun notifyEnd(alarm: RestAlarm) = RestSignals.show(context, alarm.sessionId)
}

class RestAlarmReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        try {
            val timer = RestTimer.android(context)
            val enabled = Preferences.read(context).restAlerts
            if (intent.action == AndroidRestAlarmOutput.FIRE) {
                val id = intent.getStringExtra(AndroidRestAlarmOutput.ID) ?: return
                timer.deliver(id, enabled)
            } else if (intent.action in listOf(Intent.ACTION_BOOT_COMPLETED, Intent.ACTION_MY_PACKAGE_REPLACED, AlarmManager.ACTION_SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED)) {
                val alarm = timer.restore(enabled) ?: return
                timer.deliver(alarm.id, enabled)
            }
        } catch (_: Exception) {
            // A storage error must not crash the receiver or cause repeated cues.
            android.util.Log.w("TrainingRest", "Nie udało się obsłużyć alarmu przerwy.")
        }
    }
}
