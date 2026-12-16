package pl.trainingapp.demo

import android.app.UiModeManager
import android.content.Context
import android.os.Build

data class AppPreferences(val dark: Boolean = false, val reminders: Boolean = false, val hour: Int = 18, val minute: Int = 0, val restAlerts: Boolean = true)

object Preferences {
    private fun prefs(context: Context) = context.getSharedPreferences("app-settings", Context.MODE_PRIVATE)
    fun read(context: Context): AppPreferences {
        val p = prefs(context)
        return AppPreferences(p.getBoolean("dark", false), p.getBoolean("reminders", false),
            p.getInt("hour", 18).coerceIn(0, 23), p.getInt("minute", 0).coerceIn(0, 59), p.getBoolean("rest-alerts", true))
    }
    fun save(context: Context, settings: AppPreferences) {
        require(settings.hour in 0..23 && settings.minute in 0..59)
        check(prefs(context).edit().putBoolean("dark", settings.dark).putBoolean("reminders", settings.reminders)
            .putInt("hour", settings.hour).putInt("minute", settings.minute).putBoolean("rest-alerts", settings.restAlerts).commit()) { "Nie udało się zapisać ustawień." }
    }
    fun applyAppearance(context: Context, dark: Boolean) {
        if (Build.VERSION.SDK_INT >= 31) context.getSystemService(UiModeManager::class.java)
            .setApplicationNightMode(if (dark) UiModeManager.MODE_NIGHT_YES else UiModeManager.MODE_NIGHT_NO)
    }
}
