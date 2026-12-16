package pl.trainingapp.demo

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.interaction.collectIsHoveredAsState
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.time.LocalDate
import java.time.temporal.ChronoUnit
import java.util.Locale
import kotlin.math.max

val Ink: Color @Composable get() = MaterialTheme.colorScheme.onSurface
val Muted: Color @Composable get() = MaterialTheme.colorScheme.onSurfaceVariant
val Line: Color @Composable get() = MaterialTheme.colorScheme.outlineVariant
val Soft: Color @Composable get() = MaterialTheme.colorScheme.surfaceContainer
val Accent: Color @Composable get() = MaterialTheme.colorScheme.primary
val AccentSurface: Color @Composable get() = MaterialTheme.colorScheme.primaryContainer
val Hero: Color @Composable get() = MaterialTheme.colorScheme.inverseSurface
val HeroInk: Color @Composable get() = MaterialTheme.colorScheme.inverseOnSurface
val HeroMuted = Color(0xFFBDBFBD)
private val Brand = Color(0xFFFF7848)
private val BrandInk = Color(0xFF201B17)
private val BodyFont = FontFamily(Font(R.font.manrope_regular))
val DisplayFont = FontFamily(Font(R.font.barlow_condensed_semibold, FontWeight.SemiBold))
val Danger: Color @Composable get() = MaterialTheme.colorScheme.error
fun decimal(value: Double) = String.format(Locale.forLanguageTag("pl"), "%.1f", value)

private val LightColors = lightColorScheme(
    primary = Color(0xFFB23C15), onPrimary = Color.White,
    primaryContainer = Color(0xFFFFF0E8), onPrimaryContainer = Color(0xFFB23C15),
    background = Color(0xFFF5F5F3), onBackground = Color(0xFF202125),
    surface = Color.White, onSurface = Color(0xFF202125), onSurfaceVariant = Color(0xFF686B68),
    surfaceContainer = Color(0xFFEFEFEB), outline = Color(0xFF82847F), outlineVariant = Color(0xFFE3E3DE),
    inverseSurface = Color(0xFF242629), inverseOnSurface = Color(0xFFFAFAF7), inversePrimary = Color(0xFFFF9C78),
    error = Color(0xFFBE3535), errorContainer = Color(0xFFFFF3F1)
)
private val DarkColors = darkColorScheme(
    primary = Color(0xFFFF9C78), onPrimary = BrandInk,
    primaryContainer = Color(0xFF3D2B24), onPrimaryContainer = Color(0xFFFF9C78),
    background = Color(0xFF17191C), onBackground = Color(0xFFF3F3EE),
    surface = Color(0xFF222529), onSurface = Color(0xFFF3F3EE), onSurfaceVariant = Color(0xFFB0B5B2),
    surfaceContainer = Color(0xFF2C3034), outline = Color(0xFF737A7F), outlineVariant = Color(0xFF383C3F),
    inverseSurface = Color(0xFF2B2E32), inverseOnSurface = Color(0xFFFAFAF7), inversePrimary = Color(0xFFFF9C78),
    error = Color(0xFFFF9696), errorContainer = Color(0xFF431A18)
)
private val DefaultTypography = Typography()
private val TrainingTypography = Typography(
    bodyLarge = DefaultTypography.bodyLarge.copy(fontFamily = BodyFont),
    bodyMedium = DefaultTypography.bodyMedium.copy(fontFamily = BodyFont),
    bodySmall = DefaultTypography.bodySmall.copy(fontFamily = BodyFont),
    labelLarge = DefaultTypography.labelLarge.copy(fontFamily = BodyFont),
    labelMedium = DefaultTypography.labelMedium.copy(fontFamily = BodyFont),
    labelSmall = DefaultTypography.labelSmall.copy(fontFamily = BodyFont),
    titleLarge = DefaultTypography.titleLarge.copy(fontFamily = BodyFont),
    titleMedium = DefaultTypography.titleMedium.copy(fontFamily = BodyFont),
    titleSmall = DefaultTypography.titleSmall.copy(fontFamily = BodyFont)
)

@Composable fun TrainingTheme(dark: Boolean = false, content: @Composable () -> Unit) {
    val colors = if (dark) DarkColors else LightColors
    MaterialTheme(colorScheme = colors, typography = TrainingTypography) {
        Surface(Modifier.fillMaxSize(), color = colors.background, content = content)
    }
}
@Composable fun SmallText(text: String, modifier: Modifier = Modifier) {
    Text(text, modifier, fontSize = 12.sp, color = Muted, lineHeight = 18.sp)
}
@Composable fun SectionTitle(text: String, trailing: String? = null, action: (() -> Unit)? = null) {
    Row(Modifier.fillMaxWidth().padding(top = 22.dp, bottom = 14.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(text, Modifier.weight(1f), fontSize = 16.sp, fontWeight = FontWeight.Bold)
        if (trailing != null) TextButton(onClick = { action?.invoke() }, enabled = action != null,
            contentPadding = PaddingValues(horizontal = 0.dp)) { Text(trailing, color = Accent, fontSize = 12.sp) }
    }
}
@Composable fun NativeButton(text: String, enabled: Boolean = true, onClick: () -> Unit) {
    Button(onClick = onClick, enabled = enabled, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
        shape = RoundedCornerShape(10.dp), colors = ButtonDefaults.buttonColors(containerColor = Brand, contentColor = BrandInk)) {
        Text(text, fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
    }
}
@Composable fun MenuRow(icon: ImageVector, title: String, subtitle: String = "", onClick: (() -> Unit)? = null) {
    Row(Modifier.fillMaxWidth().then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier)
        .padding(vertical = 14.dp), verticalAlignment = Alignment.CenterVertically) {
        Icon(icon, null, Modifier.size(23.dp), tint = Ink)
        Column(Modifier.weight(1f).padding(horizontal = 14.dp)) {
            Text(title, fontSize = 14.sp, fontWeight = FontWeight.Medium)
            if (subtitle.isNotBlank()) SmallText(subtitle, Modifier.padding(top = 3.dp))
        }
        if (onClick != null) Icon(Icons.Outlined.ChevronRight, null, Modifier.size(19.dp), tint = Muted)
    }
}
@Composable fun Avatar(name: String, size: Int = 46) {
    Box(Modifier.size(size.dp).border(1.dp, Line, CircleShape).padding(5.dp)
        .background(Soft, CircleShape), contentAlignment = Alignment.Center) {
        Text(name.take(1).uppercase().ifBlank { "T" }, fontWeight = FontWeight.Bold, fontSize = (size / 3).sp)
    }
}
@Composable fun Metric(value: String, label: String, modifier: Modifier = Modifier) {
    Column(modifier, horizontalAlignment = Alignment.CenterHorizontally) {
        Text(value, fontSize = 21.sp, fontWeight = FontWeight.Bold)
        SmallText(label, Modifier.padding(top = 4.dp))
    }
}
@Composable fun Notice(text: String, isError: Boolean = false, onRetry: (() -> Unit)? = null) {
    if (text.isBlank()) return
    Column(Modifier.fillMaxWidth().background(if (isError) MaterialTheme.colorScheme.errorContainer else Soft, RoundedCornerShape(10.dp)).padding(14.dp)) {
        Text(text, fontSize = 13.sp, color = if (isError) Danger else Ink, lineHeight = 19.sp)
        if (onRetry != null) TextButton(onClick = onRetry, contentPadding = PaddingValues(0.dp)) { Text("Spróbuj ponownie", color = Accent) }
    }
}
data class ChartPoint(val date: LocalDate, val value: Double)
@Composable fun TrendChart(points: List<ChartPoint>, unit: String, modifier: Modifier = Modifier) {
    val ordered = points.sortedBy { it.date }
    if (ordered.isEmpty()) { SmallText("Brak pomiarów w tym okresie."); return }
    val min = ordered.minOf { it.value }
    val max = ordered.maxOf { it.value }
    val ink = Ink
    val line = Line
    val description = ordered.joinToString("; ") { "${dateLabel(it.date.toString())}: ${decimal(it.value)} $unit" }
    Column(modifier.semantics { contentDescription = description }) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) { SmallText("${decimal(max)} $unit"); SmallText("${ordered.size} pomiarów") }
        Canvas(Modifier.fillMaxWidth().height(135.dp).padding(vertical = 14.dp)) {
            val span = max(1L, ChronoUnit.DAYS.between(ordered.first().date, ordered.last().date)).toFloat()
            val delta = (if (max > min) max - min else 1.0).toFloat()
            val pad = 8.dp.toPx()
            val width = size.width - pad * 2
            val height = size.height - pad * 2
            for (i in 0..2) drawLine(line, Offset(pad, pad + height * i / 2), Offset(size.width - pad, pad + height * i / 2), 1.dp.toPx())
            val locations = ordered.map { point -> Offset(pad + (ChronoUnit.DAYS.between(ordered.first().date, point.date) / span) * width,
                pad + height * (if (max == min) .5f else 1 - (point.value.toFloat() - min.toFloat()) / delta)) }
            val path = Path().apply { locations.forEachIndexed { i, p -> if (i == 0) moveTo(p.x, p.y) else lineTo(p.x, p.y) } }
            drawPath(path, ink, style = androidx.compose.ui.graphics.drawscope.Stroke(2.dp.toPx()))
            locations.forEach { drawCircle(ink, 3.dp.toPx(), it) }
        }
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            SmallText(dateLabel(ordered.first().date.toString()))
            if (ordered.size > 1) SmallText(dateLabel(ordered.last().date.toString()))
        }
    }
}
enum class Destination(val label: String, val icon: Int, val selected: Int) {
    Today("Dzisiaj", R.drawable.ic_tab_home_outline, R.drawable.ic_tab_home_filled),
    Plan("Plan", R.drawable.ic_tab_plan_outline, R.drawable.ic_tab_plan_filled),
    Results("Wyniki", R.drawable.ic_tab_results_outline, R.drawable.ic_tab_results_filled),
    Profile("Profil", R.drawable.ic_tab_profile_outline, R.drawable.ic_tab_profile_filled)
}
@Composable fun BottomBar(selected: Destination, onSelect: (Destination) -> Unit) {
    Surface(Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 10.dp),
        shape = RoundedCornerShape(32.dp), border = androidx.compose.foundation.BorderStroke(1.dp, Line), color = MaterialTheme.colorScheme.surface) {
        Row(Modifier.fillMaxWidth().height(62.dp).selectableGroup(), verticalAlignment = Alignment.CenterVertically) {
            Destination.entries.forEach { destination ->
                val active = destination == selected
                val interaction = remember { MutableInteractionSource() }
                val hovered by interaction.collectIsHoveredAsState()
                val focused by interaction.collectIsFocusedAsState()
                val pressed by interaction.collectIsPressedAsState()
                val outlined = hovered || focused || pressed
                Column(Modifier.weight(1f).fillMaxHeight().clip(RoundedCornerShape(30.dp))
                    .selectable(selected = active, role = Role.Tab, interactionSource = interaction, indication = null) { onSelect(destination) }
                    .semantics { contentDescription = destination.label },
                    horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
                    Box(Modifier.size(width = 52.dp, height = 32.dp).background(when { active -> AccentSurface; outlined -> Soft; else -> Color.Transparent }, CircleShape)
                        .border(if (focused) 1.5.dp else 1.dp, when { focused -> Muted; outlined -> Line; else -> Color.Transparent }, CircleShape), contentAlignment = Alignment.Center) {
                        Icon(painterResource(if (active) destination.selected else destination.icon), null, Modifier.size(22.dp), tint = if (active) Accent else Muted)
                    }
                    Text(destination.label, fontSize = 10.sp, color = if (active) Accent else Muted,
                        fontWeight = if (active) FontWeight.Bold else FontWeight.Medium)
                }
            }
        }
    }
}
