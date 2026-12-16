package pl.trainingapp.demo

import android.Manifest
import android.content.Intent
import android.os.Build
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.selectable
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.LifecycleResumeEffect
import java.util.Locale

@OptIn(ExperimentalMaterial3Api::class)
@Composable fun SettingsScreen(settings: AppPreferences, onChange: (AppPreferences) -> Unit) {
    val context = LocalContext.current
    var picker by remember { mutableStateOf(false) }
    var message by remember { mutableStateOf("") }
    var permitted by remember { mutableStateOf(TrainingNotifications.allowed(context)) }
    LifecycleResumeEffect(Unit) {
        permitted = TrainingNotifications.allowed(context)
        onPauseOrDispose { }
    }
    val current by rememberUpdatedState(settings)
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        permitted = granted && TrainingNotifications.allowed(context)
        if (permitted) onChange(current.copy(reminders = true))
        else message = "Powiadomienia są zablokowane przez Androida. Możesz je włączyć w ustawieniach systemowych poniżej."
    }
    SectionTitle("Wygląd")
    for ((dark, label) in listOf(false to "Jasny", true to "Ciemny")) Row(Modifier.fillMaxWidth()
        .selectable(selected = settings.dark == dark, role = Role.RadioButton) { onChange(settings.copy(dark = dark)) }
        .padding(vertical = 9.dp), verticalAlignment = Alignment.CenterVertically) {
        Icon(if (dark) Icons.Outlined.DarkMode else Icons.Outlined.LightMode, null, Modifier.size(23.dp))
        Text(label, Modifier.weight(1f).padding(start = 16.dp), fontSize = 15.sp)
        RadioButton(settings.dark == dark, onClick = null)
    }
    HorizontalDivider(Modifier.padding(top = 18.dp), color = Line)
    SectionTitle("Przerwy w treningu")
    RestAlarmSettings(settings, onChange)
    HorizontalDivider(Modifier.padding(top = 18.dp), color = Line)
    SectionTitle("Powiadomienia")
    Row(Modifier.fillMaxWidth().padding(vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f).padding(end = 14.dp)) {
            Text("Przypomnienie treningu", fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
            SmallText("Tylko gdy masz dostępne ćwiczenia w planie.", Modifier.padding(top = 5.dp))
        }
        Switch(checked = settings.reminders, modifier = Modifier.semantics { contentDescription = "Przypomnienie treningu" },
            colors = SwitchDefaults.colors(uncheckedThumbColor = Muted, uncheckedTrackColor = Soft, uncheckedBorderColor = Line,
                checkedThumbColor = MaterialTheme.colorScheme.onPrimary, checkedTrackColor = Accent, checkedBorderColor = Accent), onCheckedChange = { enabled ->
            message = ""
            if (!enabled) onChange(settings.copy(reminders = false))
            else if (TrainingNotifications.allowed(context)) onChange(settings.copy(reminders = true))
            else if (Build.VERSION.SDK_INT >= 33) permission.launch(Manifest.permission.POST_NOTIFICATIONS)
            else message = "Zezwól na powiadomienia w ustawieniach Androida poniżej."
        })
    }
    if (settings.reminders && !permitted) Notice("Przypomnienia są zapisane, ale Android blokuje ich wyświetlanie.")
    MenuRow(Icons.Outlined.Schedule, "Godzina przypomnienia", String.format(Locale.ROOT, "%02d:%02d", settings.hour, settings.minute)) { picker = true }
    SmallText("Godzina według telefonu. Apka sprawdzi aktualny plan przez internet. Android może opóźnić dostarczenie powiadomienia.")
    Spacer(Modifier.height(18.dp))
    OutlinedButton(onClick = {
        message = if (TrainingNotifications.show(context, test = true)) "Wysłano powiadomienie testowe." else "Android blokuje powiadomienia. Włącz je w ustawieniach systemowych."
    }, modifier = Modifier.fillMaxWidth()) { Text("Wyślij powiadomienie testowe") }
    MenuRow(Icons.Outlined.Notifications, "Dźwięk, wibracje i uprawnienia", "Otwórz ustawienia powiadomień Androida") {
        TrainingNotifications.channel(context)
        context.startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName))
    }
    if (message.isNotBlank()) Notice(message)
    if (picker) {
        val state = rememberTimePickerState(settings.hour, settings.minute, is24Hour = true)
        AlertDialog(onDismissRequest = { picker = false }, title = { Text("Godzina przypomnienia") },
            text = { TimeInput(state = state) },
            confirmButton = { TextButton(onClick = { onChange(settings.copy(hour = state.hour, minute = state.minute)); picker = false }) { Text("Zapisz") } },
            dismissButton = { TextButton(onClick = { picker = false }) { Text("Anuluj") } })
    }
}
