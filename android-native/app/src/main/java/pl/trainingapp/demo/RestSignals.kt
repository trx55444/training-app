package pl.trainingapp.demo

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat

object RestSignals {
    const val CHANNEL = "rest-finished"
    const val NOTIFICATION = 2001
    const val OPEN_WORKOUT = "pl.trainingapp.training.OPEN_WORKOUT"
    const val SESSION_ID = "rest_session_id"
    fun channel(context: Context) {
        val audio = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build()
        context.getSystemService(NotificationManager::class.java).createNotificationChannel(
            NotificationChannel(CHANNEL, "Koniec przerwy", NotificationManager.IMPORTANCE_HIGH).apply {
                description = "Krótki sygnał i wibracja po zakończeniu przerwy między seriami"
                setSound(Uri.parse("android.resource://${context.packageName}/raw/rest_end"), audio)
                enableVibration(true)
                vibrationPattern = longArrayOf(0, 180, 90, 180)
                lockscreenVisibility = NotificationCompat.VISIBILITY_PRIVATE
            })
    }
    fun allowed(context: Context): Boolean {
        if (Build.VERSION.SDK_INT >= 33 && ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return false
        return NotificationManagerCompat.from(context).areNotificationsEnabled() &&
            context.getSystemService(NotificationManager::class.java).getNotificationChannel(CHANNEL)?.importance != NotificationManager.IMPORTANCE_NONE
    }
    fun show(context: Context, sessionId: Long, test: Boolean = false): Boolean {
        channel(context)
        if (!allowed(context)) return false
        val intent = Intent(context, MainActivity::class.java).setAction(OPEN_WORKOUT).putExtra(SESSION_ID, sessionId)
            .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        val open = PendingIntent.getActivity(context, if (test) 2002 else 2001, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val public = NotificationCompat.Builder(context, CHANNEL).setSmallIcon(R.drawable.ic_notification)
            .setContentTitle("Training").setContentText("Przerwa zakończona").build()
        val notification = NotificationCompat.Builder(context, CHANNEL).setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(if (test) "Test sygnału przerwy" else "Przerwa zakończona")
            .setContentText(if (test) "Tak zabrzmi koniec przerwy między seriami." else "Możesz przejść do następnej serii. Dotknij, aby wrócić do treningu.")
            .setCategory(NotificationCompat.CATEGORY_ALARM).setPublicVersion(public).setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setContentIntent(open).setAutoCancel(true).setOnlyAlertOnce(true).build()
        return try {
            if (test) NotificationManagerCompat.from(context).cancel(2002)
            NotificationManagerCompat.from(context).notify(if (test) 2002 else NOTIFICATION, notification)
            true
        } catch (_: SecurityException) { false }
    }
    fun clear(context: Context) = NotificationManagerCompat.from(context).cancel(NOTIFICATION)
    fun openChannelSettings(context: Context) {
        channel(context)
        val action = if (NotificationManagerCompat.from(context).areNotificationsEnabled())
            Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_CHANNEL_ID, CHANNEL)
        else Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
        context.startActivity(action.putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName))
    }
}
