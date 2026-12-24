package dev.luoli.app.chat

import androidx.compose.animation.core.Animatable
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil3.compose.AsyncImage
import dev.luoli.app.core.CoreImage
import dev.luoli.app.core.LocalImages
import dev.luoli.app.core.SHOT
import dev.luoli.app.markdown.MarkdownView
import dev.luoli.app.ui.Avatar
import dev.luoli.app.ui.Glyph
import dev.luoli.app.ui.HER
import dev.luoli.app.ui.Icons
import dev.luoli.app.ui.Ink
import dev.luoli.app.ui.Line
import dev.luoli.app.ui.LocalClock
import dev.luoli.app.ui.Springs
import dev.luoli.app.ui.Type
import dev.luoli.app.ui.clockTime
import dev.luoli.app.ui.face
import dev.luoli.app.ui.runningLabel
import dev.luoli.app.ui.stepsLabel
import dev.luoli.app.ui.tap
import dev.luoli.app.ui.tookText
import dev.luoli.data.Ending
import dev.luoli.data.LiveReply
import dev.luoli.data.Phase
import dev.luoli.data.SentFiles
import dev.luoli.data.Step
import java.time.ZoneId
import kotlin.time.Duration
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** 点开一张图：画什么、小图此刻在屏幕哪里（转过屏就挪了，不在了时为空） */
class Opened(val picture: Picture, val from: () -> Rect?, val hide: (Boolean) -> Unit)

@Composable
fun DayRow(text: String) = Center(text, Ink.third)

@Composable
fun NoteRow(text: String) = Center(text, Ink.third)

@Composable
private fun Center(text: String, color: Color) = Box(Modifier.fillMaxWidth().padding(horizontal = 32.dp), Alignment.Center) {
    Text(text, color = color, style = Type.small, textAlign = TextAlign.Center)
}

/** 最底下的一行：最新的一批还没取到。[failed] 是取不到的原因，点一下再取 */
@Composable
fun TailRow(failed: String?, onRetry: () -> Unit) = Row(
    Modifier.fillMaxWidth().height(48.dp).padding(horizontal = 20.dp), Arrangement.spacedBy(12.dp, Alignment.CenterHorizontally), Alignment.CenterVertically,
) {
    if (failed == null) return@Row Line("加载中…", Type.small, Ink.third)
    Line("最新的消息读取失败：$failed", Type.small, Ink.warn, Modifier.weight(1f, fill = false))
    Box(Modifier.height(32.dp).face(Ink.control, 16.dp).tap("重试", pressed = Ink.selected, radius = 16.dp, floating = true, onClick = onRetry).padding(horizontal = 14.dp), Alignment.Center) {
        Line("重试", Type.small, Ink.text)
    }
}

@Composable
fun CutRow() {
    val line = Modifier.height(1.dp).background(Ink.accentText.copy(alpha = .22f))
    Row(Modifier.fillMaxWidth().padding(horizontal = 20.dp).height(20.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
        Box(line.weight(1f))
        Line("以下是新消息", Type.small, Ink.accentText)
        Box(line.weight(1f))
    }
}

// ---- 人说的 ----

@Composable
fun SaidRow(row: ChatRow.Said, group: Boolean, chat: ChatState, zone: ZoneId, onOpen: (Opened) -> Unit) {
    val time = clockTime(row.at, zone)
    // 有图的，引用行单独一个气泡放在图上面；没有图的写在字的气泡里。
    val above = row.quotes.takeIf { row.images.isNotEmpty() || row.text.isEmpty() }.orEmpty()
    val inside = if (above.isEmpty()) row.quotes else emptyList()
    if (row.mine) {
        // 一般一眨眼就收下了，过一秒还没有才写。
        var slow by remember { mutableStateOf(false) }
        LaunchedEffect(row.sending) {
            slow = false
            if (row.sending) delay(1000)
            slow = row.sending
        }
        Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp), Arrangement.spacedBy(4.dp), Alignment.End) {
            if (slow) Line("发送中", Type.small, Ink.third)
            else if (row.queued) Line("排队中", Type.small, Ink.accentText)
            else if (!row.joined) Line(time, Type.small, Ink.third)
            Column(if (row.flies) Modifier.flight(chat, row.key) else Modifier, Arrangement.spacedBy(4.dp), Alignment.End) {
                if (above.isNotEmpty()) Bubble("", above, mine = true)
                row.images.forEach { Shot(it, onOpen) }
                if (row.text.isNotEmpty()) Bubble(row.text, inside, mine = true)
            }
        }
        return
    }
    Box(Modifier.fillMaxWidth()) {
        if (group && !row.joined) Avatar(row.author, row.avatarUrl, 34.dp, Modifier.beside(), style = Type.second.copy(fontWeight = Type.title.fontWeight))
        Column(Modifier.fillMaxWidth().padding(start = if (group) 62.dp else 20.dp, end = 20.dp)) {
            if (!row.joined) Row(Modifier.padding(bottom = 4.dp), Arrangement.spacedBy(8.dp)) {
                if (group) Line(row.author, Type.small, Ink.second, Modifier.weight(1f, fill = false))
                Line(time, Type.small, Ink.third)
            }
            if (above.isNotEmpty()) Box(Modifier.padding(bottom = 4.dp)) { Bubble("", above, mine = false, full = group) }
            row.images.forEach { Shot(it, onOpen, Modifier.padding(bottom = 4.dp)) }
            if (row.text.isNotEmpty()) Bubble(row.text, inside, mine = false, full = group)
        }
    }
}

/** 群里每一条左边的头像：圆的上边和名字笔画的上边对齐。照中文字量的，英文名也用这个数，同一屏的头像才一样高 */
@Composable
private fun Modifier.beside() = offset(16.dp, with(LocalDensity.current) { 4.sp.toDp() })

@Composable
private fun Bubble(text: String, quotes: List<QuoteLine>, mine: Boolean, full: Boolean = false) = BoxWithConstraints {
    val color = if (mine) Ink.text.copy(alpha = .72f) else Ink.second
    // 引用行不决定气泡多宽，跟着字的宽度截断；字很短时留一个最小的宽度，免得只剩两三个字。
    Layout(
        contents = listOf({ quotes.forEach { Quoted(it, color) } }, { if (text.isNotEmpty()) Text(text, color = Ink.text, style = Type.body) }),
        Modifier.widthIn(max = if (full) maxWidth else minOf(maxWidth * .86f, 440.dp))
            .then(
                if (mine) Modifier.face(Ink.mine, 18.dp, lit = Color(0x1FFFFFFF), rim = Color.Transparent)
                else Modifier.face(Ink.raised, 18.dp, lit = Color(0x0FFFFFFF), rim = Color(0x09FFFFFF)),
            ).padding(horizontal = 14.dp, vertical = 9.dp),
    ) { (heads, bodies), constraints ->
        val loose = constraints.copy(minWidth = 0, minHeight = 0)
        val body = bodies.map { it.measure(loose) }
        val room = when {
            heads.isEmpty() -> 0
            body.isEmpty() -> constraints.maxWidth
            else -> minOf(constraints.maxWidth, 208.dp.roundToPx())
        }
        val head = heads.map { it.measure(loose.copy(maxWidth = maxOf(room, body.maxOfOrNull { b -> b.width } ?: 0))) }
        val gap = if (head.isEmpty() || body.isEmpty()) 0 else 4.dp.roundToPx()
        layout((head + body).maxOfOrNull { it.width } ?: 0, (head + body).sumOf { it.height } + gap) {
            var y = 0
            head.forEach {
                it.place(0, y)
                y += it.height
            }
            body.forEach { it.place(0, y + gap) }
        }
    }
}

/** 引用行：转发自谁、回复了哪一条。点了没有反应 */
@Composable
private fun Quoted(quote: QuoteLine, color: Color) = Line(
    quote.text, Type.second, color,
    if (!quote.reply) Modifier else Modifier.drawBehind { drawRect(color, Offset(0f, 4.dp.toPx()), Size(1.dp.toPx(), size.height - 8.dp.toPx()), alpha = .5f) }
        .padding(start = 9.dp),
)

/** 一张图。点开时同一张图长大，原来的位置空着 */
@Composable
private fun Shot(picture: Picture, onOpen: (Opened) -> Unit, modifier: Modifier = Modifier) {
    if (picture is Picture.Remote && picture.image.url.isEmpty()) return Line(
        "图片已丢失", Type.second, Ink.third,
        modifier.face(Ink.raised, 18.dp, lit = Color(0x0FFFFFFF), rim = Color(0x09FFFFFF)).padding(horizontal = 14.dp, vertical = 9.dp),
    )
    val at = remember { arrayOfNulls<LayoutCoordinates>(1) }
    var hidden by remember { mutableIntStateOf(0) }
    Box(
        modifier.size(SHOT).onGloballyPositioned { at[0] = it }
            .graphicsLayer { alpha = if (hidden > 0) 0f else 1f }
            .clip(RoundedCornerShape(16.dp)).background(Ink.raised)
            .drawWithContent {
                drawContent()
                val line = 1.dp.toPx()
                drawRoundRect(
                    Color(0x14FFFFFF), Offset(line / 2, line / 2), Size(size.width - line, size.height - line),
                    CornerRadius(16.dp.toPx() - line / 2), style = Stroke(line),
                )
            }
            .clickable(remember { MutableInteractionSource() }, indication = null, role = Role.Image) {
                onOpen(Opened(picture, { at[0]?.takeIf { it.isAttached }?.boundsInRoot()?.takeIf { !it.isEmpty } }) { hide -> hidden = if (hide) 1 else 0 })
            }.semantics { contentDescription = "查看大图" },
    ) {
        when (picture) {
            is Picture.Remote -> AsyncImage(CoreImage(picture.image.url), contentDescription = null, LocalImages.current, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
            is Picture.Local -> Image(remember(picture.image) { picture.image.small.asImageBitmap() }, contentDescription = null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
        }
    }
}

/** 刚发出的那句从输入框飞到自己的位置。只飞一次，滚走再滚回来不再飞 */
@Composable
private fun Modifier.flight(chat: ChatState, key: String): Modifier {
    val from = remember { chat.flights.remove(key) } ?: return this
    val left = remember { Animatable(1f) }
    LaunchedEffect(Unit) { left.animateTo(0f, Springs.pop(.001f)) }
    val far = remember { arrayOfNulls<Offset>(1) }
    return layout { measurable, constraints ->
        val placed = measurable.measure(constraints)
        layout(placed.width, placed.height) {
            // 要飞多远只在第一次排好时量，之后它跟着列表一起滚。
            if (far[0] == null) far[0] = coordinates?.let { from - it.positionInRoot() }
            placed.placeWithLayer(0, 0) {
                val d = far[0] ?: Offset.Zero
                translationX = d.x * left.value
                translationY = d.y * left.value
            }
        }
    }
}

// ---- 她说的 ----

@Composable
fun HersRow(row: ChatRow.Hers, group: Boolean, chat: ChatState, zone: ZoneId, onRetry: () -> Unit, onOpen: (Opened) -> Unit) {
    // 进行中新冒出来的往上浮一下。
    val rise = remember { Animatable(if (row.live != null && row.text.isEmpty()) 1f else 0f) }
    LaunchedEffect(Unit) { rise.animateTo(0f, Springs.soft(.01f)) }
    Box(
        Modifier.fillMaxWidth().graphicsLayer {
            alpha = 1f - rise.value.coerceIn(0f, 1f)
            translationY = rise.value * 10.dp.toPx()
        },
    ) {
        if (group) Box(Modifier.beside().size(34.dp).background(Ink.control, CircleShape), Alignment.Center) { Glyph(Icons.moon, 18.dp, Ink.moon) }
        Column(Modifier.fillMaxWidth().padding(start = if (group) 62.dp else 20.dp, end = 20.dp)) {
            if (group) Row(Modifier.padding(bottom = 2.dp), Arrangement.spacedBy(8.dp)) {
                Line(HER, Type.small, Ink.second)
                if (row.at != null) Line(clockTime(row.at, zone), Type.small, Ink.third)
            }
            val label = stepsText(row)
            Unfolding(
                open = chat.unfolded[row.key] == true,
                head = { toggle ->
                    if (label != null) StepsLine(label, running = row.live != null && row.live.phase != Phase.REPLYING, open = chat.unfolded[row.key] == true) {
                        chat.lift()
                        toggle()
                        chat.unfolded[row.key] = chat.unfolded[row.key] != true
                    }
                },
                panel = { StepsPanel(row.steps) },
            ) {
                if (row.text.isNotEmpty()) MarkdownView(row.text, live = row.live != null)
                row.images.forEach { Shot(it, onOpen, Modifier.padding(top = 8.dp)) }
                row.sent.forEachIndexed { i, sent -> Sent(sent, Modifier.padding(top = if (i > 0 || row.text.isNotEmpty() || row.images.isNotEmpty()) 8.dp else 2.dp)) }
                Ended(row, onRetry)
            }
        }
    }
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
    val turn = remember { Animatable(if (open) 90f else 0f) }
    LaunchedEffect(open) { turn.animateTo(if (open) 90f else 0f, Springs.pop(.1f)) }
    Row(
        Modifier.offset((-2).dp).height(32.dp)
            .clickable(remember { MutableInteractionSource() }, indication = null, role = Role.Button, onClick = onClick)
            .semantics { stateDescription = if (open) "已展开" else "已收起" },
        Arrangement.spacedBy(7.dp), Alignment.CenterVertically,
    ) {
        Glyph(Icons.think, 16.dp, color)
        Line(label, Type.second, color, Modifier.weight(1f, fill = false))
        Glyph(Icons.chevron, 14.dp, color, Modifier.graphicsLayer { rotationZ = turn.value })
    }
}

@Composable
private fun StepsPanel(steps: List<Step>) {
    Column(
        Modifier.fillMaxWidth().padding(top = 2.dp, bottom = 14.dp)
            .drawBehind { drawRect(Ink.selected, Offset(5.dp.toPx(), 4.dp.toPx()), Size(1.dp.toPx(), size.height - 8.dp.toPx())) }
            .padding(start = 16.dp),
    ) {
        val shown = steps.filterNot { it is Step.Thinking && it.text.isBlank() }
        if (shown.isEmpty()) Text("无思考内容", color = Ink.third, style = Type.second)
        shown.forEachIndexed { i, step ->
            when (step) {
                is Step.Thinking -> Text(step.text.trim(), Modifier.padding(bottom = if (i < shown.lastIndex) 8.dp else 0.dp), color = Ink.third, style = Type.second)
                is Step.Tool -> {
                    Row(Modifier.fillMaxWidth().heightIn(min = 28.dp), Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
                        Line(step.title, Type.second, Ink.second)
                        Line(step.summary ?: "", Type.second, Ink.third, Modifier.weight(1f))
                        if (step.ok == false) Line("出错", Type.small, Ink.warn)
                        step.took?.let { Line(tookText(it), Type.small, Ink.third) }
                    }
                    if (step.ok == false && step.error != null) Text(step.error!!, Modifier.padding(bottom = 6.dp), color = Ink.third, style = Type.small)
                }
            }
        }
    }
}

/** 她发出的文件，一次调用一份：一个文件一行，下面是她附的说明，再下面是没发出的。点了没有反应，所以不画成钮的样子 */
@Composable
private fun Sent(sent: SentFiles, modifier: Modifier) = Column(modifier, Arrangement.spacedBy(6.dp)) {
    if (sent.files.isNotEmpty()) Column(
        Modifier.face(Ink.raised, 18.dp, lit = Color(0x0FFFFFFF), rim = Color(0x09FFFFFF)).padding(horizontal = 14.dp, vertical = 6.dp),
    ) {
        sent.files.forEach { file ->
            Row(Modifier.heightIn(min = 30.dp), Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
                Glyph(Icons.file, 16.dp, Ink.third)
                Line(file.name, Type.second, Ink.textRead, Modifier.weight(1f, fill = false))
                Line(listOfNotNull(file.size.ifEmpty { null }, "未保存".takeIf { !file.saved }).joinToString(" · "), Type.small, Ink.third)
            }
        }
    }
    sent.caption?.let { Text(it, color = Ink.textRead, style = Type.reply) }
    sent.failed.forEach { file ->
        Column {
            Line("未发送 · ${file.url}", Type.second, Ink.third)
            Text(file.reason, color = Ink.third, style = Type.small)
        }
    }
}

/** 没有好好说完的：中止的写一句，出错的写原因、能重试 */
@Composable
private fun Ended(row: ChatRow.Hers, onRetry: () -> Unit) {
    if (row.live != null || row.ending == Ending.DONE) return
    if (row.ending == Ending.ABORTED) return Text("已中止", Modifier.padding(top = 6.dp), color = Ink.third, style = Type.small)
    Column(Modifier.padding(top = 6.dp), Arrangement.spacedBy(8.dp)) {
        Text(listOfNotNull("回复出错中断", row.error).joinToString("："), color = Ink.warn, style = Type.small)
        if (row.canRetry) RetryButton(onRetry)
    }
}

@Composable
fun RetryButton(onClick: () -> Unit) =
    Box(Modifier.height(36.dp).face(Ink.control, 18.dp).tap("重试", pressed = Ink.selected, radius = 18.dp, onClick = onClick).padding(horizontal = 16.dp), Alignment.Center) {
        Line("重试", Type.second, Ink.text)
    }

/**
 * 一行头、点开的一块、下面的正文。点开时一次排好，正文从原来的地方滑下去，点开的那块同时淡进来：
 * 每一帧只挪位置，不重新排字。列表里后面的行由列表自己滑（animateItem）。
 */
@Composable
private fun Unfolding(
    open: Boolean,
    head: @Composable (toggle: () -> Unit) -> Unit,
    panel: @Composable () -> Unit,
    body: @Composable () -> Unit,
) {
    val scope = rememberCoroutineScope()
    val slide = remember { Slide() }
    val enter = remember { Animatable(1f) }
    val toggle: () -> Unit = {
        slide.begin()
        scope.launch { slide.run() }
        scope.launch {
            enter.snapTo(0f)
            enter.animateTo(1f, Springs.soft(.01f))
        }
    }
    Layout(
        contents = listOf({ head(toggle) }, { if (open) panel() }, { Column(Modifier.fillMaxWidth()) { body() } }),
        Modifier.fillMaxWidth(),
    ) { (heads, panels, bodies), constraints ->
        val loose = constraints.copy(minHeight = 0, minWidth = 0)
        val a = heads.map { it.measure(loose) }
        val b = panels.map { it.measure(loose) }
        val c = bodies.map { it.measure(loose) }
        val top = a.sumOf { it.height } + if (a.isEmpty()) 0 else 4.dp.roundToPx()
        val under = top + b.sumOf { it.height }
        layout(constraints.maxWidth, under + c.sumOf { it.height }) {
            a.forEach { it.place(0, 0) }
            b.forEach {
                it.placeWithLayer(0, top) {
                    alpha = enter.value.coerceIn(0f, 1f)
                    translationY = (1f - enter.value) * -8.dp.toPx()
                }
            }
            slide.place(under)
            c.forEach { it.placeWithLayer(0, under) { translationY = slide.offset } }
        }
    }
}

/** 从点下时的位置滑到新的位置 */
private class Slide {
    private val left = Animatable(0f)
    private var at = 0
    private var from: Float? = null
    private var distance = 0f
    val offset get() = distance * left.value

    fun begin() {
        from = at + offset
    }

    suspend fun run() {
        left.snapTo(1f)
        left.animateTo(0f, Springs.soft(.001f))
    }

    fun place(y: Int) {
        from?.let { distance = it - y }
        from = null
        at = y
    }
}
