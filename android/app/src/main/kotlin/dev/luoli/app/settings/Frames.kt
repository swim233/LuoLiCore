package dev.luoli.app.settings

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.SizeTransform
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import dev.luoli.app.morph.Morph
import dev.luoli.app.morph.clamp
import dev.luoli.app.morph.morphGestures
import dev.luoli.app.ui.Dots
import dev.luoli.app.ui.IconButton
import dev.luoli.app.ui.Icons
import dev.luoli.app.ui.Ink
import dev.luoli.app.ui.Line
import dev.luoli.app.ui.Springs
import dev.luoli.app.ui.Type
import dev.luoli.app.ui.control
import dev.luoli.app.ui.face
import dev.luoli.app.ui.tap

/** 从右边滑进来的一页，往右拖、返回手势照样管着它走。[bottomGap] 是最下面要让开的 */
@Composable
internal fun Page(
    title: String, tag: String, statusBar: Dp, bottomGap: Dp, slide: Morph, modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit,
) {
    LaunchedEffect(slide) { slide.start() }
    val scroll = rememberScrollState()
    Box(modifier.fillMaxSize().morphGestures(slide) { false }.graphicsLayer { translationX = size.width * (1f - clamp(slide.p)) }.background(Ink.page).testTag(tag)) {
        Column(
            Modifier.fillMaxSize().verticalScroll(scroll).padding(start = 16.dp, top = statusBar + 68.dp, end = 16.dp, bottom = bottomGap),
            Arrangement.spacedBy(12.dp), content = content,
        )
        Row(
            Modifier.fillMaxWidth().shade(scroll).padding(start = 6.dp, top = statusBar, end = 6.dp).height(56.dp), Arrangement.spacedBy(4.dp), Alignment.CenterVertically,
        ) {
            IconButton(Icons.back, "返回", onClick = slide::close)
            Line(title, Type.page, Ink.text, Modifier.semantics { heading() })
        }
    }
}

/** 标题的底：滚上来的从它后面慢慢看不见。没有滚时不画 */
private fun Modifier.shade(scroll: ScrollState) = drawBehind {
    val tall = size.height + 14.dp.toPx()
    val alpha = clamp(scroll.value / 12.dp.toPx())
    if (alpha > 0f) drawRect(Brush.verticalGradient(0f to Ink.top, .84f to Ink.top, 1f to Color.Transparent, endY = tall), size = Size(size.width, tall), alpha = alpha)
}

/** 一组放在一起的行 */
@Composable
internal fun Group(content: @Composable ColumnScope.() -> Unit) = Column(Modifier.fillMaxWidth().face(Ink.raised, 22.dp), content = content)

/** 一行，给了 [onClick] 就点得动 */
@Composable
internal fun Entry(name: String, modifier: Modifier = Modifier, color: Color = Ink.text, onClick: (() -> Unit)? = null, end: @Composable RowScope.() -> Unit = {}) =
    Row(
        Modifier.fillMaxWidth().height(56.dp).then(if (onClick == null) Modifier else Modifier.tap(pressed = Ink.selected, onClick = onClick)).then(modifier).padding(horizontal = 18.dp),
        Arrangement.spacedBy(12.dp), Alignment.CenterVertically,
    ) {
        Line(name, Type.body, color, Modifier.weight(1f))
        end()
    }

@Composable
internal fun Rule(side: Dp = 18.dp) =
    Box(Modifier.fillMaxWidth().height(1.dp).drawBehind { drawRect(Ink.line, Offset(side.toPx(), 0f), Size(size.width - 2 * side.toPx(), size.height)) })

// ---- 框 ----

/** 框的底，弹出来时从小一点长到这么大 */
@Composable
private fun Modifier.framed(tag: String): Modifier {
    val shown = remember { Animatable(0f) }
    LaunchedEffect(Unit) { shown.animateTo(1f, Springs.soft(.01f)) }
    return widthIn(max = 340.dp).fillMaxWidth().graphicsLayer {
        alpha = clamp(shown.value)
        scaleX = .94f + .06f * shown.value
        scaleY = scaleX
    }.testTag(tag).face(Ink.raised, 26.dp).padding(start = 22.dp, top = 22.dp, end = 22.dp, bottom = 18.dp)
}

/** 问一句再做。点外面、按返回都算取消。[tint] 是右边那个钮的颜色，默认是提醒的：点了收不回来。[said] 是没做成的说明 */
@Composable
internal fun Ask(
    title: String, text: String, yes: String, onNo: () -> Unit, tint: Color = Ink.warn, said: String? = null, busy: Boolean = false, onYes: () -> Unit,
) {
    val density = LocalDensity.current // 另开的一个窗口里，字号的上限要重新给
    Dialog(onNo) {
        CompositionLocalProvider(LocalDensity provides density) {
            Column(Modifier.framed("ask")) {
                Text(title, Modifier.semantics { heading() }, color = Ink.text, style = Type.title)
                Text(text, Modifier.padding(top = 8.dp), color = Ink.second, style = Type.second)
                Notice(said?.let { Said(it, Ink.warn) }, onAgain = {})
                Row(Modifier.padding(top = 20.dp), Arrangement.spacedBy(10.dp)) {
                    Choice("取消", onClick = onNo)
                    Choice(yes, tint, busy = busy, onClick = onYes)
                }
            }
        }
    }
}

/** 框里说明怎么样了的一句话。[again]：右边有「重新获取」 */
internal data class Said(val text: String, val color: Color, val again: Boolean = false)

/** 写着 [said] 的一行，空着就没有。出来、收掉时慢慢让开，下面的不会跳 */
@Composable
internal fun Notice(said: Said?, onAgain: () -> Unit) =
    AnimatedContent(said, Modifier.fillMaxWidth(), { fadeIn(Springs.soft(.01f)) togetherWith fadeOut(Springs.soft(.01f)) using SizeTransform { _, _ -> Springs.soft() } }) { now ->
        // 空着时也占满宽，不然收掉时字会往旁边漂
        Box(Modifier.fillMaxWidth()) {
            if (now != null) Row(Modifier.padding(top = 14.dp).fillMaxWidth(), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
                Text(now.text, Modifier.weight(1f).semantics { liveRegion = LiveRegionMode.Polite }, color = now.color, style = Type.second)
                if (now.again) Box(Modifier.tap(pressed = Ink.selected, radius = 8.dp, inset = (-6).dp, floating = true, onClick = onAgain)) {
                    Line("重新获取", Type.second, Ink.accentText)
                }
            }
        }
    }

/** 框最下面的一个钮。[main] 是填了颜色的 */
@Composable
internal fun RowScope.Choice(
    name: String, color: Color = Ink.text, main: Boolean = false, enabled: Boolean = true, busy: Boolean = false, onClick: () -> Unit,
) = Box(
    Modifier.weight(1f).height(46.dp).then(if (main && enabled) Modifier.face(Ink.accent, 23.dp) else Modifier.control(23.dp))
        .tap(name.takeIf { busy }, enabled && !busy, if (main) Ink.mine else Ink.selected, 23.dp, onClick = onClick),
    Alignment.Center,
) { if (busy) Dots(color) else Line(name, Type.body, if (enabled) color else Ink.third) }

/** 里面要打字的框：键盘升起来时让到上面去，放不下就能滚 */
@Composable
internal fun Sheet(tag: String, onNo: () -> Unit, content: @Composable ColumnScope.() -> Unit) {
    val density = LocalDensity.current
    Dialog(onNo, DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        CompositionLocalProvider(LocalDensity provides density) {
            Column(
                Modifier.fillMaxSize().pointerInput(Unit) { detectTapGestures { onNo() } }.safeDrawingPadding().verticalScroll(rememberScrollState())
                    .padding(horizontal = 12.dp, vertical = 16.dp),
                Arrangement.Center, Alignment.CenterHorizontally,
            ) { Column(Modifier.pointerInput(Unit) { detectTapGestures {} }.framed(tag), content = content) }
        }
    }
}
