package dev.luoli.app.chat

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.EaseIn
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.MotionDurationScale
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import dev.luoli.app.morph.Morph
import dev.luoli.app.ui.Glyph
import dev.luoli.app.ui.Icons
import dev.luoli.app.ui.Ink
import dev.luoli.app.ui.Line
import dev.luoli.app.ui.LocalClock
import dev.luoli.app.ui.Springs
import dev.luoli.app.ui.Type
import dev.luoli.app.ui.control
import dev.luoli.app.ui.tap
import dev.luoli.data.Kind
import dev.luoli.data.LiveReply
import java.time.ZoneId
import kotlin.coroutines.coroutineContext
import kotlin.math.exp
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

private val ROOM = 20.dp // 最后一条和输入框之间留的空：离底不超过它，最后一条就整个露着

private const val FAR = 1_000_000 // 要滚到最底下时给的偏移，列表自己会停在底

/** 对话的正文：一条条消息，滚到哪、看到哪、贴着底追新的字 */
@Composable
fun MessageList(
    chat: ChatState, live: LiveReply?, statusBar: Dp, control: Dp, height: Dp, morph: Morph, keyboard: () -> Float, onOpen: (Opened) -> Unit,
) {
    val clock = LocalClock.current
    val zone = remember { ZoneId.systemDefault() }
    val group = chat.kind == Kind.GROUP
    LaunchedEffect(chat, chat.id) { chat.follow() }
    LaunchedEffect(chat) { chat.settle() }

    val thread = chat.kept ?: chat.thread
    val items = thread?.messages.orEmpty()
    val outgoing = chat.outgoing.toList()
    val empty = items.isEmpty() && outgoing.isEmpty()
    val middle = Modifier.middle(statusBar + 68.dp, control, keyboard)
    if (!chat.entered || chat.id != null && empty && thread?.error == null && thread?.loading != false) return Waiting(middle)
    if (chat.id != null && empty) return Hollow(thread?.error, chat::refresh, middle)
    // 新对话的空页：发出第一句时往上飘走。
    val fresh = remember { empty }
    val gone = remember { Animatable(0f) }
    LaunchedEffect(empty) { if (!empty) gone.animateTo(1f, tween(260, easing = EaseIn)) }
    if (fresh && gone.value < 1f) Hollow(
        null, {},
        Modifier.graphicsLayer {
            alpha = 1f - gone.value
            translationY = -40.dp.toPx() * gone.value
            scaleX = 1f - .1f * gone.value
            scaleY = scaleX
        }.then(middle),
    )
    if (empty) return
    if (chat.scroll == null && !chat.reached && outgoing.isEmpty()) return Waiting(middle)

    val rows = remember(items, live, outgoing, chat.readSeq) { chatRows(chat.kind, items, live, outgoing, chat.readSeq, clock.now(), zone) }
    val density = LocalDensity.current
    val scroll = chat.scroll ?: with(density) {
        // 第 0 项是顶上给键盘让的空，所以都多一。分隔线停在标题栏下面一点，上面留半条旧的，看得出接着哪里。
        val cut = rows.indexOfFirst { it is ChatRow.Cut }
        val state = if (cut >= 0 && !chat.stick) LazyListState(cut + 1, -28.dp.roundToPx()) else LazyListState(rows.size, FAR)
        state.also { chat.scroll = it }
    }

    // 自己发出一句就回到最底下。离得近时由下面的 Chase 滑过去（直接跳会把几行的位移动画清掉），太远才先跳。
    val lastSent = remember { mutableStateOf(outgoing.lastOrNull()?.key) }
    SideEffect {
        val key = outgoing.lastOrNull()?.key
        val far = scroll.distanceToEnd() > scroll.layoutInfo.viewportSize.height
        if (key != null && key != lastSent.value && far) scroll.requestScrollToItem(rows.size, FAR)
        lastSent.value = key
    }
    // 照 key 认，不照第几项：历史刚换过、列表还没重新排的那一刻，第几项对不上。
    val seqs by rememberUpdatedState(remember(rows) { rows.associate { it.key to (it.seq ?: 0) } })
    KeepPlace(scroll, rows)
    Rest(chat, scroll, morph) { seqs }
    Chase(chat, scroll)
    Look(chat, scroll, morph) { seqs }

    val watch = remember(chat, scroll) {
        object : NestedScrollConnection {
            // 真的翻动了才算：一屏放得下时，手指怎么拖都还在底下。
            override fun onPostScroll(consumed: Offset, available: Offset, source: NestedScrollSource): Offset {
                if (source == NestedScrollSource.UserInput && consumed.y > 0f) chat.lift()
                if (consumed.y < 0f && scroll.distanceToEnd() <= with(density) { ROOM.toPx() }) chat.toEnd()
                return Offset.Zero
            }
        }
    }
    LazyColumn(
        Modifier.fillMaxSize().nestedScroll(watch).testTag("messages"), scroll,
        contentPadding = PaddingValues(top = statusBar + 72.dp, bottom = control + ROOM),
        verticalArrangement = Arrangement.Bottom,
    ) {
        // 键盘把整块往上推，最上面的几条要能再往下拉出来。
        item("top") {
            Column(Modifier.fillMaxWidth()) {
                Spacer(Modifier.layout { it, c -> it.measure(c).let { p -> layout(p.width, keyboard().toInt() + chat.spare) { p.place(0, 0) } } })
                val older = if (thread?.error != null) "更早的消息读取失败" else if (thread?.loading == true && thread.hasMore) "加载中…" else null
                if (older != null) Box(
                    Modifier.fillMaxWidth().height(36.dp).tap(enabled = thread?.error != null, onClick = chat::loadOlder), Alignment.Center,
                ) { Line(older, Type.small, Ink.third) }
            }
        }
        itemsIndexed(rows, key = { _, row -> row.key }, contentType = { _, row -> row::class }) { i, row ->
            val gap = if (i == 0) 0 else gapBefore(row, rows[i - 1], group)
            // 有东西在展开、收起时，后面的行挨着它走，不另外滑。三个都空着的话正滑到一半的会一下到头，所以留一个不起眼的。
            val folding = chat.folding > 0
            Box(
                Modifier.animateItem(fadeInSpec = if (folding) snap() else null, placementSpec = if (folding) null else Springs.slide, fadeOutSpec = null).padding(top = gap.dp).fillMaxWidth(),
            ) {
                when (row) {
                    is ChatRow.Day -> DayRow(row.text)
                    is ChatRow.Note -> NoteRow(row.text)
                    is ChatRow.Cut -> CutRow()
                    is ChatRow.Said -> SaidRow(row, group, chat, zone, onOpen)
                    is ChatRow.Hers -> HersRow(row, group, chat, zone, onRetry = chat::retry, onOpen)
                }
            }
        }
        chat.late?.let { late -> item("tail") { Box(Modifier.padding(top = 12.dp)) { TailRow(late.failed, chat::refresh) } } }
    }
    val unread = unreadAfter(rows, chat.kind, chat.seen)
    val far by remember(scroll, height) { derivedStateOf { scroll.distanceToEnd() > with(density) { height.toPx() } / 3 } }
    val hidden by remember(scroll) { derivedStateOf { scroll.distanceToEnd() > with(density) { ROOM.toPx() } } }
    // 打开时等换屏停稳、露着的都算看过了再说：途中还不知道下面有没有没看过的。
    var opened by remember(scroll) { mutableStateOf(false) }
    LaunchedEffect(scroll) {
        snapshotFlow { morph.resting && morph.opening }.first { it }
        repeat(2) { withFrameNanos {} }
        opened = true
    }
    Box(Modifier.fillMaxSize()) {
        // 离底不远也可能有没看过的藏在下面，如从后台回来时：同样给钮。贴着底时正在往下追，不给。
        JumpDown(opened && !chat.stick && (far || unread > 0 && hidden), unread, Modifier.align(Alignment.BottomEnd).padding(end = 16.dp, bottom = control + 16.dp)) {
            val info = scroll.layoutInfo
            // 太远的先跳到近处，再滑到底。
            if ((info.visibleItemsInfo.lastOrNull()?.index ?: 0) < info.totalItemsCount - 24) scroll.requestScrollToItem(info.totalItemsCount - 16)
            chat.toEnd()
        }
    }
}

/**
 * 取到更早的一批以后，眼前的消息留在原地。列表自己认最上面露着的那一项，两种时候认不对：露着的是顶上那个空、或者日期挪到了
 * 更早的消息前面；露着的是原来最早的那条，它并进了前面同一个人的话里，名字没了，自己矮了一截。这时改认它下面的一条。
 * 露着的正好是「以下是新消息」，而它挪到了别处，也一样。
 */
@Composable
private fun KeepPlace(scroll: LazyListState, rows: List<ChatRow>) {
    val oldest = rows.firstOrNull { it.seq != null }?.key
    val before = remember(scroll) { mutableStateOf(oldest) }
    SideEffect {
        val was = before.value
        val shown = scroll.layoutInfo.visibleItemsInfo
        val lead = shown.firstOrNull { it.index == scroll.firstVisibleItemIndex }?.key as String?
        val moved = lead != null && lead.startsWith("cut:") && rows.none { it.key == lead }
        if (was == oldest && !moved) return@SideEffect
        before.value = oldest
        val places = rows.withIndex().associate { (i, row) -> row.key to i + 1 }
        val top = shown.firstOrNull()?.key
        if (!moved && top != was && top in places) return@SideEffect
        val here = shown.filter { it.key in places && (!moved || it.index > scroll.firstVisibleItemIndex) }
        val held = here.firstOrNull { it.key != was } ?: here.firstOrNull() ?: return@SideEffect
        scroll.requestScrollToItem(places.getValue(held.key as String), -held.offset)
    }
}

/**
 * 停在最底下就是贴着底，不管是怎么到那里的：一屏放得下的没有可滚的，从后台回来、来的都露着，也算。
 * 还有没看过的没取到时不算：手上的最后一条不是真的最底下，它们一到就会被直接追过去。
 * 停一小会儿才认，正在展开、收起的停稳了再说：点开思考时先是在底下，接着才慢慢长高。
 */
@Composable
private fun Rest(chat: ChatState, scroll: LazyListState, morph: Morph, seqs: () -> Map<String, Int>) {
    val room = with(LocalDensity.current) { ROOM.toPx() }
    LaunchedEffect(chat, scroll) {
        // 点下的那一刻那一行正好没了，就不会动起来：过几帧不再等，否则以后停在底下也不认。
        launch {
            snapshotFlow { chat.held }.collectLatest { held ->
                if (!held) return@collectLatest
                repeat(3) { withFrameNanos {} }
                chat.held = false
            }
        }
        snapshotFlow {
            if (chat.stick || chat.held || chat.folding > 0 || !chat.watched || chat.owed || !morph.resting || !morph.opening || scroll.isScrollInProgress) return@snapshotFlow false
            // 画着的是最新的：手上换了一批、还在往前取的时候，画着的是旧的，底下也是旧的底下。没有序号的是还在进行的回复、刚发出的，本来就在最后。
            val last = scroll.layoutInfo.visibleItemsInfo.lastOrNull()?.let { seqs()[it.key] } ?: return@snapshotFlow false
            scroll.distanceToEnd() <= room && (last == 0 || last >= (chat.thread?.messages?.lastSeq() ?: 0))
        }.collectLatest { still ->
            if (!still) return@collectLatest
            delay(250)
            chat.stick = true
        }
    }
}

/** 贴着底时追着底走：新的字先长在屏幕下面，再一帧一帧赶上，不会一跳一行。看不见时不追 */
@Composable
private fun Chase(chat: ChatState, scroll: LazyListState) = LaunchedEffect(chat, scroll) {
    // 到了底，上面占住的空去掉也看不出来；留着的话往上翻会翻到一片空的。
    launch { snapshotFlow { chat.spare > 0 && chat.stick && chat.folding == 0 && scroll.distanceToEnd() <= .5f }.collect { if (it) chat.spare = 0 } }
    snapshotFlow { chat.stick && chat.watched && scroll.distanceToEnd() > .5f }.distinctUntilChanged().collectLatest { behind ->
        if (!behind) return@collectLatest
        val still = coroutineContext[MotionDurationScale]?.scaleFactor == 0f
        var last = withFrameNanos { it }
        while (true) {
            val far = scroll.distanceToEnd()
            if (far <= .5f) break
            val step = if (still) far else withFrameNanos { now ->
                val passed = (now - last) / 1e9f
                last = now
                maxOf(1f, far * (1f - exp(-13.4f * passed.coerceAtMost(.05f))))
            }
            if (scroll.dispatchRawDelta(step) == 0f) break
        }
    }
}

/** 看到哪了：换屏停稳、看得见的时候，露在输入框上面的都算看过：短的要整条露出来，长的露出开头一截。 */
@Composable
private fun Look(chat: ChatState, scroll: LazyListState, morph: Morph, seqs: () -> Map<String, Int>) {
    val density = LocalDensity.current
    LaunchedEffect(chat, scroll) {
        snapshotFlow {
            if (!chat.watched || !morph.resting || !morph.opening) return@snapshotFlow 0
            val info = scroll.layoutInfo
            // 底下留的空是输入框的高加 ROOM，见 LazyColumn 的 contentPadding。
            val line = with(density) { if (scroll.distanceToEnd() <= ROOM.toPx()) Float.MAX_VALUE else info.viewportEndOffset - info.afterContentPadding + ROOM.toPx() }
            val enough = with(density) { 64.dp.toPx() }
            info.visibleItemsInfo.filter { it.offset + minOf(it.size.toFloat(), enough) <= line }.maxOfOrNull { seqs()[it.key] ?: 0 } ?: 0
        }.distinctUntilChanged().collect { seq -> if (seq > 0) chat.saw(seq) }
    }
    // 往上翻到快到头了就再取一批。取完还是快到头，就接着取：认的是最早那一条变没变。
    LaunchedEffect(chat, scroll) {
        snapshotFlow {
            val now = chat.thread
            if (!morph.resting || now?.hasMore != true || now.error != null) return@snapshotFlow null
            val top = scroll.layoutInfo.visibleItemsInfo.firstNotNullOfOrNull { row -> seqs()[row.key]?.takeIf { it > 0 } } ?: return@snapshotFlow null
            now.messages.first().seq.takeIf { now.messages.indexOfFirst { it.seq >= top } in 0..6 }
        }.distinctUntilChanged().collect { if (it != null) chat.loadOlder() }
    }
}

private val ChatRow.seq
    get() = when (this) {
        is ChatRow.Said -> seq
        is ChatRow.Hers -> seq
        is ChatRow.Note -> seq
        else -> null
    }

/** 离最底下还有多少像素；最后几项还没露出来时，照露出来的平均高度估 */
private fun LazyListState.distanceToEnd(): Float {
    val info = layoutInfo
    val last = info.visibleItemsInfo.lastOrNull() ?: return 0f
    val more = (info.totalItemsCount - 1 - last.index) * info.visibleItemsInfo.map { it.size }.average().toFloat()
    return last.offset + last.size - (info.viewportEndOffset - info.afterContentPadding) + more
}

@Composable
private fun JumpDown(on: Boolean, unread: Int, modifier: Modifier, onClick: () -> Unit) {
    val shown by animateFloatAsState(if (on) 1f else 0f, Springs.soft(.01f))
    if (!on && shown <= .01f) return
    Row(
        modifier.graphicsLayer {
            alpha = shown.coerceIn(0f, 1f)
            translationY = (1f - shown) * 12.dp.toPx()
            scaleX = .9f + .1f * shown
            scaleY = scaleX
        }.height(40.dp).widthIn(min = 40.dp).control(20.dp).tap("到底部", enabled = on, pressed = Ink.selected, radius = 20.dp, floating = true, onClick = onClick).padding(horizontal = 9.dp),
        Arrangement.spacedBy(4.dp, Alignment.CenterHorizontally), Alignment.CenterVertically,
    ) {
        Glyph(Icons.down, 22.dp, Ink.second)
        if (unread > 0) Line("$unread", Type.small, Ink.second, Modifier.padding(end = 3.dp))
    }
}

/**
 * 停在标题栏（下缘 [top]）和输入框（占着底下 [bottom]）之间剩下那块地方的正中。
 * 外面整块已经被键盘推上去了，这里放回来一半。太矮放不下时贴着标题栏，不压到它下面
 */
private fun Modifier.middle(top: Dp, bottom: Dp, keyboard: () -> Float) = layout { measurable, constraints ->
    val content = measurable.measure(constraints.copy(minWidth = 0, minHeight = 0))
    val spare = constraints.maxHeight - top.roundToPx() - bottom.roundToPx() - content.height
    layout(constraints.maxWidth, constraints.maxHeight) {
        content.placeWithLayer((constraints.maxWidth - content.width) / 2, top.roundToPx()) {
            val pushed = keyboard()
            translationY = pushed + ((spare - pushed) / 2).coerceAtLeast(0f)
        }
    }
}

/** 还没取到时：很快就到的不闪一下字 */
@Composable
private fun Waiting(modifier: Modifier) {
    var late by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        delay(400)
        late = true
    }
    if (late) Box(modifier) { Line("加载中…", Type.small, Ink.third) }
}

/** 一句话都没有时 */
@Composable
private fun Hollow(error: String?, onRetry: () -> Unit, modifier: Modifier) {
    Column(
        modifier.semantics { contentDescription = "尚无消息" },
        Arrangement.spacedBy(14.dp), Alignment.CenterHorizontally,
    ) {
        if (error == null) Glyph(Icons.moon, 52.dp, Color(0xFF8F99D8))
        Line(if (error != null) "消息读取失败：$error" else "尚无消息", Type.second, if (error == null) Ink.third else Ink.warn)
        if (error != null) RetryButton(onRetry)
    }
}
