package dev.luoli.app.ui

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.StartOffset
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.keyframes
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.ColorProducer
import androidx.compose.ui.graphics.colorspace.ColorSpaces
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.rememberVectorPainter
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.layout
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import coil3.compose.AsyncImage
import dev.luoli.app.core.CoreImage
import dev.luoli.app.core.LocalImages
import dev.luoli.data.Kind
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin

/** 一层浮起来的面：底色加一圈细边，上缘亮、下缘暗，像被光照着 */
fun Modifier.face(fill: Color, radius: Dp, lit: Color = Ink.lit, rim: Color = Ink.dim) = drawWithCache {
    val line = 1.dp.toPx()
    // 收到放不下一道边时不画：大小减成负的，照样会画出一道黑线。
    if (size.minDimension < line) return@drawWithCache onDrawBehind {}
    val r = radius.toPx().coerceAtMost(size.minDimension / 2)
    val edge = Brush.verticalGradient(0f to lit.compositeOver(rim), 1f to rim, endY = r.coerceAtLeast(line * 2))
    onDrawBehind {
        drawRoundRect(fill, cornerRadius = CornerRadius(r))
        drawRoundRect(
            edge, topLeft = Offset(line / 2, line / 2), size = Size(size.width - line, size.height - line),
            cornerRadius = CornerRadius(r - line / 2), style = Stroke(line),
        )
    }
}

fun Modifier.control(radius: Dp = 26.dp) = face(Ink.control, radius)

/**
 * 手指按得到的至少 48dp：看得到的大小、排版都不变，接手指的 [touch] 往四周多伸出去一截。浮在列表上面的钮用它：
 * 系统自己也会补一圈，但那一圈底下要是有别的能按的（后面的列表），就归了别的。
 */
@Composable
fun Modifier.reach(touch: Modifier): Modifier {
    val room = remember { Room() }
    return layout { measurable, constraints ->
        room.given = constraints
        val placed = measurable.measure(Constraints())
        layout(room.width, room.height) { placed.place((room.width - placed.width) / 2, (room.height - placed.height) / 2) }
    }.then(touch).layout { measurable, _ ->
        val placed = measurable.measure(room.given)
        room.width = placed.width
        room.height = placed.height
        val least = 48.dp.roundToPx()
        val width = maxOf(placed.width, least)
        val height = maxOf(placed.height, least)
        layout(width, height) { placed.place((width - placed.width) / 2, (height - placed.height) / 2) }
    }
}

/** [reach] 里外两层之间传的：外面给的限制，里面看得到的那块多大 */
private class Room {
    var given = Constraints()
    var width = 0
    var height = 0
}

/** 点得动的：按下时亮起一块底，松手慢慢退掉。不用默认的水波 */
fun Modifier.tap(
    label: String? = null,
    enabled: Boolean = true,
    pressed: Color = Ink.raised,
    radius: Dp = 22.dp,
    inset: Dp = 0.dp,
    /** 浮在列表上面、又不到 48dp 的，见 [reach] */
    floating: Boolean = false,
    /** 给了就是开关，开着还是关着：读屏软件照这个念 */
    on: Boolean? = null,
    onClick: () -> Unit,
) = composed {
    val touches = remember { MutableInteractionSource() }
    val down by touches.collectIsPressedAsState()
    val glow = remember { Animatable(0f) }
    LaunchedEffect(down) { glow.animateTo(if (down) 1f else 0f, tween(if (down) 50 else 250)) }
    val glowing = Modifier.drawBehind {
        if (glow.value > 0f) drawRoundRect(
            pressed, Offset(inset.toPx(), 0f), Size(size.width - 2 * inset.toPx(), size.height),
            CornerRadius(radius.toPx().coerceAtMost(size.minDimension / 2)), alpha = glow.value,
        )
    }
    val press = if (on == null) Modifier.clickable(touches, indication = null, enabled = enabled, onClickLabel = null, role = Role.Button, onClick = onClick)
    else Modifier.toggleable(on, touches, indication = null, enabled = enabled, role = Role.Switch) { onClick() }
    val touch = press.then(if (label == null) Modifier else Modifier.semantics { contentDescription = label })
    if (floating) reach(touch).then(glowing) else glowing.then(touch)
}

@Composable
fun IconButton(icon: ImageVector, label: String, modifier: Modifier = Modifier, tint: Color = Ink.second, onClick: () -> Unit) {
    Box(modifier.size(44.dp).tap(label, floating = true, onClick = onClick), Alignment.Center) { Glyph(icon, 22.dp, tint) }
}

@Composable
fun Glyph(icon: ImageVector, size: Dp, tint: Color, modifier: Modifier = Modifier) =
    Icon(icon, contentDescription = null, modifier = modifier.size(size), tint = tint)

/** 一行字，放不下就省略 */
@Composable
fun Line(text: String, style: TextStyle, color: Color, modifier: Modifier = Modifier, align: TextAlign? = null) =
    Text(text, modifier, color = color, style = style, textAlign = align, maxLines = 1, softWrap = false, overflow = TextOverflow.Ellipsis)

/**
 * 一行一个开关，整行都能点。[onChange] 只是点了，开没开以 [on] 为准：开、关之前可能还要问。
 * [note] 写在开关左边，说哪里不对，点它是 [onNote]，不动开关
 */
@Composable
fun SwitchRow(name: String, on: Boolean, note: String? = null, onNote: () -> Unit = {}, onChange: () -> Unit) =
    Row(
        Modifier.fillMaxWidth().height(56.dp).tap(pressed = Ink.selected, on = on, onClick = onChange).padding(horizontal = 18.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Line(name, Type.body, Ink.text, Modifier.weight(1f))
        if (note != null) Box(Modifier.fillMaxHeight().tap(pressed = Ink.selected, onClick = onNote).padding(horizontal = 12.dp), Alignment.Center) {
            Line(note, Type.second, Ink.warn)
        }
        Knob(on)
    }

/** 开关的样子，点不动 */
@Composable
fun Knob(on: Boolean) {
    val turn by animateFloatAsState(if (on) 1f else 0f, Springs.soft(.01f))
    Canvas(Modifier.size(44.dp, 26.dp)) {
        val k = turn.coerceIn(0f, 1f)
        val line = 1.dp.toPx()
        val r = size.height / 2
        drawRoundRect(lerp(Ink.control, Ink.accent, k), cornerRadius = CornerRadius(r))
        drawRoundRect(Ink.lit, Offset(line / 2, line / 2), Size(size.width - line, size.height - line), CornerRadius(r - line / 2), Stroke(line))
        drawCircle(lerp(Ink.third, Color.White, k), 9.dp.toPx(), Offset(r + (size.width - 2 * r) * turn, r))
    }
}

@Composable
fun KindTag(kind: Kind, modifier: Modifier = Modifier) {
    val color = Ink.kind(kind)
    Text(
        kindName(kind),
        modifier.background(color.copy(alpha = .13f), RoundedCornerShape(5.dp)).padding(horizontal = 5.dp),
        color = color, style = Type.tag, maxLines = 1, softWrap = false,
    )
}

/** 名字和种类：名字放不下时只截名字 */
@Composable
fun NameLine(name: String, kind: Kind, style: TextStyle, color: ColorProducer, modifier: Modifier = Modifier) {
    Row(modifier, verticalAlignment = Alignment.CenterVertically) {
        BasicText(
            // 系统字号大时比留的地方高：居中溢出一点，不裁掉字母的下缘
            name, Modifier.weight(1f, fill = false).wrapContentHeight(unbounded = true), style = style, color = color,
            maxLines = 1, softWrap = false, overflow = TextOverflow.Ellipsis,
        )
        KindTag(kind, Modifier.padding(start = 6.dp))
    }
}

/** 头像：有图用图；[moon] 是她自己的会话，画弯月；都没有时写名字的第一个字，底色按名字定 */
@Composable
fun Avatar(name: String, url: String?, size: Dp, modifier: Modifier = Modifier, moon: Boolean = false, style: TextStyle = Type.title) {
    Box(
        modifier.size(size).clip(CircleShape).background(if (moon) MOON_BACK else remember(name) { tintOf(name) })
            .drawWithContent {
                drawContent()
                drawCircle(Color(0x14FFFFFF), radius = this.size.minDimension / 2 - .5.dp.toPx(), style = Stroke(1.dp.toPx()))
            }.clearAndSetSemantics {},
        Alignment.Center,
    ) {
        if (moon) Glyph(Icons.moonFace, size, Ink.moon)
        else {
            Text(initial(name), color = Color(0xFFD5D8E6), style = style, maxLines = 1)
            if (url != null) AsyncImage(CoreImage(url), contentDescription = null, LocalImages.current, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
        }
    }
}

private val MOON_BACK = Color(0xFF1F2438)

/** 名字 → 底色：很暗、彩度很低的几种，和样图同一个算法 */
private fun tintOf(name: String): Color {
    val h = name.codePoints().toArray().fold(7) { a, c -> (a * 31 + c) % 997 }
    val hue = (205 + h % 6 * 24) * PI / 180
    return Color(.30f + h % 3 * .03f, (.032 * cos(hue)).toFloat(), (.032 * sin(hue)).toFloat(), 1f, ColorSpaces.Oklab)
        .convert(ColorSpaces.Srgb)
}

/** 正在回复的三个点。只在回复时有，只重画自己 */
@Composable
fun Dots(color: Color, modifier: Modifier = Modifier) {
    val beat = rememberInfiniteTransition()
    val dots = List(3) { i ->
        beat.animateFloat(
            .25f, .25f,
            infiniteRepeatable(
                keyframes {
                    durationMillis = 1100
                    .25f at 0
                    1f at 385
                    .25f at 770
                },
                RepeatMode.Restart, StartOffset(i * 140),
            ),
        )
    }
    Canvas(modifier.size(18.dp, 4.dp)) {
        dots.forEachIndexed { i, a -> drawCircle(color, 2.dp.toPx(), Offset((2 + i * 7).dp.toPx(), size.height / 2), alpha = a.value) }
    }
}

/** 换了图标就淡过去的徽记 */
@Composable
fun BoxScope.HerMark(busy: Boolean, size: Dp) {
    val moon = rememberVectorPainter(Icons.moon)
    val star = rememberVectorPainter(Icons.star)
    val turn = remember { Animatable(if (busy) 1f else 0f) }
    LaunchedEffect(busy) { turn.animateTo(if (busy) 1f else 0f, Springs.soft(.01f)) }
    Canvas(Modifier.align(Alignment.Center).size(size)) {
        val k = turn.value.coerceIn(0f, 1f)
        for ((painter, alpha) in listOf(moon to 1 - k, star to k)) {
            if (alpha > 0f) translate { with(painter) { draw(this@Canvas.size, alpha, ColorFilter.tint(Ink.moon)) } }
        }
    }
}
