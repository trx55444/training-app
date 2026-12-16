package pl.trainingapp.demo

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.work.*
import kotlinx.coroutines.CancellationException
import org.json.JSONObject
import java.time.Duration
import java.time.ZonedDateTime
import java.util.concurrent.TimeUnit

object ReminderRules {
    fun nextTime(now: ZonedDateTime, settings: AppPreferences): ZonedDateTime {
        var next = now.withHour(settings.hour).withMinute(settings.minute).withSecond(0).withNano(0)
        if (!next.isAfter(now)) next = next.plusDays(1)
        return next
    }
    fun available(dashboard: JSONObject): Boolean = dashboard.has("date") &&
        dashboard.items("today").isNotEmpty() && !dashboard.optBoolean("completedToday") && dashboard.optJSONObject("activeSession") == null
}

object TrainingNotifications {
    const val CHANNEL = "training-reminders"
    const val NOTIFICATION = 1001
    const val OPEN_TRAINING = "pl.trainingapp.training.OPEN_TRAINING"
    fun allowed(context: Context): Boolean {
        if (Build.VERSION.SDK_INT >= 33 && ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return false
        return NotificationManagerCompat.from(context).areNotificationsEnabled() &&
            context.getSystemService(NotificationManager::class.java).getNotificationChannel(CHANNEL)?.importance != NotificationManager.IMPORTANCE_NONE
    }
    fun channel(context: Context) {
        context.getSystemService(NotificationManager::class.java).createNotificationChannel(
            NotificationChannel(CHANNEL, "Przypomnienia treningu", NotificationManager.IMPORTANCE_DEFAULT).apply {
                description = "Przypomnienie o dostępnych ćwiczeniach o wybranej godzinie"
                enableVibration(true)
            })
    }
    fun show(context: Context, test: Boolean = false): Boolean {
        channel(context)
        if (!allowed(context)) return false
        val intent = Intent(context, MainActivity::class.java).setAction(OPEN_TRAINING)
            .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        val open = PendingIntent.getActivity(context, 1001, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val public = NotificationCompat.Builder(context, CHANNEL).setSmallIcon(R.drawable.ic_notification)
            .setContentTitle("Training").setContentText("Przypomnienie treningu").build()
        val message = NotificationCompat.Builder(context, CHANNEL).setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(if (test) "Training · powiadomienie testowe" else "Twój trening czeka")
            .setContentText(if (test) "Powiadomienia działają. Godzinę i dźwięk zmienisz w ustawieniach." else "Masz dostępne ćwiczenia. Otwórz swój plan.")
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE).setPublicVersion(public)
            .setAutoCancel(true).setContentIntent(open).build()
        return try {
            NotificationManagerCompat.from(context).notify(if (test) 1002 else NOTIFICATION, message)
            true
        } catch (_: SecurityException) { false }
    }
    fun cancel(context: Context) { NotificationManagerCompat.from(context).cancel(NOTIFICATION) }
}

object ReminderScheduler {
    const val WORK = "training-daily-reminder"
    const val SCHEDULED_AT = "scheduled_at"
    fun schedule(context: Context, settings: AppPreferences, append: Boolean = false) {
        if (!settings.reminders) return
        val now = ZonedDateTime.now()
        val at = ReminderRules.nextTime(now, settings)
        val request = OneTimeWorkRequestBuilder<TrainingReminderWorker>()
            .setInitialDelay(Duration.between(now, at).toMillis(), TimeUnit.MILLISECONDS)
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .setInputData(workDataOf(SCHEDULED_AT to at.toInstant().toEpochMilli())).build()
        WorkManager.getInstance(context).enqueueUniqueWork(WORK,
            if (append) ExistingWorkPolicy.APPEND_OR_REPLACE else ExistingWorkPolicy.REPLACE, request)
    }
    fun cancel(context: Context) {
        WorkManager.getInstance(context).cancelUniqueWork(WORK)
        TrainingNotifications.cancel(context)
    }
}

object ReminderDelivery {
    suspend fun checkAndNotify(context: Context, service: TrainingService, vault: AppStorage): Boolean {
        if (!Preferences.read(context).reminders || !TrainingNotifications.allowed(context)) return false
        val token = vault.read("token") ?: return false
        val data = service.request("/api/dashboard")
        val day = data.string("date")
        val prefs = context.getSharedPreferences("reminder-delivery", Context.MODE_PRIVATE)
        if (!ReminderRules.available(data) || prefs.getString("last_day", null) == day ||
            !Preferences.read(context).reminders || vault.read("token") != token) return false
        if (!TrainingNotifications.show(context)) return false
        prefs.edit().putString("last_day", day).commit()
        return true
    }
}

/** Read the CURRENT dashboard before notifying. No predictions or cached plan
 * are treated as a due workout. No writes are made to the training API.
 */
class TrainingReminderWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val context = applicationContext
        val settings = Preferences.read(context)
        if (!settings.reminders || !TrainingNotifications.allowed(context)) return Result.success()
        val vault = SecureVault(context)
        try {
            val token = vault.read("token") ?: return Result.success()
            val scheduled = inputData.getLong(ReminderScheduler.SCHEDULED_AT, 0)
            // Skip a stale evening reminder rather than delivering it overnight
            // after the phone has been offline or powered down.
            if (System.currentTimeMillis() - scheduled <= TimeUnit.HOURS.toMillis(3)) {
                ReminderDelivery.checkAndNotify(context, TrainingApi { token }, vault)
            }
        } catch (e: CancellationException) { throw e }
        catch (e: Exception) {
            if (e is ApiFailure && e.status == 401) return Result.success()
            if (runAttemptCount < 2) return Result.retry()
        }
        if (Preferences.read(context).reminders) ReminderScheduler.schedule(context, Preferences.read(context), append = true)
        return Result.success()
    }
}
