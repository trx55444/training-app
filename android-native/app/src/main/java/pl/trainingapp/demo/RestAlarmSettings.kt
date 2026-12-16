package pl.trainingapp.demo

import android.Manifest
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.LifecycleResumeEffect

@Composable fun RestAlarmSettings(settings: AppPreferences, onChange: (AppPreferences) -> Unit) {
    val context = LocalContext.current
    var permitted by remember { mutableStateOf(RestSignals.allowed(context)) }
    var exact by remember { mutableStateOf(AndroidRestAlarmOutput.canSchedule(context)) }
    var message by remember { mutableStateOf("") }
    val current by rememberUpdatedState(settings)
    LifecycleResumeEffect(Unit) {
        permitted = RestSignals.allowed(context); exact = AndroidRestAlarmOutput.canSchedule(context)
        onPauseOrDispose { }
    }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        permitted = granted && RestSignals.allowed(context)
        if (!permitted) message = "Android blokuje sygnał. Możesz zmienić zgodę w ustawieniach powiadomień."
        onChange(current)
    }
    Row(Modifier.fillMaxWidth().padding(vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f).padding(end = 14.dp)) {
            Text("Sygnał końca przerwy", fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
            SmallText("Krótki dźwięk i wibracja między seriami.", Modifier.padding(top = 5.dp))
        }
        Switch(settings.restAlerts, { onChange(settings.copy(restAlerts = it)) },
            modifier = Modifier.semantics { contentDescription = "Sygnał końca przerwy" },
            colors = SwitchDefaults.colors(uncheckedThumbColor = Muted, uncheckedTrackColor = Soft, uncheckedBorderColor = Line,
                checkedThumbColor = MaterialTheme.colorScheme.onPrimary, checkedTrackColor = Accent, checkedBorderColor = Accent))
    }
    if (settings.restAlerts) {
        if (!permitted) {
            Notice("Włącz powiadomienia, aby Android mógł odtworzyć sygnał i wibrację.")
            OutlinedButton(onClick = {
                RestSignals.channel(context)
                if (Build.VERSION.SDK_INT >= 33 && ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)
                    permission.launch(Manifest.permission.POST_NOTIFICATIONS)
                else RestSignals.openChannelSettings(context)
            }, modifier = Modifier.fillMaxWidth()) { Text("Zezwól na sygnał") }
        }
        if (!exact) {
            Notice("Bez zgody na alarmy sygnał działa tylko przy otwartej aplikacji. Odliczanie pozostaje dostępne.")
            OutlinedButton(onClick = {
                if (Build.VERSION.SDK_INT >= 31) {
                    val target = Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, Uri.parse("package:${context.packageName}"))
                    try { context.startActivity(target) }
                    catch (_: ActivityNotFoundException) {
                        context.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${context.packageName}")))
                    }
                }
            }, modifier = Modifier.fillMaxWidth()) { Text("Zezwól na alarm w tle") }
        }
        if (permitted && exact) SmallText("Alarm w tle jest gotowy. Nie wymaga połączenia z internetem.")
        MenuRow(Icons.Outlined.VolumeUp, "Dźwięk i wibracje alarmu", "Oddzielny kanał końca przerwy") { RestSignals.openChannelSettings(context) }
        OutlinedButton(onClick = {
            message = if (RestSignals.show(context, 0, test = true)) "Wysłano sygnał testowy." else "Sygnał jest zablokowany przez Androida. Sprawdź zgodę powyżej."
        }, modifier = Modifier.fillMaxWidth()) { Text("Sprawdź sygnał końca przerwy") }
        SmallText("Głośność alarmów, ustawienia kanału i tryb Nie przeszkadzać mogą wyciszyć dźwięk lub wibrację.", Modifier.padding(top = 10.dp))
    }
    if (message.isNotBlank()) Notice(message)
}
