package pl.trainingapp.demo

import android.app.Application
import android.content.Context
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [26, 35])
class LaunchTest {
    private lateinit var context: Application
    @Before fun init() {
        context = RuntimeEnvironment.getApplication()
        context.getSharedPreferences("app-settings", Context.MODE_PRIVATE).edit().clear().commit()
    }
    @Test fun lightLaunchInstallsLogoAndCompletesActivityStartup() {
        Robolectric.buildActivity(MainActivity::class.java).use { controller ->
            val activity = controller.create().start().resume().get()
            assertNotNull(activity.window.decorView)
            assertNotNull(activity.getDrawable(R.drawable.ic_splash_light))
            assertFalse(Preferences.read(activity).dark)
        }
    }
    @Test fun darkLaunchRestoresTheSavedThemeWithoutResettingSettings() {
        Preferences.save(context, AppPreferences(dark = true, hour = 20, minute = 15))
        Robolectric.buildActivity(MainActivity::class.java).use { controller ->
            val activity = controller.create().start().resume().get()
            assertNotNull(activity.getDrawable(R.drawable.ic_splash_dark))
            assertEquals(AppPreferences(dark = true, hour = 20, minute = 15), Preferences.read(activity))
        }
    }
}
