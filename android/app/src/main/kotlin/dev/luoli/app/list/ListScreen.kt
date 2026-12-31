package dev.luoli.app.list

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.rememberOverscrollEffect
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.geometry.lerp
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.onPlaced
import androidx.compose.ui.layout.positionInParent
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import dev.luoli.app.login.Flight
import dev.luoli.app.login.landing
import dev.luoli.app.morph.Clearing
import dev.luoli.app.ui.Glyph
import dev.luoli.app.ui.HER
import dev.luoli.app.ui.HerMark
import dev.luoli.app.ui.IconButton
import dev.luoli.app.ui.Icons
import dev.luoli.app.ui.Ink
import dev.luoli.app.ui.Line
import dev.luoli.app.ui.Springs
import dev.luoli.app.ui.Type
import dev.luoli.app.ui.control
import dev.luoli.app.ui.kindName
import dev.luoli.app.ui.reach
import dev.luoli.app.ui.tap
import dev.luoli.data.Kind
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.floor

/** 标题后面那一句：此刻在做什么 */
data class Mood(val text: String, val busy: Boolean = false, val alert: Boolean = false)

/** 列表上边、下边被标题栏和搜索框盖住的 */
val LIST_TOP = 104.dp

private const val ALL = Int.MAX_VALUE
private const val HEADER_SOLID = .86f
private val DOCK_HEIGHT = 88.dp
private val DOCK_TOP = 32.dp

/** 标题栏、搜索框的底，两头的行从它们后面慢慢看不见 */
fun Modifier.headerShade(statusBar: Dp) =
    fillMaxWidth().height(statusBar + 118.dp).background(Brush.verticalGradient(0f to Ink.top, HEADER_SOLID to Ink.top, 1f to Color.Transparent))

fun Modifier.dockShade(bottomGap: Dp, keyboard: () -> Float) =
    fillMaxWidth().graphicsLayer { translationY = -keyboard() }.height(bottomGap + DOCK_HEIGHT)
        .background(Brush.verticalGradient(0f to Color.Transparent, .72f to Ink.bottom, 1f to Ink.bottom))

fun clearingOf(height: Float, statusBar: Float, bottomGap: Float) =
    Clearing((statusBar + 118f) * HEADER_SOLID, height - bottomGap - DOCK_HEIGHT.value + DOCK_TOP.value)

@Composable
fun ListScreen(
    state: ListState,
    /** 还没取到时为空 */
    rows: KindRows?,
    mood: Mood,
    style: RowStyle,
    /** 正长成对话的那一行，和它在这里还有多实：窗替它画着，快收到底时才还给它。画的时候才读 */
    away: String?,
    awayAlpha: () -> Float,
    /** 能不能左右滑着换分类：开着对话、设置，或正在长开、还没快收好时不能 */
    swipes: Boolean,
    statusBar: Dp,
    bottomGap: Dp,
    /** 键盘露出来多少，画的时候才读 */
    keyboard: () -> Float,
    onOpen: (String) -> Unit,
    /** 点了顶上的分类 */
    onKind: (Kind?) -> Unit,
    onNew: () -> Unit,
    onSettings: () -> Unit,
    /** 登录成功时，标题里的月牙和名字是从登录页飞过来的 */
    flight: Flight,
    modifier: Modifier = Modifier,
) {
    Box(modifier.fillMaxSize().background(Ink.page)) {
        HorizontalPager(
            // 横滑关着的时候没有人接的横滑，在这里吃掉：不然松手就算点了手指下面的那一行。
            state.pager, Modifier.fillMaxSize().pointerInput(Unit) { detectHorizontalDragGestures { _, _ -> } }, key = { state.pages[it]?.name.orEmpty() },
            flingBehavior = state.fling, userScrollEnabled = swipes && rows != null,
        ) { at ->
            val kind = state.pages[at]
            // 旁边露出来一点的那一页，读屏软件不念。
            Box(Modifier.fillMaxSize().then(if (kind == state.kind) Modifier else Modifier.clearAndSetSemantics {})) {
                val shown = rows?.of(kind)
                Rows(state, kind, shown, style, away.takeIf { it != null && kind == state.kind }, awayAlpha, statusBar, bottomGap) {
                    state.settle(kind)
                    onOpen(it)
                }
                if (shown?.isEmpty() == true) {
                    val searching = kind != null || state.query.text.isNotBlank()
                    Line(if (searching) "未找到会话" else "尚无会话", Type.second, Ink.third, Modifier.align(Alignment.TopCenter).padding(top = statusBar + LIST_TOP + 80.dp))
                }
            }
        }
        LaunchedEffect(state) { state.mend() }
        Header(state, mood, statusBar, onKind, onSettings, flight)
        Dock(state, bottomGap, keyboard, onNew, Modifier.align(Alignment.BottomCenter))
    }
}

@Composable
private fun Rows(
    state: ListState, kind: Kind?, rows: List<RowContent>?, style: RowStyle, away: String?, awayAlpha: () -> Float,
    statusBar: Dp, bottomGap: Dp, onOpen: (String) -> Unit,
) {
    if (rows == null) return Skeleton(style, statusBar)
    // 停在最上面时一直停在最上面：别的会话挪到第一行，不把它藏到屏幕外面去。滑走的时候挪的，滑回来也一样。
    val page = state.page(kind)
    val scroll = page.scroll
    val first = rows.firstOrNull()?.conversation?.id
    SideEffect {
        if (page.first != first && scroll.firstVisibleItemIndex == 0 && scroll.firstVisibleItemScrollOffset == 0) scroll.requestScrollToItem(0)
        page.first = first
    }
    // 搜索以后新露出来的行往上浮一下；滚动时进来的不浮。
    val ids = remember(rows) { rows.mapTo(HashSet()) { it.conversation.id } }
    val known = remember { mutableStateMapOf<String, Unit>().also { map -> ids.forEach { map[it] = Unit } } }
    LaunchedEffect(ids) {
        known.keys.retainAll(ids)
        ids.forEach { known[it] = Unit }
    }
    val now by rememberUpdatedState(ids)
    // 滑着的时候才露出来的一页，一帧只添三行，从看得见的第一行往下：一次排满一屏会卡一下。
    val top = remember { scroll.firstVisibleItemIndex }
    var ready by remember { mutableIntStateOf(if (state.pager.isScrollInProgress) 3 else ALL) }
    LaunchedEffect(Unit) {
        while (ready < ALL) withFrameNanos { ready = if (ready < scroll.layoutInfo.visibleItemsInfo.size) ready + 3 else ALL }
    }
    // 拖过头时整个列表拉长一点。换屏的途中不拉：拉长了多少读不到，窗跟不上。
    val stretch = rememberOverscrollEffect()
    var yielding by remember { mutableStateOf(false) }
    LazyColumn(
        Modifier.fillMaxSize().testTag("list").yieldSideways({ scroll.isScrollInProgress || stretch?.isInProgress == true }) { yielding = it }, scroll,
        contentPadding = PaddingValues(top = statusBar + LIST_TOP, bottom = bottomGap + 84.dp),
        verticalArrangement = Arrangement.spacedBy(style.gap),
        userScrollEnabled = !yielding, overscrollEffect = if (away == null) stretch else null,
    ) {
        itemsIndexed(rows, key = { _, row -> row.conversation.id }) { at, row ->
            if (at - top >= ready) return@itemsIndexed Spacer(Modifier.height(style.height))
            val id = row.conversation.id
            val rise = remember { Animatable(if (id in known) 0f else 14f) }
            LaunchedEffect(Unit) { rise.animateTo(0f, Springs.soft(.5f)) }
            // 被删掉、搜索挑没了的不算滚出去，窗停在它最后的地方收完。
            if (id == away) DisposableEffect(Unit) { onDispose { if (id in now) state.away.gone(id) } }
            ConversationRow(
                row, style, onClick = { onOpen(id) },
                Modifier.animateItem(fadeInSpec = Springs.soft(), placementSpec = Springs.slide, fadeOutSpec = tween(140))
                    .then(if (id == away) Modifier.onGloballyPositioned { state.away.moved(id, it.positionInParent().y) } else Modifier)
                    .graphicsLayer {
                        translationY = rise.value.dp.toPx()
                        alpha = if (id == away) awayAlpha() else 1f
                    }.testTag("row:$id"),
            )
        }
    }
}

/**
 * 列表还在滚时按下来，这根手指一下就被列表占住，横着滑页也接不到。
 * 这里只看不拦：先往横里走的，叫列表放手到松开为止，页自己会接过去。没在滚、往竖里走的都照旧。
 */
private fun Modifier.yieldSideways(rolling: () -> Boolean, yield: (Boolean) -> Unit) = pointerInput(Unit) {
    awaitEachGesture {
        val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
        if (!rolling()) return@awaitEachGesture
        try {
            do {
                val event = awaitPointerEvent(PointerEventPass.Initial)
                val (x, y) = (event.changes.firstOrNull { it.id == down.id } ?: break).position - down.position
                if (maxOf(abs(x), abs(y)) < viewConfiguration.touchSlop) continue
                yield(abs(x) > abs(y))
                break
            } while (event.changes.any { it.pressed })
            while (currentEvent.changes.any { it.pressed }) awaitPointerEvent(PointerEventPass.Final)
        } finally {
            yield(false)
        }
    }
}

/** 还没取到时的占位：几行暗的形状，不闪 */
@Composable
private fun Skeleton(style: RowStyle, statusBar: Dp) {
    Box(
        Modifier.fillMaxSize().drawBehind {
            val color = Ink.raised
            repeat(7) { i ->
                val y = (statusBar + LIST_TOP + style.pitch * i).toPx()
                val fade = 1f - i * .13f
                drawCircle(color, 24.dp.toPx(), Offset((style.inset + style.avatarStart + 24.dp).toPx(), y + 35.dp.toPx()), alpha = fade)
                val x = (style.inset + style.textStart).toPx()
                val round = CornerRadius(6.dp.toPx())
                drawRoundRect(color, Offset(x, y + 17.dp.toPx()), Size((96 + i * 37 % 60).dp.toPx(), 12.dp.toPx()), round, alpha = fade)
                drawRoundRect(color, Offset(x, y + 42.dp.toPx()), Size((180 + i * 53 % 70).dp.toPx(), 10.dp.toPx()), round, alpha = fade)
            }
        }.semantics { contentDescription = "加载中" },
    )
}

@Composable
private fun Header(state: ListState, mood: Mood, statusBar: Dp, onKind: (Kind?) -> Unit, onSettings: () -> Unit, flight: Flight) {
    Box(Modifier.headerShade(statusBar)) {
        Row(
            Modifier.padding(start = 20.dp, top = statusBar, end = 10.dp).fillMaxWidth().height(56.dp),
            Arrangement.spacedBy(10.dp), Alignment.CenterVertically,
        ) {
            Box(Modifier.size(22.dp).landing(flight, flight.mark)) { HerMark(mood.busy, 22.dp) }
            Text(HER, Modifier.landing(flight, flight.name), color = Ink.text, style = Type.page)
            val color = if (mood.alert) Ink.warn else if (mood.busy) Ink.accentText else Ink.third
            Line(mood.text, Type.second.copy(fontSize = Type.second.fontSize * .93f), color, Modifier.weight(1f).padding(top = 3.dp).testTag("mood"))
            IconButton(Icons.settings, "设置", onClick = onSettings)
        }
        Chips(state, onKind, Modifier.padding(start = 16.dp, top = statusBar + 58.dp))
    }
}

/** 分类。选中的那块底跟着页走：滑到两页中间，它也在两个分类中间 */
@Composable
private fun Chips(state: ListState, onKind: (Kind?) -> Unit, modifier: Modifier) {
    val places = remember { mutableStateMapOf<Kind?, Offset>() } // x 是左边，y 是宽
    Box(modifier) {
        if (places.size == KINDS.size) Box(
            Modifier.height(36.dp).layoutWidth {
                val at = state.pager.currentPage + state.pager.currentPageOffsetFraction
                val from = floor(at).toInt()
                val to = ceil(at).toInt()
                lerp(places.getValue(state.pages[from]), places.getValue(state.pages[to]), at - from)
            }.control(18.dp),
        )
        Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            for (kind in KINDS) {
                val on = kind == state.kind
                Box(
                    Modifier.height(36.dp)
                        .onPlaced { places[kind] = Offset(it.positionInParent().x, it.size.width.toFloat()) }
                        .reach(
                            Modifier.selectable(on, interactionSource = null, indication = null, role = Role.Tab) { onKind(kind) },
                        ).padding(horizontal = 14.dp),
                    Alignment.Center,
                ) { Text(if (kind == null) "全部" else kindName(kind), color = if (on) Ink.text else Ink.second, style = Type.second) }
            }
        }
    }
}

/** 位置和宽在排的时候才读：滑动时只重排这一小块 */
private fun Modifier.layoutWidth(at: () -> Offset) = layout { measurable, constraints ->
    val (x, w) = at()
    val placed = measurable.measure(constraints.copy(minWidth = w.toInt(), maxWidth = w.toInt()))
    layout(placed.width, placed.height) { placed.place(x.toInt(), 0) }
}

@Composable
private fun Dock(state: ListState, bottomGap: Dp, keyboard: () -> Float, onNew: () -> Unit, modifier: Modifier) {
    Row(
        modifier.dockShade(bottomGap, keyboard).padding(start = 16.dp, top = DOCK_TOP, end = 16.dp),
        Arrangement.spacedBy(10.dp),
    ) {
        BasicTextField(
            state.query,
            Modifier.weight(1f).height(52.dp).semantics { contentDescription = "搜索会话" },
            textStyle = Type.body.copy(color = Ink.text), cursorBrush = SolidColor(Ink.accentText),
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search), lineLimits = TextFieldLineLimits.SingleLine,
            decorator = { field ->
                Row(Modifier.control().padding(horizontal = 18.dp), Arrangement.spacedBy(10.dp), Alignment.CenterVertically) {
                    Glyph(Icons.search, 22.dp, Ink.third)
                    Box(Modifier.weight(1f)) {
                        if (state.query.text.isEmpty()) Line("搜索会话", Type.body, Ink.third)
                        field()
                    }
                }
            },
        )
        Box(Modifier.size(52.dp).control().tap("新对话", pressed = Ink.selected, radius = 26.dp, onClick = onNew), Alignment.Center) {
            Glyph(Icons.plus, 22.dp, Ink.text)
        }
    }
}
