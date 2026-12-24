package dev.luoli.app.ui

import androidx.compose.animation.core.FiniteAnimationSpec
import androidx.compose.animation.core.VisibilityThreshold
import androidx.compose.animation.core.spring
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.PlatformTextStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.LineHeightStyle
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.sp
import dev.luoli.data.Kind
import kotlin.time.Clock

/** 颜色。只有深色；层次靠底色差一点点加一条细边，靛蓝只给未读数、发送和自己的气泡 */
object Ink {
    val top = Color(0xFF121623)
    val bottom = Color(0xFF0A0B10)
    /** 整屏的底，从上到下慢慢变 */
    val page = Brush.verticalGradient(0f to Color(0xFF131725), .38f to Color(0xFF0E1018), 1f to bottom)

    val raised = Color(0xFF14161D)
    val control = Color(0xFF1B1D26)
    val selected = Color(0xFF272A36)

    val line = Color(0x12FFFFFF)
    val lit = Color(0x21FFFFFF)
    val dim = Color(0x0DFFFFFF)

    val text = Color(0xFFECEEF4)
    val textRead = Color(0xFFC9CCD8)
    val second = Color(0xFFA3A6B5)
    val third = Color(0xFF7B7E8E)

    val accent = Color(0xFF4A5FD0)
    val mine = Color(0xFF2F3B86)
    val accentText = Color(0xFFAAB4FF)
    val warn = Color(0xFFE2B470)
    val moon = Color(0xFFCFD5FF)

    fun kind(kind: Kind) = when (kind) {
        Kind.GROUP -> Color(0xFF7FB4E6)
        Kind.PRIVATE -> Color(0xFFE79AC0)
        Kind.WEB -> Color(0xFFA99BE8)
        Kind.CLI -> Color(0xFF9FB0A8)
        Kind.OTHER -> second
    }
}

object Type {
    private val base = TextStyle(
        fontFamily = FontFamily.Default,
        platformStyle = PlatformTextStyle(includeFontPadding = false),
        lineHeightStyle = LineHeightStyle(LineHeightStyle.Alignment.Center, LineHeightStyle.Trim.None),
        fontFeatureSettings = "tnum",
    )
    private fun of(size: Double, line: Int, weight: Int = 400) = base.copy(fontSize = size.sp, lineHeight = line.sp, fontWeight = FontWeight(weight))

    val page = of(19.0, 26, 600)
    val title = of(16.0, 24, 500)
    val titleNew = of(16.0, 24, 600)
    val body = of(16.0, 24)
    val reply = of(16.0, 26)
    val second = of(14.0, 22)
    val small = of(12.0, 18)
    val tag = of(11.0, 16, 500)
    val mono = of(13.0, 21).copy(fontFamily = FontFamily.Monospace, fontFeatureSettings = null)
}

/** 弹簧三种：换屏的、别的位移的、弹出来的 */
object Springs {
    val screen: FiniteAnimationSpec<Float> = spring(dampingRatio = .84f, stiffness = 250f, visibilityThreshold = .0006f)
    fun <T> soft(threshold: T? = null): FiniteAnimationSpec<T> = spring(dampingRatio = .86f, stiffness = 300f, visibilityThreshold = threshold)
    fun <T> pop(threshold: T? = null): FiniteAnimationSpec<T> = spring(dampingRatio = .68f, stiffness = 340f, visibilityThreshold = threshold)
    val slide: FiniteAnimationSpec<IntOffset> = soft(IntOffset.VisibilityThreshold)
}

/** 现在几点。用假数据时是编好的时刻 */
val LocalClock = staticCompositionLocalOf<Clock> { Clock.System }

@Composable
fun LuoliTheme(content: @Composable () -> Unit) {
    // 行高是定死的，字放得太大会叠在一起，先只放到 1.15 倍。
    val density = LocalDensity.current
    val capped = Density(density.density, density.fontScale.coerceIn(.85f, 1.15f))
    MaterialTheme(
        colorScheme = darkColorScheme(
            primary = Ink.accent, onPrimary = Color.White, background = Ink.bottom, onBackground = Ink.text,
            surface = Ink.raised, onSurface = Ink.text, onSurfaceVariant = Ink.second,
        ),
    ) {
        CompositionLocalProvider(LocalDensity provides capped, content = content)
    }
}
