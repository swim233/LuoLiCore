package dev.luoli.app.list

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.VectorConverter
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.onPlaced
import androidx.compose.ui.layout.positionInParent
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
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
import dev.luoli.app.ui.face
import dev.luoli.app.ui.kindName
import dev.luoli.app.ui.reach
import dev.luoli.app.ui.tap
import dev.luoli.data.Kind

/** 列表自己记着的：挑哪一类、搜什么、滚到哪 */
@Stable
class ListState {
    var kind by mutableStateOf<Kind?>(null)
    val query = TextFieldState()
    val scroll = LazyListState()
}

/** 标题后面那一句：此刻在做什么 */
data class Mood(val text: String, val busy: Boolean = false, val alert: Boolean = false)

/** 列表上边、下边被标题栏和搜索框盖住的 */
val LIST_TOP = 104.dp
val WARN_HEIGHT = 60.dp

@Composable
fun ListScreen(
    state: ListState,
    /** 还没取到时为空 */
    rows: List<RowContent>?,
    mood: Mood,
    /** 位置上报中断时的那一句 */
    warning: String?,
    style: RowStyle,
    /** 正长成对话的那一行，在这里不画 */
    away: String?,
    statusBar: Dp,
    bottomGap: Dp,
    /** 键盘露出来多少，画的时候才读 */
    keyboard: () -> Float,
    onOpen: (String) -> Unit,
    onNew: () -> Unit,
    onSettings: () -> Unit,
    onWarning: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Box(modifier.fillMaxSize().background(Ink.page)) {
        Rows(state, rows, warning, style, away, statusBar, bottomGap, onOpen, onWarning)
        if (rows != null && rows.isEmpty()) {
            val searching = state.kind != null || state.query.text.isNotBlank()
            Line(if (searching) "未找到会话" else "尚无会话", Type.second, Ink.third, Modifier.align(Alignment.TopCenter).padding(top = statusBar + LIST_TOP + 80.dp))
        }
        Header(state, mood, statusBar, onSettings)
        Dock(state, bottomGap, keyboard, onNew, Modifier.align(Alignment.BottomCenter))
    }
}

@Composable
private fun Rows(
    state: ListState, rows: List<RowContent>?, warning: String?, style: RowStyle, away: String?,
    statusBar: Dp, bottomGap: Dp, onOpen: (String) -> Unit, onWarning: () -> Unit,
) {
    if (rows == null) return Skeleton(style, statusBar)
    // 停在最上面时一直停在最上面：别的会话挪到第一行，不把它藏到屏幕外面去。
    val first = rows.firstOrNull()?.conversation?.id
    val shown = remember { mutableStateOf(first to (warning != null)) }
    SideEffect {
        val now = first to (warning != null)
        if (shown.value != now && state.scroll.firstVisibleItemIndex == 0 && state.scroll.firstVisibleItemScrollOffset == 0) state.scroll.requestScrollToItem(0)
        shown.value = now
    }
    // 换分类、搜索以后新露出来的行往上浮一下；滚动时进来的不浮。
    val ids = remember(rows) { rows.mapTo(HashSet()) { it.conversation.id } }
    val known = remember { mutableStateMapOf<String, Unit>().also { map -> ids.forEach { map[it] = Unit } } }
    LaunchedEffect(ids) {
        known.keys.retainAll(ids)
        ids.forEach { known[it] = Unit }
    }
    LazyColumn(
        Modifier.fillMaxSize().testTag("list"), state.scroll,
        contentPadding = PaddingValues(top = statusBar + LIST_TOP, bottom = bottomGap + 84.dp),
        verticalArrangement = Arrangement.spacedBy(style.gap),
    ) {
        if (warning != null) item("warning") {
            Warning(warning, onWarning, Modifier.animateItem(placementSpec = Springs.slide))
        }
        items(rows, key = { it.conversation.id }) { row ->
            val id = row.conversation.id
            val rise = remember { Animatable(if (id in known) 0f else 14f) }
            LaunchedEffect(Unit) { rise.animateTo(0f, Springs.soft(.5f)) }
            ConversationRow(
                row, style, onClick = { onOpen(id) },
                Modifier.animateItem(fadeInSpec = Springs.soft(), placementSpec = Springs.slide, fadeOutSpec = tween(140))
                    .graphicsLayer {
                        translationY = rise.value.dp.toPx()
                        alpha = if (id == away) 0f else 1f
                    }.testTag("row:$id"),
            )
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
private fun Warning(text: String, onClick: () -> Unit, modifier: Modifier) {
    Box(modifier.fillMaxWidth().height(WARN_HEIGHT).padding(horizontal = 12.dp)) {
        Row(
            Modifier.fillMaxWidth().height(48.dp)
                .face(WARN_BACK, 16.dp, lit = Ink.warn.copy(alpha = .18f), rim = Ink.warn.copy(alpha = .18f))
                .tap(pressed = Ink.warn.copy(alpha = .1f), radius = 16.dp, onClick = onClick).padding(horizontal = 14.dp),
            Arrangement.spacedBy(10.dp), Alignment.CenterVertically,
        ) {
            Glyph(Icons.place, 20.dp, Ink.warn)
            Line(text, Type.second, Ink.warn, Modifier.weight(1f))
            Glyph(Icons.chevron, 20.dp, Ink.warn)
        }
    }
}

private val WARN_BACK = Color(0xFF1F1C1A)

@Composable
private fun Header(state: ListState, mood: Mood, statusBar: Dp, onSettings: () -> Unit) {
    Box(Modifier.fillMaxWidth().height(statusBar + 118.dp).background(Brush.verticalGradient(0f to Ink.top, .86f to Ink.top, 1f to Color.Transparent))) {
        Row(
            Modifier.padding(start = 20.dp, top = statusBar, end = 10.dp).fillMaxWidth().height(56.dp),
            Arrangement.spacedBy(10.dp), Alignment.CenterVertically,
        ) {
            Box(Modifier.size(22.dp)) { HerMark(mood.busy, 22.dp) }
            Text(HER, color = Ink.text, style = Type.page)
            val color = if (mood.alert) Ink.warn else if (mood.busy) Ink.accentText else Ink.third
            Line(mood.text, Type.second.copy(fontSize = Type.second.fontSize * .93f), color, Modifier.weight(1f).padding(top = 3.dp).testTag("mood"))
            IconButton(Icons.settings, "设置", onClick = onSettings)
        }
        Chips(state, Modifier.padding(start = 16.dp, top = statusBar + 58.dp))
    }
}

private val KINDS = listOf(null, Kind.GROUP, Kind.PRIVATE, Kind.WEB, Kind.CLI)

/** 分类：选中的那块底滑过去 */
@Composable
private fun Chips(state: ListState, modifier: Modifier) {
    val places = remember { mutableStateMapOf<Kind?, Pair<Float, Float>>() }
    val thumb = remember { Animatable(Offset.Unspecified, Offset.VectorConverter) } // x 是左边，y 是宽
    val target = places[state.kind]
    LaunchedEffect(target) {
        if (target == null) return@LaunchedEffect
        val to = Offset(target.first, target.second)
        if (thumb.value == Offset.Unspecified) thumb.snapTo(to) else thumb.animateTo(to, Springs.soft(Offset(.5f, .5f)))
    }
    Box(modifier) {
        if (target != null) Box(
            Modifier.height(36.dp).layoutWidth { thumb.value }.control(18.dp),
        )
        Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            for (kind in KINDS) {
                val on = kind == state.kind
                Box(
                    Modifier.height(36.dp)
                        .onPlaced { places[kind] = it.positionInParent().x to it.size.width.toFloat() }
                        .reach(
                            Modifier.selectable(on, interactionSource = null, indication = null, role = Role.Tab) {
                                state.kind = kind
                                state.scroll.requestScrollToItem(0)
                            },
                        ).padding(horizontal = 14.dp),
                    Alignment.Center,
                ) { Text(if (kind == null) "全部" else kindName(kind), color = if (on) Ink.text else Ink.second, style = Type.second) }
            }
        }
    }
}

/** 位置和宽在排的时候才读：滑动时只重排这一小块 */
private fun Modifier.layoutWidth(at: () -> Offset) = layout { measurable, constraints ->
    val (x, w) = at().takeIf { it != Offset.Unspecified } ?: Offset.Zero
    val placed = measurable.measure(constraints.copy(minWidth = w.toInt(), maxWidth = w.toInt()))
    layout(placed.width, placed.height) { placed.place(x.toInt(), 0) }
}

@Composable
private fun Dock(state: ListState, bottomGap: Dp, keyboard: () -> Float, onNew: () -> Unit, modifier: Modifier) {
    Row(
        modifier.fillMaxWidth().graphicsLayer { translationY = -keyboard() }.height(bottomGap + 88.dp)
            .background(Brush.verticalGradient(0f to Color.Transparent, .72f to Ink.bottom, 1f to Ink.bottom))
            .padding(start = 16.dp, top = 32.dp, end = 16.dp),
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
