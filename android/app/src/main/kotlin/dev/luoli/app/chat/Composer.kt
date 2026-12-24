package dev.luoli.app.chat

import android.graphics.Bitmap
import androidx.compose.animation.core.Animatable
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.key
import androidx.compose.runtime.remember
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.platform.LocalViewConfiguration
import androidx.compose.ui.platform.ViewConfiguration
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import dev.luoli.app.ui.Dots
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
fun Footer(chat: ChatState, running: Boolean, bottomGap: Dp, onPicture: () -> Unit, onSend: (Offset) -> Unit, modifier: Modifier = Modifier) {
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
private fun Composer(chat: ChatState, running: Boolean, onPicture: () -> Unit, onSend: (Offset) -> Unit) {
    val field = remember { arrayOfNulls<LayoutCoordinates>(1) }
    fun origin() = field[0]?.takeIf { it.isAttached }?.positionInRoot() ?: Offset.Zero
    Column(Modifier.fillMaxWidth().control()) {
        if (chat.pictures.isNotEmpty()) Tray(chat)
        Row(Modifier.fillMaxWidth().padding(4.dp), Arrangement.spacedBy(2.dp), Alignment.Bottom) {
            IconButton(Icons.picture, "添加图片", onClick = onPicture)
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
            val written = chat.draft.text.isNotBlank() || chat.pictures.isNotEmpty()
            // 她在回复、又没有写字时是中止；写了字就是再发一句，排在后面。
            SendButton(
                when {
                    written -> if (chat.ready) Going.SEND else Going.NOTHING
                    running -> Going.STOP
                    else -> Going.NOTHING
                },
            ) { if (written) onSend(origin()) else if (running) chat.abort() }
        }
    }
}

/** 待发的图，排在字的上面。放不下时横着滑，新加的露出来 */
@Composable
private fun Tray(chat: ChatState) {
    val scroll = rememberScrollState()
    val last = chat.pictures.last().key
    LaunchedEffect(last) {
        withFrameNanos {} // 等它排好，才知道最右边在哪
        scroll.animateScrollTo(scroll.maxValue, Springs.soft())
    }
    // 系统会把小的钮能点的范围补到 48dp，那样点图的中间也会删掉。这里的钮自己定范围
    val system = LocalViewConfiguration.current
    val exact = remember(system) { object : ViewConfiguration by system { override val minimumTouchTargetSize = DpSize.Zero } }
    CompositionLocalProvider(LocalViewConfiguration provides exact) {
        Row(
            // 滑到边上的照输入框的圆角裁，不然会露出一个直角
            Modifier.fillMaxWidth().testTag("tray").clip(RoundedCornerShape(topStart = 26.dp, topEnd = 26.dp)).horizontalScroll(scroll).padding(start = 12.dp, top = 12.dp, end = 12.dp, bottom = 2.dp),
            Arrangement.spacedBy(8.dp),
        ) {
            chat.pictures.forEach { pending -> key(pending.key) { Thumb(pending.image?.small) { chat.remove(pending) } } }
        }
    }
}

/** 一张待发的图。「×」看着 20dp，能点的是围着它的 40dp：伸到两张图中间，不碰旁边那张；靠里的那个角是圆的，让开图的正中 */
@Composable
private fun Thumb(image: Bitmap?, onRemove: () -> Unit) = Box(Modifier.size(64.dp)) {
    Box(Modifier.fillMaxSize().clip(RoundedCornerShape(14.dp)).background(Ink.selected), Alignment.Center) {
        if (image == null) Dots(Ink.third) else Image(remember(image) { image.asImageBitmap() }, contentDescription = null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
    }
    Box(
        Modifier.align(Alignment.TopEnd).offset(4.dp, (-4).dp).size(40.dp).clip(RoundedCornerShape(bottomStart = 20.dp))
            .tap("移除图片", pressed = Color.Transparent, onClick = onRemove),
        Alignment.Center,
    ) {
        Box(Modifier.size(20.dp).background(Color(0xB3101218), CircleShape), Alignment.Center) { Glyph(Icons.close, 14.dp, Ink.text) }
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
