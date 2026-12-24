package dev.luoli.app.chat

import androidx.compose.animation.core.Animatable
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import dev.luoli.app.ui.Glyph
import dev.luoli.app.ui.IconButton
import dev.luoli.app.ui.Icons
import dev.luoli.app.ui.Ink
import dev.luoli.app.ui.Line
import dev.luoli.app.ui.Springs
import dev.luoli.app.ui.Type
import dev.luoli.app.ui.control
import dev.luoli.app.ui.tap
import dev.luoli.data.Kind

/** 对话最下面的一块：能说话的是输入框，不能的写明在哪里说 */
@Composable
fun Footer(chat: ChatState, running: Boolean, bottomGap: Dp, onPicture: (Offset) -> Unit, onSend: (Offset) -> Unit, modifier: Modifier = Modifier) {
    Column(
        modifier.fillMaxWidth().background(Brush.verticalGradient(0f to Color.Transparent, .46f to Ink.bottom, 1f to Ink.bottom))
            .padding(start = 12.dp, top = 28.dp, end = 12.dp, bottom = bottomGap),
    ) {
        chat.notice?.let { Text(it, Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, bottom = 8.dp), color = Ink.warn, style = Type.small) }
        val elsewhere = when (chat.kind) {
            Kind.WEB -> null
            Kind.CLI -> "此会话仅可在 CLI 中发言"
            Kind.GROUP, Kind.PRIVATE, Kind.OTHER -> "此会话仅可在 Telegram 中发言"
        }
        if (elsewhere == null) Composer(chat, running, onPicture, onSend)
        else Box(Modifier.fillMaxWidth().height(44.dp).control(22.dp), Alignment.Center) { Line(elsewhere, Type.second, Ink.third, align = TextAlign.Center) }
    }
}

@Composable
private fun Composer(chat: ChatState, running: Boolean, onPicture: (Offset) -> Unit, onSend: (Offset) -> Unit) {
    val field = remember { arrayOfNulls<LayoutCoordinates>(1) }
    fun origin() = field[0]?.takeIf { it.isAttached }?.positionInRoot() ?: Offset.Zero
    Row(Modifier.fillMaxWidth().control().padding(4.dp), Arrangement.spacedBy(2.dp), Alignment.Bottom) {
        IconButton(Icons.picture, "添加图片") { onPicture(origin()) }
        BasicTextField(
            chat.draft,
            Modifier.weight(1f).heightIn(min = 44.dp).onGloballyPositioned { field[0] = it }
                .testTag("draft").semantics { contentDescription = "和洛璃说点什么" },
            textStyle = Type.body.copy(color = Ink.text), cursorBrush = SolidColor(Ink.accentText),
            lineLimits = TextFieldLineLimits.MultiLine(maxHeightInLines = 5),
            decorator = { inner ->
                Box(Modifier.padding(horizontal = 4.dp, vertical = 10.dp)) {
                    if (chat.draft.text.isEmpty()) Line("和洛璃说点什么…", Type.body, Ink.third)
                    inner()
                }
            },
        )
        val written = chat.draft.text.isNotBlank()
        // 她在回复、又没有写字时是中止；写了字就是再发一句，排在后面。
        SendButton(
            when {
                written -> Going.SEND
                running -> Going.STOP
                else -> Going.NOTHING
            },
        ) { if (written) onSend(origin()) else if (running) chat.abort() }
    }
}

private enum class Going { NOTHING, SEND, STOP }

@Composable
private fun SendButton(going: Going, onClick: () -> Unit) {
    val on = remember { Animatable(if (going == Going.NOTHING) 0f else 1f) }
    val stop = remember { Animatable(if (going == Going.STOP) 1f else 0f) }
    LaunchedEffect(going) { on.animateTo(if (going == Going.NOTHING) 0f else 1f, Springs.pop(.01f)) }
    LaunchedEffect(going) { stop.animateTo(if (going == Going.STOP) 1f else 0f, Springs.pop(.01f)) }
    Box(
        Modifier.size(44.dp).tap(if (going == Going.STOP) "中止" else "发送", enabled = going != Going.NOTHING, pressed = Color.Transparent, floating = true, onClick = onClick)
            .drawBehind {
                val k = on.value.coerceIn(0f, 1.2f)
                drawCircle(lerp(Ink.accent, Ink.selected, stop.value.coerceIn(0f, 1f)), 19.dp.toPx() * (.6f + .4f * k), alpha = k.coerceAtMost(1f))
            },
        Alignment.Center,
    ) {
        Glyph(
            Icons.send, 22.dp, Color.White,
            Modifier.graphicsLayer {
                alpha = (1f - stop.value).coerceIn(0f, 1f) * (.5f + .5f * on.value.coerceIn(0f, 1f))
                translationY = -10.dp.toPx() * stop.value
            },
        )
        Box(
            Modifier.size(9.dp).graphicsLayer {
                alpha = stop.value.coerceIn(0f, 1f)
                scaleX = .4f + .6f * stop.value
                scaleY = scaleX
            }.drawBehind { drawRoundRect(Color.White, cornerRadius = CornerRadius(2.dp.toPx())) },
        )
    }
}
