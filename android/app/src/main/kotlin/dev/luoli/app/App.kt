package dev.luoli.app

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.statusBars
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import dev.luoli.app.chat.ChatHead
import dev.luoli.app.chat.ChatState
import dev.luoli.app.chat.ChatWindow
import dev.luoli.app.chat.Chats
import dev.luoli.app.chat.Opened
import dev.luoli.app.chat.Viewer
import dev.luoli.app.list.LIST_TOP
import dev.luoli.app.list.ListScreen
import dev.luoli.app.list.ListState
import dev.luoli.app.list.Mood
import dev.luoli.app.list.RowContent
import dev.luoli.app.list.RowStyle
import dev.luoli.app.list.WARN_HEIGHT
import dev.luoli.app.list.shownConversations
import dev.luoli.app.morph.Geometry
import dev.luoli.app.morph.Morph
import dev.luoli.app.morph.MorphBack
import dev.luoli.app.morph.RowBox
import dev.luoli.app.ui.Ink
import dev.luoli.app.ui.LocalClock
import dev.luoli.app.ui.LuoliTheme
import dev.luoli.app.ui.listTime
import dev.luoli.app.ui.phaseText
import dev.luoli.data.Conversation
import dev.luoli.data.Kind
import dev.luoli.data.Link
import dev.luoli.data.LiveReply
import dev.luoli.data.LocalImage
import dev.luoli.data.LuoliRepository
import dev.luoli.data.Phase
import java.time.ZoneId
import kotlin.time.Clock
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

/** 界面要的外面的东西 */
class AppDeps(
    val repo: LuoliRepository,
    /** 置顶的会话：只在这台手机上记着，核心服务不知道 */
    val pinned: Set<String>,
    val clock: Clock = Clock.System,
    val pickImage: suspend () -> LocalImage? = { null },
)

/** 开发版从外面拨的几样，见 dev/DevSwitches.kt */
data class Stage(val open: String? = null, val hold: Float? = null, val warning: String? = null, val statusBar: Int? = null)

@Composable
fun LuoliApp(deps: AppDeps, stage: Stage = Stage(), onSettings: () -> Unit = {}) = LuoliTheme {
    CompositionLocalProvider(LocalClock provides deps.clock) {
        BoxWithConstraints(Modifier.fillMaxSize().background(Ink.page)) {
            Screens(deps, stage, maxWidth.value, maxHeight.value, onSettings)
        }
    }
}

@Composable
private fun Screens(deps: AppDeps, stage: Stage, width: Float, height: Float, onSettings: () -> Unit) {
    val density = LocalDensity.current
    val focus = LocalFocusManager.current
    val scope = rememberCoroutineScope()
    val zone = remember { ZoneId.systemDefault() }
    val style = RowStyle.Lines

    val all by deps.repo.conversations.collectAsState()
    val live by deps.repo.live.collectAsState()
    val link by deps.repo.link.collectAsState()
    val list = remember { ListState() }
    val rows = all?.let { conversations ->
        val shown = shownConversations(conversations, deps.pinned, list.kind, list.query.text.toString())
        val now = deps.clock.now()
        shown.map { RowContent(it, live[it.id], it.id in deps.pinned, listTime(it.lastAt, now, zone)) }
    }

    val statusBar = maxOf(with(density) { WindowInsets.statusBars.getTop(this).toDp() }, 8.dp).let { stage.statusBar?.dp ?: it }
    val bars = WindowInsets.navigationBars.getBottom(density)
    val bottomGap = maxOf(with(density) { bars.toDp() } + 8.dp, 16.dp)
    val ime = WindowInsets.ime
    val keyboard = remember(ime, density, bars) { { (ime.getBottom(density) - bars).coerceAtLeast(0).toFloat() } }

    // ---- 正开着的对话 ----
    val chats = rememberSaveable(saver = remember { Chats.saver(deps.repo, scope, deps.clock) }) { Chats(deps.repo, scope, deps.clock) }
    val chat = chats.open
    fun rowOf(state: ChatState?) = state?.id?.let { id -> all?.firstOrNull { it.id == id } }
    val conversation = rowOf(chat)

    // 对话看得见：app 在前台，没有开着大图。直接告诉它，不经过重组：到了后台界面就不再重组了。
    var front by remember { mutableStateOf(false) }
    var picture by remember { mutableStateOf<Opened?>(null) }
    fun cover(change: () -> Unit) {
        change()
        chats.open?.watch(front && picture == null)
    }
    val owner = LocalLifecycleOwner.current
    DisposableEffect(owner) {
        val watcher = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) cover { front = true } else if (event == Lifecycle.Event.ON_PAUSE) cover { front = false }
        }
        owner.lifecycle.addObserver(watcher)
        onDispose { owner.lifecycle.removeObserver(watcher) }
    }

    // 这几个都写成 lambda，不写 ::函数名：函数引用按名字比，里面用到的列表、状态栏变了也当没变，拿到的一直是旧的。
    val anchor by rememberUpdatedState {
        val at = rows?.indexOfFirst { it.conversation.id == chats.open?.id } ?: -1
        if (at < 0) dockBox(width, height - bottomGap.value - 4f) else {
            val scroll = bringIntoView(list, style, at, stage.warning != null, height, bottomGap.value, density)
            rowBox(style, width, statusBar.value + LIST_TOP.value + contentTop(style, at, stage.warning != null) - scroll)
        }
    }
    val closed by rememberUpdatedState {
        chats.open?.let { it.leave(rowOf(it)) }
        chats.open = null
    }
    val morph = remember {
        Morph(
            scope, start = dockBox(width, height - bottomGap.value - 4f), opened = chats.open != null,
            anchor = { anchor() }, onLeave = { focus.clearFocus() }, onClosed = { closed() },
        )
    }
    // 走到一半时转了屏，那一行挪了地方。停着时不用管，收回去的时候会重新算。
    LaunchedEffect(width, height, statusBar, bottomGap) { if (chats.open != null && !morph.resting) morph.place() }

    // 收回去的途中就点了别的：等窗缩到和那一行差不多大就接着开，不等弹簧走完。
    var next by remember { mutableStateOf<(() -> Unit)?>(null) }
    LaunchedEffect(next) {
        val go = next ?: return@LaunchedEffect
        snapshotFlow { chats.open == null || morph.opening || morph.p < .08f }.first { it }
        if (chats.open == null || !morph.opening) {
            if (chats.open != null) closed()
            go()
        }
        next = null
    }

    fun enter(state: ChatState, row: Conversation?) {
        val go = {
            focus.clearFocus()
            state.enter(row, watched = front)
            chats.open = state
            morph.prepare()
        }
        if (chats.open == null) go() else if (!morph.opening) next = go
    }

    val open = { id: String -> all?.firstOrNull { it.id == id }?.let { enter(chats.of(id, it.kind, it.title), it) } ?: Unit }

    // 进程被系统收走以后，正看着的会话直接开着回来。停在哪要看有没有未读，等列表取到再定。
    LaunchedEffect(all != null) {
        val state = chats.open
        if (all == null || state == null || state.entered) return@LaunchedEffect
        if (state.id != null && rowOf(state) == null) chats.open = null else state.enter(rowOf(state), watched = front)
    }

    LaunchedEffect(stage, all != null) {
        val id = stage.open ?: return@LaunchedEffect
        if (all == null) return@LaunchedEffect
        if (chats.open == null) open(id)
        stage.hold?.let(morph::hold)
    }

    ListScreen(
        list, rows, mood(link, live, all), stage.warning, style, away = chat?.id, statusBar, bottomGap, keyboard,
        onOpen = open, onNew = { enter(chats.of(null, Kind.WEB, null), null) }, onSettings = onSettings, onWarning = {},
        Modifier.graphicsLayer {
            if (chats.open == null) return@graphicsLayer
            alpha = Geometry.listAlpha(morph.p)
            scaleX = Geometry.listScale(morph.p)
            scaleY = scaleX
        },
    )
    chat?.let { shown ->
        key(shown) {
            val head = ChatHead(conversation?.title ?: shown.title ?: "新对话", conversation?.avatarUrl, moon = shown.id == null || shown.id in deps.pinned)
            ChatWindow(
                shown, head, rows?.firstOrNull { it.conversation.id == shown.id }, live[shown.id], morph, style,
                width.dp, height.dp, statusBar, bottomGap, keyboard,
                onPicture = { from -> scope.launch { deps.pickImage()?.let { shown.send(listOf(it), from) } } }, onOpen = { cover { picture = it } },
                holding = stage.hold != null,
            )
        }
    }
    MorphBack(morph, enabled = chat != null && morph.opening && picture == null)
    picture?.let { opened -> Viewer(opened, with(density) { width.dp.toPx() }, with(density) { height.dp.toPx() }) { cover { picture = null } } }
}

/** 标题后面那一句。连不上时先说连不上 */
private fun mood(link: Link, live: Map<String, LiveReply>, all: List<Conversation>?): Mood {
    when (link) {
        is Link.Offline -> return Mood("连接中断", alert = true)
        Link.Connecting -> return Mood("连接中")
        Link.Online, Link.SignedOut -> {}
    }
    val (id, reply) = live.entries.firstOrNull { it.value.phase != Phase.FAILED } ?: return Mood("空闲")
    val title = all?.firstOrNull { it.id == id }?.title
    return Mood(listOfNotNull(phaseText(reply), title).joinToString(" · "), busy = true)
}

// ---- 一行在屏幕哪里 ----

private fun contentTop(style: RowStyle, index: Int, warning: Boolean) =
    index * style.pitch.value + if (warning) WARN_HEIGHT.value + style.gap.value else 0f

/** 列表滚了多远（dp）。那一行被标题栏或搜索框盖住时，先滚出来 */
private fun bringIntoView(list: ListState, style: RowStyle, index: Int, warning: Boolean, height: Float, bottomGap: Float, density: Density): Float {
    val state = list.scroll
    fun scrolled(): Float {
        val first = state.firstVisibleItemIndex
        val before = if (first == 0) 0f else contentTop(style, if (warning) first - 1 else first, warning)
        return before + state.firstVisibleItemScrollOffset / density.density
    }
    val now = scrolled()
    val y = contentTop(style, index, warning) - now
    val room = height - state.layoutInfo.beforeContentPadding / density.density - bottomGap - 72f - style.height.value
    val delta = if (y < 0f) y else if (y > room) y - room else return now
    state.dispatchRawDelta(delta * density.density)
    return scrolled()
}

private fun rowBox(style: RowStyle, width: Float, top: Float): RowBox {
    val left = style.inset.value
    return RowBox(
        left, top, width - left, top + style.height.value,
        avatarX = left + style.avatarStart.value, avatarY = top + RowStyle.AvatarTop.value,
        titleX = left + style.textStart.value, titleY = top + RowStyle.TitleTop.value, fill = style.fill.alpha,
    )
}

/** 新对话，和不在列表里的会话：从最下面那条搜索框的位置长出来 */
private fun dockBox(width: Float, bottom: Float) =
    RowBox(0f, bottom - 58f, width, bottom + 4f, avatarX = 56f, avatarY = bottom - 48f, titleX = 102f, titleY = bottom - 48f, loose = true)
