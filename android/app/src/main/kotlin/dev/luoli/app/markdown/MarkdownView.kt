package dev.luoli.app.markdown

import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.MotionDurationScale
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.luoli.app.ui.Glyph
import dev.luoli.app.ui.Icons
import dev.luoli.app.ui.Ink
import dev.luoli.app.ui.Line
import dev.luoli.app.ui.Type
import dev.luoli.app.ui.face
import dev.luoli.app.ui.tap
import kotlin.coroutines.coroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** [live]：还在逐字输出，新到的字淡入，没写完的写法先按写完的样子 */
@Composable
fun MarkdownView(text: String, live: Boolean, modifier: Modifier = Modifier) {
    val blocks = remember(text, live) { parseMarkdown(text, live) }
    // 滚回来时重新排出来的整段不再淡入，只有之后新长出来的才淡。
    val entered = remember { BooleanArray(1) }
    val fade = if (!live) Fade.NONE else if (entered[0]) Fade.ALL else Fade.GROWTH
    SideEffect { entered[0] = true }
    Blocks(blocks, fade, modifier)
}

/** 哪些字要淡入：都不、只有后来长出来的、连一开始就有的也算 */
private enum class Fade { NONE, GROWTH, ALL }

@Composable
private fun Blocks(blocks: List<Block>, fade: Fade, modifier: Modifier = Modifier, item: Boolean = false) {
    // 一项底下套着的列表，和上一行的空同平级的两项一样。
    val gap = if (item && blocks.drop(1).all { it is Block.Items }) 4.dp else 12.dp
    Column(modifier, Arrangement.spacedBy(gap)) {
        for (block in blocks) when (block) {
            is Block.Paragraph -> RichText(block.text, Type.reply, fade)
            is Block.Heading -> RichText(block.text, if (block.level <= 2) HEADING else SUBHEADING, fade)
            is Block.Items -> Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                for (item in block.items) Row {
                    Box(Modifier.width(24.dp).height(26.dp)) {
                        if (item.marker == null) Box(Modifier.align(Alignment.Center).padding(end = 6.dp).size(5.dp).background(Ink.third, CircleShape))
                        else Line(item.marker, Type.reply, Ink.third, Modifier.fillMaxWidth().padding(end = 6.dp), TextAlign.End)
                    }
                    Blocks(item.blocks, fade, Modifier.weight(1f), item = true)
                }
            }
            is Block.Quote -> Blocks(
                block.blocks, fade,
                Modifier.drawBehind { drawRoundRect(Ink.selected, Offset(2.dp.toPx(), 0f), Size(2.dp.toPx(), size.height), CornerRadius(1.dp.toPx())) }
                    .padding(start = 16.dp),
            )
            is Block.Code -> CodeBlock(block, fade)
            Block.Rule -> Box(Modifier.fillMaxWidth().padding(vertical = 4.dp).height(1.dp).background(Ink.line))
        }
    }
}

private val HEADING = Type.reply.copy(fontSize = 19.sp, lineHeight = 28.sp, fontWeight = FontWeight.SemiBold)
private val SUBHEADING = Type.reply.copy(fontWeight = FontWeight.SemiBold)

@Composable
private fun RichText(rich: Rich, style: TextStyle, fade: Fade) {
    val shown = remember(rich) { dress(rich) }
    var layout by remember { mutableStateOf<TextLayoutResult?>(null) }
    Text(
        shown.text,
        Modifier.fadeTail(shown.text.length, fade) { layout }.drawBehind {
            val at = layout ?: return@drawBehind
            for (range in shown.code) codeBack(at, range)
        },
        color = Ink.text, style = style, onTextLayout = { layout = it },
    )
}

private class Dressed(val text: AnnotatedString, val code: List<TextRange>)

private const val PAD = "\u2005" // 行内代码两头留的空，约 4dp

private fun dress(rich: Rich): Dressed {
    val pads = rich.spans.filter { it.mark == Mark.Code }
    // 插进去的空让后面的字往后挪：原来的位置 → 显示的位置。
    fun start(at: Int) = at + pads.sumOf { (if (it.start <= at) 1 else 0) + (if (it.end <= at) 1 else 0) }
    fun end(at: Int) = if (at == 0) 0 else start(at - 1) + 1
    val text = buildAnnotatedString {
        rich.text.forEachIndexed { i, c ->
            if (pads.any { it.start == i }) append(PAD)
            append(c)
            if (pads.any { it.end == i + 1 }) append(PAD)
        }
        for (span in rich.spans) {
            val from = start(span.start)
            val to = end(span.end)
            when (val mark = span.mark) {
                Mark.Bold -> addStyle(SpanStyle(fontWeight = FontWeight.SemiBold, color = Color.White), from, to)
                Mark.Italic -> addStyle(SpanStyle(fontStyle = FontStyle.Italic), from, to)
                Mark.Strike -> addStyle(SpanStyle(textDecoration = TextDecoration.LineThrough, color = Ink.second), from, to)
                Mark.Code -> addStyle(SpanStyle(fontFamily = FontFamily.Monospace, fontSize = 13.5.sp), from, to)
                is Mark.Link ->
                    if (mark.url == null) addStyle(LINK, from, to)
                    else addLink(LinkAnnotation.Url(mark.url, TextLinkStyles(LINK)), from, to)
            }
        }
    }
    return Dressed(text, pads.map { TextRange(start(it.start), end(it.end)) })
}

private val LINK = SpanStyle(color = Ink.accentText)

/** 行内代码的底：折了行的，每行各画一块 */
private fun DrawScope.codeBack(layout: TextLayoutResult, range: TextRange) {
    if (range.end > layout.layoutInput.text.length || range.collapsed) return
    val pad = 4.dp.toPx()
    val half = 10.dp.toPx()
    for (line in layout.getLineForOffset(range.start)..layout.getLineForOffset(range.end - 1)) {
        val from = maxOf(range.start, layout.getLineStart(line))
        val to = minOf(range.end, layout.getLineEnd(line, visibleEnd = true))
        if (from >= to) continue
        val left = layout.getBoundingBox(from).left - pad
        val right = layout.getBoundingBox(to - 1).right + pad
        val middle = (layout.getLineTop(line) + layout.getLineBottom(line)) / 2
        drawRoundRect(Ink.control, Offset(left, middle - half), Size(right - left, half * 2), CornerRadius(5.dp.toPx()))
    }
}

// ---- 新到的字淡入 ----

private class Arrival(val from: Int, val to: Int) {
    var born = 0L
}

private const val FADE_NANOS = 280_000_000L

/** 长出来的字用 0.28 秒淡进来。只在画的时候盖掉还没淡完的部分，不重新排字 */
@Composable
private fun Modifier.fadeTail(length: Int, fade: Fade, layout: () -> TextLayoutResult?): Modifier {
    val arrivals = remember { ArrayList<Arrival>() }
    val known = remember { intArrayOf(if (fade == Fade.ALL) 0 else length) }
    var now by remember { mutableLongStateOf(0L) }
    if (fade != Fade.NONE && length > known[0]) arrivals += Arrival(known[0], length)
    known[0] = length
    LaunchedEffect(length) {
        if (coroutineContext[MotionDurationScale]?.scaleFactor == 0f && arrivals.isNotEmpty()) {
            arrivals.clear()
            now = -1L - now // 换个数，让盖着的那一下重画
        }
        while (arrivals.isNotEmpty()) withFrameNanos { frame ->
            arrivals.forEach { if (it.born == 0L) it.born = frame }
            arrivals.removeAll { frame - it.born >= FADE_NANOS }
            now = frame
        }
    }
    if (arrivals.isEmpty()) return this
    return graphicsLayer { compositingStrategy = CompositingStrategy.Offscreen }.drawWithContent {
        drawContent()
        val time = now // 先读：还没开始淡的那几个字也要跟着它重画
        val at = layout() ?: return@drawWithContent
        val end = at.layoutInput.text.length
        for (it in arrivals) {
            if (it.from >= end) continue
            val left = if (it.born == 0L) 1f else 1f - (time - it.born).toFloat() / FADE_NANOS
            if (left > 0f) drawPath(at.getPathForRange(it.from, minOf(it.to, end)), Color.Black, left.coerceAtMost(1f), blendMode = BlendMode.DstOut)
        }
    }
}

// ---- 代码块 ----

@Composable
private fun CodeBlock(block: Block.Code, fade: Fade) {
    Column(Modifier.fillMaxWidth().face(Ink.raised, 18.dp, lit = Color(0x0FFFFFFF), rim = Color(0x0BFFFFFF))) {
        Row(
            Modifier.fillMaxWidth().height(38.dp)
                .drawBehind { drawRect(Ink.dim, Offset(0f, size.height - 1.dp.toPx()), Size(size.width, 1.dp.toPx())) }
                .padding(start = 16.dp, end = 4.dp),
            Arrangement.SpaceBetween, Alignment.CenterVertically,
        ) {
            Line(block.lang, Type.small, Ink.third, Modifier.weight(1f))
            CopyButton(block.text)
        }
        val text = remember(block) {
            buildAnnotatedString {
                append(block.text)
                for (t in highlight(block.text, block.lang)) addStyle(SpanStyle(color = TONES.getValue(t.tone)), t.start, t.end)
            }
        }
        var layout by remember { mutableStateOf<TextLayoutResult?>(null) }
        val scroll = rememberScrollState()
        // 不用横着滚的代码块不抢手势，在上面往右拖照样能回列表。
        val wide = scroll.maxValue in 1..<Int.MAX_VALUE
        Box(Modifier.fillMaxWidth().horizontalScroll(scroll, enabled = wide).padding(start = 16.dp, top = 12.dp, end = 16.dp, bottom = 14.dp)) {
            Text(text, Modifier.fadeTail(text.length, fade) { layout }, color = Color(0xFFCFD2DF), style = Type.mono, softWrap = false, onTextLayout = { layout = it })
        }
    }
}

private val TONES = mapOf(
    Tone.KEYWORD to Color(0xFFA9B4FF), Tone.STRING to Color(0xFF9FD0B4), Tone.NUMBER to Color(0xFFE2BF8E), Tone.COMMENT to Color(0xFF6C7082),
)

@Composable
private fun CopyButton(text: String) {
    val clipboard = LocalClipboard.current
    val scope = rememberCoroutineScope()
    var done by remember { mutableStateOf(false) }
    Row(
        Modifier.height(38.dp).tap("复制代码", radius = 14.dp, pressed = Ink.control) {
            scope.launch {
                clipboard.setClipEntry(ClipEntry(android.content.ClipData.newPlainText(null, text)))
                done = true
                delay(1600)
                done = false
            }
        }.padding(horizontal = 12.dp),
        Arrangement.spacedBy(6.dp), Alignment.CenterVertically,
    ) {
        Glyph(if (done) Icons.done else Icons.copy, 15.dp, Ink.second)
        Line(if (done) "已复制" else "复制", Type.small, Ink.second)
    }
}
