package pl.trainingapp.demo

import android.Manifest
import android.app.Application
import android.app.NotificationManager
import android.content.Context
import androidx.work.Configuration
import androidx.work.WorkInfo
import androidx.work.WorkManager
import androidx.work.testing.WorkManagerTestInitHelper
import kotlinx.coroutines.test.runTest
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.time.ZonedDateTime
import java.util.concurrent.Executor

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class PreferencesAndRemindersTest {
    private lateinit var context: Application
    @Before fun init() {
        context = RuntimeEnvironment.getApplication()
        context.getSharedPreferences("app-settings", Context.MODE_PRIVATE).edit().clear().commit()
        context.getSharedPreferences("reminder-delivery", Context.MODE_PRIVATE).edit().clear().commit()
    }
    private fun permit() { shadowOf(context).grantPermissions(Manifest.permission.POST_NOTIFICATIONS) }
    private fun dashboard(completed: Boolean = false, active: Boolean = false, items: Boolean = true) = json("date" to "2026-06-30",
        "completedToday" to completed, "activeSession" to if (active) json("id" to 1) else null,
        "today" to if (items) listOf(json("exercise" to "pushups")).array() else emptyList<JSONObject>().array())
    @Test fun lightAndOptInNotificationsAreTheDefaultsAndPreferencesSurviveReload() {
        assertEquals(AppPreferences(), Preferences.read(context))
        val chosen = AppPreferences(dark = true, reminders = true, hour = 20, minute = 35)
        Preferences.save(context, chosen)
        assertEquals(chosen, Preferences.read(context))
        Preferences.save(context, chosen.copy(reminders = false))
        assertFalse(Preferences.read(context).reminders)
    }
    @Test fun invalidHourCannotReplaceWorkingSettings() {
        Preferences.save(context, AppPreferences(hour = 20))
        assertThrows(IllegalArgumentException::class.java) { Preferences.save(context, AppPreferences(hour = 24)) }
        assertEquals(20, Preferences.read(context).hour)
    }
    @Test fun nextReminderUsesLocalClockAndRollsToTheNextDayAfterTheChosenTime() {
        val now = ZonedDateTime.parse("2026-06-30T17:30:00+02:00[Europe/Warsaw]")
        assertEquals("2026-06-30T18:00+02:00[Europe/Warsaw]", ReminderRules.nextTime(now, AppPreferences()).toString())
        assertEquals("2026-07-01T18:00+02:00[Europe/Warsaw]", ReminderRules.nextTime(now.plusHours(1), AppPreferences()).toString())
        val winter = ZonedDateTime.parse("2026-10-24T20:00:00+02:00[Europe/Warsaw]")
        assertEquals(18, ReminderRules.nextTime(winter, AppPreferences()).hour)
        assertEquals(3600, ReminderRules.nextTime(winter, AppPreferences()).offset.totalSeconds)
    }
    @Test fun completedRestingActiveAndMissingPlansDoNotCreateReminders() {
        assertTrue(ReminderRules.available(dashboard()))
        assertFalse(ReminderRules.available(dashboard(completed = true)))
        assertFalse(ReminderRules.available(dashboard(active = true)))
        assertFalse(ReminderRules.available(dashboard(items = false)))
        assertFalse(ReminderRules.available(JSONObject()))
    }
    @Test fun permissionDenialDoesNotPostNotification() {
        shadowOf(context).denyPermissions(Manifest.permission.POST_NOTIFICATIONS)
        assertFalse(TrainingNotifications.show(context, test = true))
        assertEquals(0, context.getSystemService(NotificationManager::class.java).activeNotifications.size)
    }
    @Test fun currentPlanIsReadAndOnlyOneReminderIsPostedForTheSameDay() = runTest {
        permit(); Preferences.save(context, AppPreferences(reminders = true))
        val store = MemoryStorage().apply { write("token", "synthetic-token") }
        var calls = 0
        val api = object : TrainingService {
            override suspend fun request(path: String, payload: JSONObject?, authenticated: Boolean): JSONObject {
                assertEquals("/api/dashboard", path); assertNull(payload); calls++
                return dashboard()
            }
        }
        assertTrue(ReminderDelivery.checkAndNotify(context, api, store))
        assertFalse(ReminderDelivery.checkAndNotify(context, api, store))
        assertEquals(2, calls)
        val notification = context.getSystemService(NotificationManager::class.java).activeNotifications.single().notification
        assertEquals("Twój trening czeka", notification.extras.getString("android.title"))
        assertEquals(TrainingNotifications.CHANNEL, notification.channelId)
        assertEquals(android.app.Notification.VISIBILITY_PRIVATE, notification.visibility)
        assertNotNull(notification.contentIntent)
    }
    @Test fun logoutOrDisabledPreferencesDuringTheReadPreventsNotification() = runTest {
        permit(); Preferences.save(context, AppPreferences(reminders = true))
        val store = MemoryStorage().apply { write("token", "synthetic-token") }
        val api = object : TrainingService {
            override suspend fun request(path: String, payload: JSONObject?, authenticated: Boolean): JSONObject {
                store.write("token", null)
                return dashboard()
            }
        }
        assertFalse(ReminderDelivery.checkAndNotify(context, api, store))
        assertEquals(0, context.getSystemService(NotificationManager::class.java).activeNotifications.size)
    }
    @Test fun scheduleTimeCanBeReplacedAndDisablingCancelsPendingWork() {
        WorkManagerTestInitHelper.initializeTestWorkManager(context, Configuration.Builder().setExecutor(Executor { it.run() }).build())
        val manager = WorkManager.getInstance(context)
        ReminderScheduler.schedule(context, AppPreferences(reminders = true, hour = 18))
        val first = manager.getWorkInfosForUniqueWork(ReminderScheduler.WORK).get().single { it.state == WorkInfo.State.ENQUEUED }
        ReminderScheduler.schedule(context, AppPreferences(reminders = true, hour = 20))
        val changed = manager.getWorkInfosForUniqueWork(ReminderScheduler.WORK).get()
        assertNotEquals(first.id, changed.single { it.state == WorkInfo.State.ENQUEUED }.id)
        ReminderScheduler.cancel(context)
        assertFalse(manager.getWorkInfosForUniqueWork(ReminderScheduler.WORK).get().any { it.state == WorkInfo.State.ENQUEUED || it.state == WorkInfo.State.RUNNING })
    }
}
