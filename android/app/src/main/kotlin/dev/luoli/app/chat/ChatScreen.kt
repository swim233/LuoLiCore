package dev.luoli.app.chat

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import dev.luoli.app.list.RowContent
import dev.luoli.app.list.RowRest
import dev.luoli.app.list.RowStyle
import dev.luoli.app.list.dockShade
import dev.luoli.app.list.headerShade
import dev.luoli.app.morph.Clearing
import dev.luoli.app.morph.Geometry
import dev.luoli.app.morph.Morph
import dev.luoli.app.morph.RowBox
import dev.luoli.app.morph.Window
import dev.luoli.app.morph.morphGestures
import dev.luoli.app.ui.Avatar
import dev.luoli.app.ui.IconButton
import dev.luoli.app.ui.Icons
import dev.luoli.app.ui.Ink
import dev.luoli.app.ui.Line
import dev.luoli.app.ui.NameLine
import dev.luoli.app.ui.Type
import dev.luoli.app.ui.clockTime
import dev.luoli.app.ui.control
import dev.luoli.app.ui.phaseText
import dev.luoli.data.Kind
import dev.luoli.data.LiveReply
import dev.luoli.data.Phase
import dev.luoli.data.ThreadItem
import java.time.ZoneId

/** 对话标题栏上写的 */
data class ChatHead(val title: String, val avatarUrl: String?, val moon: Boolean)

/**
 * 对话。里面的东西始终按整屏排好，外面一扇窗裁着它：每一帧只改窗的边、几层的位移和透明度，不重新排版。
 * 位置都从 [morph] 的几何来，画的时候才读进度。
 */
@Composable
fun ChatWindow(
    chat: ChatState,
    head: ChatHead,
    /** 列表里的那一行，新对话没有 */
    row: RowContent?,
    live: LiveReply?,
    morph: Morph,
    style: RowStyle,
    width: Dp,
    height: Dp,
    statusBar: Dp,
    bottomGap: Dp,
    clearing: Clearing,
    /** 那一行比换屏开始时挪开了多少（dp），画的时候才读 */
    drift: (RowBox) -> Float,
    keyboard: () -> Float,
    onPicture: () -> Unit,
    onOpen: (Opened) -> Unit,
    /** 开发版停在半路截图：不往前走 */
    holding: Boolean = false,
) {
    val g = remember(width, height, statusBar, morph.row, clearing, drift) {
        val row = morph.row
        Geometry(width.value, height.value, statusBar.value, row, clearing) { if (row.loose) 0f else drift(row) }
    }
    LaunchedEffect(chat) { if (!holding) morph.start() }
    var footer by remember { mutableIntStateOf(0) }
    val density = LocalDensity.current
    // 输入框的上边离屏幕底多远，不算上面那截渐变
    val control = with(density) { footer.toDp() } - 28.dp
    fun kept(value: Float) = value * density.density
    Box(
        Modifier.fillMaxSize().testTag("chat")
            .graphicsLayer {
                val p = morph.p
                clip = p < 1f
                // 裁掉的地方也不接手指：标题栏、分类、搜索框露出来就点得到。
                if (clip) shape = Window(0f, kept(g.seenTop(p)), size.width, kept(g.seenBottom(p)) - keyboard() * Geometry.nearing(p), 0f)
            }
            .graphicsLayer {
                val p = morph.p
                alpha = g.windowAlpha(p)
                clip = p < 1f
                if (clip) shape = Window(kept(g.left(p)), kept(g.top(p)), kept(g.right(p)), kept(g.bottom(p)), kept(Geometry.RADIUS))
            }
            .morphGestures(morph) { y -> chat.kind == Kind.WEB && y > kept((height - control).value) - keyboard() }
            .background(Ink.page),
    ) {
        Box(Modifier.fillMaxSize().graphicsLayer { alpha = g.tint(morph.p) }.background(Ink.raised))
        Box(
            Modifier.fillMaxSize().graphicsLayer {
                alpha = g.bodyAlpha(morph.p)
                translationY = kept(g.bodyY(morph.p)) - keyboard()
            },
        ) { MessageList(chat, live, statusBar, control.coerceAtLeast(0.dp), height, morph, keyboard, onOpen) }
        Header(head, chat, live, g, morph, statusBar)
        Footer(
            chat, running = live != null && live.phase != Phase.FAILED, bottomGap, onPicture, onSend = { chat.send(it - Offset(10f, 0f) * density.density) },
            Modifier.align(Alignment.BottomCenter).onSizeChanged { footer = it.height }.graphicsLayer {
                translationY = kept(g.footerY(morph.p)) - keyboard()
                alpha = g.footerAlpha(morph.p)
            },
        )
        if (row != null) RowRest(
            row, style,
            Modifier.clearAndSetSemantics {}.graphicsLayer {
                translationY = kept(g.restY(morph.p))
                alpha = g.restAlpha(morph.p)
            }.padding(horizontal = style.inset),
        )
        Edge(g, morph)
        // 收到底时和那一行一样，在标题栏和搜索框的渐变下面。
        if (!morph.row.loose) Box(
            Modifier.fillMaxSize().graphicsLayer {
                alpha = Geometry.nearing(morph.p)
                compositingStrategy = CompositingStrategy.ModulateAlpha
            },
        ) {
            Box(Modifier.headerShade(statusBar))
            Box(Modifier.align(Alignment.BottomCenter).dockShade(bottomGap, keyboard))
        }
    }
}

/** 窗的细边：上缘亮、下缘暗，中间没有。只在走到一半时看得见 */
@Composable
private fun Edge(g: Geometry, morph: Morph) = Canvas(Modifier.fillMaxSize().graphicsLayer { alpha = g.edge(morph.p) }) {
    val p = morph.p
    if (p <= 0f || p >= 1f) return@Canvas
    val line = 1.dp.toPx()
    val top = g.top(p).dp.toPx()
    val bottom = g.bottom(p).dp.toPx()
    val left = g.left(p).dp.toPx()
    val right = g.right(p).dp.toPx()
    val reach = 40.dp.toPx()
    val span = (bottom - top).coerceAtLeast(1f)
    fun at(y: Float) = (y / span).coerceIn(0f, .5f)
    val brush = Brush.verticalGradient(
        0f to Ink.lit, at(reach * .4f) to Ink.lit, at(reach) to Color.Transparent,
        1f - at(reach) to Color.Transparent, 1f - at(reach * .4f) to Ink.line, 1f to Ink.line, startY = top, endY = bottom,
    )
    drawRoundRect(
        brush, Offset(left + line / 2, top + line / 2), Size(right - left - line, span - line),
        CornerRadius(Geometry.RADIUS.dp.toPx() - line / 2), style = Stroke(line),
    )
}

@Composable
private fun Header(head: ChatHead, chat: ChatState, live: LiveReply?, g: Geometry, morph: Morph, statusBar: Dp) {
    val zone = remember { ZoneId.systemDefault() }
    Box(Modifier.fillMaxWidth().height(statusBar + 68.dp).graphicsLayer { translationY = g.headerY(morph.p).dp.toPx() }) {
        Box(
            Modifier.fillMaxSize().graphicsLayer { alpha = g.headerFill(morph.p) }
                .background(Brush.verticalGradient(0f to Ink.top, .82f to Ink.top, 1f to Color.Transparent)),
        )
        Box(Modifier.fillMaxSize().graphicsLayer { alpha = g.headerAlpha(morph.p) }.padding(horizontal = 6.dp)) {
            IconButton(Icons.back, "返回", Modifier.padding(top = statusBar + 6.dp), onClick = morph::close)
            val busy = live != null && live.phase != Phase.FAILED
            val last = chat.thread?.messages?.lastOrNull { it is ThreadItem.Her }
            val text = if (busy) phaseText(live) else if (last != null) "上次回复 ${clockTime(last.at, zone)}" else "空闲"
            Line(text, Type.small.copy(lineHeight = Type.tag.lineHeight), if (busy) Ink.accentText else Ink.third, Modifier.padding(start = 96.dp, top = statusBar + 31.dp, end = 20.dp).testTag("state"))
        }
    }
    // 名字换了（新对话取好了标题）时淡出再淡入，头像里的字跟着一起换。
    var now by remember { mutableStateOf(head) }
    val shown = remember { Animatable(1f) }
    LaunchedEffect(head) {
        if (now.title == head.title && now.moon == head.moon) now = head
        if (now != head) {
            shown.animateTo(0f, tween(120))
            now = head
        }
        shown.animateTo(1f, tween(200))
    }
    // 头像和名字：起点在行里，终点在标题栏，一直是同一份。
    Avatar(
        now.title, now.avatarUrl, RowStyle.AvatarSize,
        Modifier.graphicsLayer {
            translationX = g.avatarX(morph.p).dp.toPx()
            translationY = g.avatarY(morph.p).dp.toPx()
            scaleX = g.avatarScale(morph.p)
            scaleY = scaleX
            transformOrigin = TransformOrigin(0f, 0f)
            alpha = shown.value
        }.testTag("face"),
        moon = now.moon, style = Type.title.copy(fontSize = Type.title.fontSize * 1.125f),
    )
    NameLine(
        now.title, chat.kind, Type.title, { Ink.text },
        Modifier.width(g.width.dp - 166.dp).height(24.dp).graphicsLayer {
            translationX = g.titleX(morph.p).dp.toPx()
            translationY = g.titleY(morph.p).dp.toPx()
            alpha = shown.value
        }.testTag("name"),
    )
}
