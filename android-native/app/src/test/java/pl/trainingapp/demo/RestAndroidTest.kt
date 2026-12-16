package pl.trainingapp.demo

import android.Manifest
import android.app.AlarmManager
import android.app.Application
import android.app.Notification
import android.app.NotificationManager
import android.content.ComponentName
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.os.Build
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowAlarmManager

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [26, 35])
class RestAndroidTest {
    private lateinit var context: Application
    private lateinit var manager: AlarmManager
    @Before fun init() {
        context = RuntimeEnvironment.getApplication()
        manager = context.getSystemService(AlarmManager::class.java)
        context.getSharedPreferences("rest-timer", Context.MODE_PRIVATE).edit().clear().commit()
        Preferences.save(context, AppPreferences())
        shadowOf(context).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        ShadowAlarmManager.setCanScheduleExactAlarms(true)
    }
    @Test fun alarmUsesImmutablePrivateBroadcastAndCanBeCancelled() {
        val timer = RestTimer.android(context)
        val alarm = timer.synchronize(restingSession(System.currentTimeMillis() + 60_000), true)!!
        val scheduled = shadowOf(manager).scheduledAlarms.single()
        assertEquals(AlarmManager.ELAPSED_REALTIME_WAKEUP, scheduled.type)
        assertEquals(alarm.elapsedDeadline, scheduled.triggerAtMs)
        assertEquals(0L, scheduled.windowLengthMs)
        assertTrue(scheduled.isAllowWhileIdle)
        val pending = shadowOf(scheduled.operation)
        assertTrue(pending.isImmutable); assertTrue(pending.isBroadcast)
        assertEquals(RestAlarmReceiver::class.java.name, pending.savedIntent.component!!.className)
        assertEquals(alarm.id, pending.savedIntent.getStringExtra(AndroidRestAlarmOutput.ID))
        @Suppress("DEPRECATION") val receiver = context.packageManager.getReceiverInfo(ComponentName(context, RestAlarmReceiver::class.java), 0)
        assertFalse(receiver.exported)
        timer.cancel()
        assertTrue(shadowOf(manager).scheduledAlarms.isEmpty())
        assertNull(SharedRestAlarmStore(context).read())
    }
    @Test fun revokedPermissionSkipsSystemAlarmAndGrantRestoresIt() {
        if (Build.VERSION.SDK_INT < 31) return
        ShadowAlarmManager.setCanScheduleExactAlarms(false)
        val timer = RestTimer.android(context)
        timer.synchronize(restingSession(System.currentTimeMillis() + 60_000), true)
        assertTrue(shadowOf(manager).scheduledAlarms.isEmpty())
        ShadowAlarmManager.setCanScheduleExactAlarms(true)
        RestAlarmReceiver().onReceive(context, android.content.Intent(AlarmManager.ACTION_SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED))
        assertEquals(1, shadowOf(manager).scheduledAlarms.size)
    }
    @Test fun receiverConsumesOnlyTheMatchingCueAndTapTargetsExistingSession() {
        val store = SharedRestAlarmStore(context)
        val clock = AndroidRestClock(context)
        val alarm = RestAlarm("synthetic-rest", 123, 1, clock.wall() - 10, clock.elapsed() - 10, clock.boot(), true)
        store.write(alarm)
        val receiver = RestAlarmReceiver()
        receiver.onReceive(context, AndroidRestAlarmOutput.intent(context, alarm.copy(id = "stale")))
        val notifications = context.getSystemService(NotificationManager::class.java)
        assertTrue(notifications.activeNotifications.isEmpty())
        receiver.onReceive(context, AndroidRestAlarmOutput.intent(context, alarm))
        val notification = notifications.activeNotifications.single().notification
        assertEquals(RestSignals.CHANNEL, notification.channelId)
        assertEquals(Notification.VISIBILITY_PRIVATE, notification.visibility)
        val tap = shadowOf(notification.contentIntent)
        assertTrue(tap.isImmutable)
        assertEquals(RestSignals.OPEN_WORKOUT, tap.savedIntent.action)
        assertEquals(123L, tap.savedIntent.getLongExtra(RestSignals.SESSION_ID, 0))
        notifications.cancel(RestSignals.NOTIFICATION)
        // A second receiver invocation cannot ring or repost after dismissal.
        receiver.onReceive(context, AndroidRestAlarmOutput.intent(context, alarm))
        assertTrue(notifications.activeNotifications.isEmpty())
    }
    @Test fun soundAndVibrationHaveAnIndependentAlarmChannel() {
        RestSignals.channel(context)
        val channel = context.getSystemService(NotificationManager::class.java).getNotificationChannel(RestSignals.CHANNEL)
        assertNotEquals(TrainingNotifications.CHANNEL, channel.id)
        assertEquals("android.resource://${context.packageName}/raw/rest_end", channel.sound.toString())
        assertEquals(AudioAttributes.USAGE_ALARM, channel.audioAttributes.usage)
        assertTrue(channel.shouldVibrate())
        assertArrayEquals(longArrayOf(0, 180, 90, 180), channel.vibrationPattern)
        assertTrue(context.resources.openRawResource(R.raw.rest_end).use { it.available() > 0 })
    }
    @Test fun blockedNotificationAndDisabledSettingCannotPost() {
        val clock = AndroidRestClock(context)
        val alarm = RestAlarm("synthetic-rest", 123, 1, clock.wall() - 10, clock.elapsed() - 10, clock.boot(), true)
        Preferences.save(context, AppPreferences(restAlerts = false))
        assertFalse(Preferences.read(context).restAlerts)
        SharedRestAlarmStore(context).write(alarm)
        RestAlarmReceiver().onReceive(context, AndroidRestAlarmOutput.intent(context, alarm))
        assertTrue(context.getSystemService(NotificationManager::class.java).activeNotifications.isEmpty())
        if (Build.VERSION.SDK_INT >= 33) {
            shadowOf(context).denyPermissions(Manifest.permission.POST_NOTIFICATIONS)
            assertFalse(RestSignals.show(context, 123))
        }
    }
}
