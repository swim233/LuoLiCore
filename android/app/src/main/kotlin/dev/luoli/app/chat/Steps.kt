package dev.luoli.app.chat

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.AnimationVector1D
import androidx.compose.animation.core.spring
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableIntState
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import dev.luoli.app.ui.Glyph
import dev.luoli.app.ui.Icons
import dev.luoli.app.ui.Ink
import dev.luoli.app.ui.Line
import dev.luoli.app.ui.LocalClock
import dev.luoli.app.ui.Springs
import dev.luoli.app.ui.Type
import dev.luoli.app.ui.face
import dev.luoli.app.ui.resultLabel
import dev.luoli.app.ui.runningLabel
import dev.luoli.app.ui.stepsLabel
import dev.luoli.app.ui.tap
import dev.luoli.app.ui.tookText
import dev.luoli.data.LiveReply
import dev.luoli.data.Param
import dev.luoli.data.Phase
import dev.luoli.data.Step
import dev.luoli.data.ToolDetail
import kotlin.math.abs
import kotlin.math.roundToInt
import kotlin.time.Duration
import kotlinx.coroutines.delay

/* 她怎么想的、用了哪些工具：收成一行，点开是一步一步的，工具还能再点开看参数和结果。 */

@Composable
fun Steps(row: ChatRow.Hers, chat: ChatState, onOpen: (Opened) -> Unit) {
    val label = stepsText(row) ?: return
    val open = chat.unfolded[row.key] == true
    Box(Modifier.padding(bottom = 4.dp)) {
        StepsLine(label, running = row.live != null && row.live.phase != Phase.REPLYING, open) {
            chat.hold()
            chat.unfolded[row.key] = !open
        }
    }
    Fold(open, chat, fades = true) { StepsPanel(row, chat, onOpen) }
}

/** 正在做的写那一步，做完的收成一行 */
@Composable
private fun stepsText(row: ChatRow.Hers): String? {
    val live = row.live ?: return stepsLabel(row.steps)
    return runningLabel(live, thinkingFor(live)) ?: stepsLabel(row.steps)
}

/** 这一次想了多久，每秒走一下。第一次从回复开始算，之后的从看到它开始想算 */
@Composable
private fun thinkingFor(live: LiveReply): Duration {
    if (live.phase != Phase.THINKING) return Duration.ZERO
    val clock = LocalClock.current
    val turn = live.steps.count { it is Step.Tool }
    val since = remember(turn) { if (turn == 0) live.startedAt else clock.now() }
    var passed by remember(turn) { mutableIntStateOf(0) }
    LaunchedEffect(turn) {
        while (true) {
            passed = (clock.now() - since).inWholeSeconds.toInt().coerceAtLeast(0)
            delay(200)
        }
    }
    return with(Duration) { passed.seconds }
}

@Composable
private fun StepsLine(label: String, running: Boolean, open: Boolean, onClick: () -> Unit) {
    val color = if (running) Ink.accentText else Ink.third
    Row(
        Modifier.offset((-2).dp).height(32.dp).unfolds(open, onClick),
        Arrangement.spacedBy(7.dp), Alignment.CenterVertically,
    ) {
        Glyph(Icons.think, 16.dp, color)
        Line(label, Type.second, color, Modifier.weight(1f, fill = false))
        Arrow(open, color)
    }
}

@Composable
private fun Modifier.unfolds(open: Boolean, onClick: () -> Unit) =
    pointerInput(Unit) {
        // 往左划过的不算点。只拦松手那一下，途中的都不接：往右拖回列表、竖着滚还要用。
        awaitEachGesture {
            val down = awaitFirstDown(requireUnconsumed = false)
            var left = false
            while (true) {
                val change = awaitPointerEvent(PointerEventPass.Initial).changes.firstOrNull { it.id == down.id } ?: break
                if (!change.pressed && left) change.consume()
                val (dx, dy) = change.position - down.position
                if (-dx > viewConfiguration.touchSlop && -dx > abs(dy)) left = true
                // 列表接走了的，松手也归它。
                if (awaitPointerEvent(PointerEventPass.Final).changes.any { it.isConsumed } || !change.pressed) break
            }
        }
    }.clickable(remember { MutableInteractionSource() }, indication = null, role = Role.Button, onClick = onClick)
        .semantics { stateDescription = if (open) "已展开" else "已收起" }

@Composable
private fun Arrow(open: Boolean, color: Color) {
    val turn = remember { Animatable(if (open) 90f else 0f) }
    LaunchedEffect(open) { turn.animateTo(if (open) 90f else 0f, Springs.pop(.1f)) }
    Glyph(Icons.chevron, 14.dp, color, Modifier.graphicsLayer { rotationZ = turn.value })
}

@Composable
private fun StepsPanel(row: ChatRow.Hers, chat: ChatState, onOpen: (Opened) -> Unit) {
    Column(
        Modifier.fillMaxWidth().padding(top = 2.dp, bottom = 14.dp)
            .drawBehind { drawRect(Ink.selected, Offset(5.dp.toPx(), 4.dp.toPx()), Size(1.dp.toPx(), size.height - 8.dp.toPx())) }
            .padding(start = 16.dp),
    ) {
        val shown = row.steps.filterNot { it is Step.Thinking && it.text.isBlank() }
        if (shown.isEmpty()) Text("无思考内容", color = Ink.third, style = Type.second)
        var tools = 0
        shown.forEachIndexed { i, step ->
            when (step) {
                is Step.Thinking -> Text(step.text.trim(), Modifier.padding(bottom = if (i < shown.lastIndex) 8.dp else 0.dp), color = Ink.third, style = Type.second)
                is Step.Tool -> {
                    // 进行中的写进历史以后还是这一个。照第几个认的话，重试去掉几步就认错了。
                    val key = "${row.key}/${step.id.ifEmpty { "$tools" }}"
                    tools++
                    key(key) { Tool(step, key, chat, onOpen) }
                }
            }
        }
    }
}

// ---- 一个工具 ----

/** 先露出几行，多的点「显示全部」 */
private const val PARAM_LINES = 4
private const val RESULT_LINES = 10

private val THUMB = DpSize(104.dp, 78.dp)

@Composable
private fun Tool(step: Step.Tool, key: String, chat: ChatState, onOpen: (Opened) -> Unit) {
    val open = chat.unfolded[key] == true
    val head = remember { arrayOfNulls<LayoutCoordinates>(1) }
    var cut by remember { mutableStateOf(false) }
    Row(
        Modifier.fillMaxWidth().height(36.dp).onGloballyPositioned { head[0] = it }.unfolds(open) {
            chat.hold()
            chat.unfolded[key] = !open
        },
        Arrangement.spacedBy(8.dp), Alignment.CenterVertically,
    ) {
        Line(step.title, Type.second, Ink.second)
        Text(
            step.summary ?: "", Modifier.weight(1f), color = Ink.third, style = Type.second,
            maxLines = 1, softWrap = false, overflow = TextOverflow.Ellipsis, onTextLayout = { cut = it.hasVisualOverflow },
        )
        if (step.ok == false) Line("出错", Type.small, Ink.warn)
        step.took?.let { Line(tookText(it), Type.small, Ink.third) }
        Arrow(open, Ink.third)
    }
    Fold(
        open, chat,
        Modifier.face(Ink.raised, 18.dp, lit = Color(0x0FFFFFFF), rim = Color(0x09FFFFFF)), gap = 8.dp,
        // 收着时露着出错原因的第一行，点开就换成完整的。
        closed = { if (step.ok == false) step.error?.let { Text(it, Modifier.padding(bottom = 6.dp), color = Ink.third, style = Type.small) } },
        onClosed = { chat.whole.remove(key) },
    ) {
        val whole = chat.whole[key] == true
        val more = remember { More(whole, came = step.ok != null) }
        LaunchedEffect(whole) { more.go(whole, chat) }
        val detail = step.detail
        Column(Modifier.fillMaxWidth().padding(start = 12.dp, top = 10.dp, end = 12.dp)) {
            Fold(step.ok == false, chat, fades = true) {
                Box(PART) { Clipped(AnnotatedString(detail.reason ?: "（没有错误说明）"), RESULT_LINES, more.result, more) }
            }
            // 摘要里已经写着的不再写一遍；那一行放不下、省略了一截的照写。
            if (detail.params.isNotEmpty() && (!detail.told || cut)) Params(detail.params, more)
            Fold(step.ok != null, chat, fades = true, shown = more.came, closed = { Text("正在调用…", PART, color = Ink.third, style = Type.second) }) {
                if (step.ok == true) Result(detail, more)
            }
            MoreButton(more, whole) {
                chat.hold()
                // 工具那一行已经滚到上面去了的，收起时钮留在原处，上面的落下来；不然眼前的会一下换成后面的消息。
                val top = head[0]?.takeIf { it.isAttached }?.positionInRoot()?.y ?: 0f
                if (!more.shown.isRunning) more.stays = whole && top < (chat.scroll?.layoutInfo?.beforeContentPadding ?: 0)
                chat.whole[key] = !whole
            }
            Fold(detail.images.isNotEmpty(), chat, fades = true) {
                FlowRow(PART, Arrangement.spacedBy(8.dp), Arrangement.spacedBy(8.dp)) {
                    detail.images.forEach {
                        if (it.url.isNotEmpty()) Shot(Picture.Remote(it), onOpen, size = THUMB)
                        else Box(Modifier.size(THUMB).background(Ink.control, RoundedCornerShape(16.dp)), Alignment.Center) { Line("图片已丢失", Type.small, Ink.third) }
                    }
                }
            }
        }
    }
}

/** 每一段下面都留这么多空 */
private val PART = Modifier.padding(bottom = 10.dp)

@Composable
private fun Params(params: List<Param>, more: More) = Column(PART) {
    Line("参数", Type.small, Ink.third)
    val text = remember(params) {
        buildAnnotatedString {
            params.forEachIndexed { i, (key, value) ->
                if (i > 0) append('\n')
                if (key != null) withStyle(SpanStyle(color = Ink.third)) { append("$key: ") }
                append(value)
            }
        }
    }
    Clipped(text, PARAM_LINES, more.params, more)
}

@Composable
private fun Result(detail: ToolDetail, more: More) {
    val text = detail.result?.text.orEmpty()
    if (text.isBlank() && detail.images.isNotEmpty()) return
    Column(PART) {
        detail.result?.let { Line(resultLabel(it), Type.small, Ink.third) }
        if (text.isBlank()) Text("（无）", color = Ink.third, style = Type.second)
        else Clipped(remember(text) { AnnotatedString(text) }, RESULT_LINES, more.result, more)
    }
}

/** 参数、结果共用的一个「显示全部」 */
private class More(whole: Boolean, came: Boolean) {
    /** 结果、出错原因露出来多少：刚到的从 0 长到 1 */
    val came = Animatable(if (came) 1f else 0f)
    /** 截住的那些露出来多少，0 到 1 */
    val shown = Animatable(if (whole) 1f else 0f)
    /** 两段各截掉多高（像素），没截的是 0。排字时才知道 */
    val params = mutableIntStateOf(0)
    val result = mutableIntStateOf(0)
    /** 钮露出来多少：参数截住了的一直在，只有结果截住的跟着结果一起出来 */
    val button get() = if (params.intValue > 0) 1f else if (result.intValue > 0) came.value.coerceIn(0f, 1f) else 0f
    /** 收起时下面的不动，上面的落下来 */
    var stays = false

    fun of(cut: Int) = (cut * shown.value).roundToInt()

    suspend fun go(whole: Boolean, chat: ChatState) {
        val goal = if (whole) 1f else 0f
        if (shown.value == goal) return
        fun height() = of(params.intValue) + of(result.intValue)
        var was = height()
        chat.fold {
            shown.animateTo(goal, ALL) {
                val now = height()
                if (stays) chat.scroll?.dispatchRawDelta((now - was).toFloat())
                was = now
            }
        }
    }
}

@Composable
private fun MoreButton(more: More, whole: Boolean, onClick: () -> Unit) = Box(
    // 上面几段先排，排到这里已经知道截没截住：不会晚一帧才冒出来。
    Modifier.graphicsLayer {
        alpha = more.button
        clip = alpha < 1f
    }.layout { measurable, constraints ->
        if (more.button == 0f) return@layout layout(0, 0) {}
        val placed = measurable.measure(constraints)
        layout(placed.width, (placed.height * more.button).roundToInt()) { placed.place(0, 0) }
    }.then(PART),
) {
    val name = if (whole) "收起" else "显示全部"
    Box(Modifier.height(30.dp).face(Ink.control, 15.dp).tap(name, pressed = Ink.selected, radius = 15.dp, floating = true, onClick = onClick).padding(horizontal = 14.dp), Alignment.Center) {
        Line(name, Type.small, Ink.text)
    }
}

/** 一段能选中复制的字，先露出 [lines] 行，还有多的最后一行往下淡出。整段只排一次，露出多少只是裁到哪里；截掉多高记在 [cut] */
@Composable
private fun Clipped(text: AnnotatedString, lines: Int, cut: MutableIntState, more: More) {
    val laid = remember { arrayOfNulls<TextLayoutResult>(1) }
    Layout(
        { SelectionContainer { Text(text, color = Ink.second, style = Type.second, onTextLayout = { laid[0] = it }) } },
        Modifier.clipToBounds().drawWithContent {
            drawContent()
            val veil = 1f - more.shown.value
            if (cut.intValue == 0 || veil <= 0f) return@drawWithContent
            val line = Type.second.lineHeight.toPx()
            drawRect(Brush.verticalGradient(listOf(Ink.raised.copy(alpha = 0f), Ink.raised), size.height - line, size.height), Offset(0f, size.height - line), alpha = veil)
        },
    ) { (words), constraints ->
        val placed = words.measure(constraints.copy(minHeight = 0))
        val short = laid[0]?.takeIf { it.lineCount > lines }?.getLineBottom(lines - 1)?.roundToInt() ?: placed.height
        cut.intValue = placed.height - short
        layout(placed.width, short + more.of(placed.height - short)) { placed.place(0, 0) }
    }
}

// ---- 展开、收起 ----

private val UNFOLD = Springs.soft(.0002f)
/** 「显示全部」一动几千像素，冲过头一点点也有十几个像素，所以不带回弹 */
private val ALL = spring(dampingRatio = 1f, stiffness = 300f, visibilityThreshold = .0002f)

/**
 * 点开的一块。里面的字只在点的那一下排一次，之后每一帧只改这一块占多高，多出来的裁掉；下面的步骤、正文、
 * 列表里后面的行本来就挨着它排，所以跟它一起走，不会有先有后，贴着底收起时整块也是慢慢落下去的。
 * [closed] 是收着时露着的，和点开的在同一个位置换。[gap] 是点开以后下面留的空。[shown] 是露出来多少，别的要跟着它走时从外面给。
 */
@Composable
private fun Fold(
    open: Boolean, chat: ChatState, modifier: Modifier = Modifier, gap: Dp = 0.dp, fades: Boolean = false,
    shown: Animatable<Float, AnimationVector1D> = remember { Animatable(if (open) 1f else 0f) },
    closed: @Composable () -> Unit = {}, onClosed: () -> Unit = {}, content: @Composable () -> Unit,
) {
    LaunchedEffect(open) {
        val goal = if (open) 1f else 0f
        if (shown.value == goal) return@LaunchedEffect
        chat.fold { shown.animateTo(goal, UNFOLD) }
        if (!open) onClosed()
    }
    // 走完才拿掉一边，途中两边都在。
    val whole by remember { derivedStateOf { shown.value == 1f } }
    val none by remember { derivedStateOf { shown.value == 0f } }
    Layout(
        contents = listOf(
            { if (!open || !whole) closed() },
            {
                if (open || !none) Box(
                    modifier.clipToBounds().layout { measurable, constraints ->
                        val placed = measurable.measure(constraints)
                        layout(placed.width, (placed.height * shown.value).roundToInt().coerceAtLeast(0)) { placed.place(0, 0) }
                    },
                ) { content() }
            },
        ),
    ) { (before, after), constraints ->
        val loose = constraints.copy(minHeight = 0)
        val k = shown.value
        val a = before.map { it.measure(loose) }
        val b = after.map { it.measure(loose) }
        val height = a.sumOf { it.height } * (1f - k) + b.sumOf { it.height } + if (b.isEmpty()) 0f else gap.toPx() * k
        layout(constraints.maxWidth, height.roundToInt().coerceAtLeast(0)) {
            a.forEach { it.placeWithLayer(0, 0) { alpha = (1f - 2f * shown.value).coerceIn(0f, 1f) } }
            b.forEach { it.placeWithLayer(0, 0) { if (fades) alpha = shown.value.coerceIn(0f, 1f) } }
        }
    }
}
