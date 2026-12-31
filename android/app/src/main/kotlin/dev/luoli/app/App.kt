package dev.luoli.app

import android.os.SystemClock
import androidx.activity.compose.LocalActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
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
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.derivedStateOf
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
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.LocalLifecycleOwner
import coil3.ImageLoader
import dev.luoli.app.chat.ChatHead
import dev.luoli.app.chat.ChatState
import dev.luoli.app.chat.ChatWindow
import dev.luoli.app.chat.Chats
import dev.luoli.app.chat.Opened
import dev.luoli.app.chat.Viewer
import dev.luoli.app.core.LocalImages
import dev.luoli.app.core.Permits
import dev.luoli.app.core.Pictures
import dev.luoli.app.core.MAX_PICTURES
import dev.luoli.app.list.KindRows
import dev.luoli.app.list.LIST_TOP
import dev.luoli.app.list.ListScreen
import dev.luoli.app.list.ListState
import dev.luoli.app.list.Mood
import dev.luoli.app.list.RowContent
import dev.luoli.app.list.RowStyle
import dev.luoli.app.list.clearingOf
import dev.luoli.app.list.shownConversations
import dev.luoli.app.login.Flight
import dev.luoli.app.login.LoginGate
import dev.luoli.app.morph.Geometry
import dev.luoli.app.morph.Morph
import dev.luoli.app.morph.MorphBack
import dev.luoli.app.morph.RowBox
import dev.luoli.app.settings.PlacesScreen
import dev.luoli.app.settings.PlacesState
import dev.luoli.app.settings.ReportState
import dev.luoli.app.settings.SettingsScreen
import dev.luoli.app.ui.Ink
import dev.luoli.app.ui.LocalClock
import dev.luoli.app.ui.LuoliTheme
import dev.luoli.app.ui.listTime
import dev.luoli.app.ui.phaseText
import dev.luoli.data.Conversation
import dev.luoli.data.Kind
import dev.luoli.data.Link
import dev.luoli.data.LiveReply
import dev.luoli.data.LuoliRepository
import dev.luoli.data.Phase
import dev.luoli.data.Places
import dev.luoli.data.Reports
import java.time.ZoneId
import kotlin.time.Clock
import kotlin.time.Duration
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.toJavaInstant
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

/** 界面要的外面的东西 */
class AppDeps(
    /** 没有配置核心服务的地址时为空 */
    val repo: LuoliRepository?,
    val pictures: Pictures,
    /** 连的是哪个地址，只用来显示 */
    val address: String,
    /** 位置上报。没有配置地址时为空 */
    val reports: Reports?,
    /** 标记的地点。同上 */
    val places: Places?,
    val permits: Permits,
    /** 置顶的会话：只在这台手机上记着，核心服务不知道。app 里还没有地方改 */
    val pinned: Set<String> = emptySet(),
    val clock: Clock = Clock.System,
    /** 开机到现在过了多久，睡着的时候也算。改手机的时间不影响它 */
    val uptime: () -> Duration = { SystemClock.elapsedRealtime().milliseconds },
) {
    val images: ImageLoader get() = pictures.loader
}

/** 开发版从外面拨的几样，见 dev/DevSwitches.kt */
data class Stage(val open: String? = null, val hold: Float? = null, val statusBar: Int? = null)

@Composable
fun LuoliApp(deps: AppDeps, stage: Stage = Stage()) = LuoliTheme {
    CompositionLocalProvider(LocalClock provides deps.clock, LocalImages provides deps.images) {
        BoxWithConstraints(Modifier.fillMaxSize().background(Ink.page)) {
            val flight = remember { Flight() }
            val repo = deps.repo ?: return@BoxWithConstraints LoginGate(null, null, deps.uptime, flight, maxHeight)
            val link by repo.link.collectAsState()
            val out = link as? Link.SignedOut
            // 读出存着的登录只要一眨眼，先只画底。退出登录就整个离开：写了一半的字、待发的图、开着的会话跟着没了。
            if (out == null && link != Link.Starting) Screens(deps, repo, link, stage, flight, maxWidth.value, maxHeight.value)
            // 登录成功以后登录页还留一会儿，等月牙和名字飞到标题栏
            if (out != null || flight.on) LoginGate(repo, out, deps.uptime, flight, maxHeight)
            SideEffect { if (out != null) flight.ready() }
            LaunchedEffect(out == null) { if (out == null && flight.on) flight.go() }
        }
    }
}

@Composable
private fun Screens(deps: AppDeps, repo: LuoliRepository, link: Link, stage: Stage, flight: Flight, width: Float, height: Float) {
    val density = LocalDensity.current
    val focus = LocalFocusManager.current
    val scope = rememberCoroutineScope()
    val zone = remember { ZoneId.systemDefault() }
    val style = RowStyle.Lines

    val all by repo.conversations.collectAsState()
    val live by repo.live.collectAsState()
    val list = rememberSaveable(saver = remember { ListState.saver(scope) }) { ListState(scope) }
    val word = list.query.text.toString()
    val today = deps.clock.now().toJavaInstant().atZone(zone).toLocalDate()
    val rows = remember(all, live, word, today) {
        all?.let { conversations ->
            val now = deps.clock.now()
            KindRows { kind ->
                shownConversations(conversations, deps.pinned, kind, word).map { RowContent(it, live[it.id], it.id in deps.pinned, listTime(it.lastAt, now, zone)) }
            }
        }
    }

    val statusBar = maxOf(with(density) { WindowInsets.statusBars.getTop(this).toDp() }, 8.dp).let { stage.statusBar?.dp ?: it }
    val bars = WindowInsets.navigationBars.getBottom(density)
    val bottomGap = maxOf(with(density) { bars.toDp() } + 8.dp, 16.dp)
    val ime = WindowInsets.ime
    val keyboard = remember(ime, density, bars) { { (ime.getBottom(density) - bars).coerceAtLeast(0).toFloat() } }

    // ---- 正开着的对话 ----
    val chats = rememberSaveable(saver = remember { Chats.saver(repo, scope, deps.clock) }) { Chats(repo, scope, deps.clock) }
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
        val here = rows?.of(list.kind).orEmpty()
        val at = here.indexOfFirst { it.conversation.id == chats.open?.id }
        if (at < 0) dockBox(width, height - bottomGap.value - 4f) else {
            val scroll = bringIntoView(list, style, at, height, bottomGap.value, density)
            val top = statusBar.value + LIST_TOP.value + at * style.pitch.value - scroll
            list.away.watch(here[at].conversation.id, at, top * density.density)
            rowBox(style, width, top)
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
    // 途中列表滚了、行换了位置，窗跟着那一行走：它挪开了多少，画的时候才读。
    val clearing = remember(height, statusBar, bottomGap) { clearingOf(height, statusBar.value, bottomGap.value) }
    val drift = { row: RowBox ->
        val px = density.density
        list.away.top(list.scroll, above = (clearing.top - style.height.value) * px, below = height * px) / px - row.top
    }
    val here = if (chat == null) null else rows?.of(list.kind)
    val at = here?.indexOfFirst { it.conversation.id == chat?.id } ?: -1
    SideEffect { if (at >= 0) list.away.index = at }
    // 走到一半时转了屏，那一行挪了地方。停着时不用管，收回去的时候会重新算。
    LaunchedEffect(width, height, statusBar, bottomGap) { if (chats.open != null && !morph.resting) morph.place() }

    // 收回去的途中就点了别的会话、分类：等窗缩到和那一行差不多大就接着开，不等弹簧走完。
    var next by remember { mutableStateOf<(() -> Unit)?>(null) }
    LaunchedEffect(next) {
        val go = next ?: return@LaunchedEffect
        snapshotFlow { chats.open == null || morph.opening || morph.landed }.first { it }
        if (chats.open == null || !morph.opening) {
            if (chats.open != null) closed()
            go()
        }
        next = null
    }

    fun soon(go: () -> Unit) {
        if (chats.open == null) go() else if (!morph.opening) next = go
    }

    fun enter(state: ChatState, row: Conversation?) = soon {
        focus.clearFocus()
        state.enter(row, watched = front)
        chats.open = state
        morph.prepare()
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

    // 系统的选图界面，不要存储权限。选的途中 app 可能被系统收走，回来时交给那时开着的会话。
    val album = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia(MAX_PICTURES)) { chosen ->
        chats.open?.attach(chosen.map { uri -> suspend { deps.pictures.pick(uri) } })
    }
    var settings by remember { mutableStateOf(false) }
    /** 设置里又打开了「标记的地点」 */
    var marking by remember { mutableStateOf(false) }
    fun slideIn(closed: () -> Unit) = Morph(scope, start = dockBox(width, height), opened = false, anchor = { dockBox(width, height) }, onLeave = {}, onClosed = closed)
    val slide = remember { slideIn { settings = false } }
    val inner = remember { slideIn { marking = false } }

    // 快收好的时候就能横滑换分类。页一动，窗就当收完了，那一行还给列表自己画。
    val swipes by remember { derivedStateOf { !settings && (chats.open == null || morph.landed) } }
    LaunchedEffect(Unit) {
        snapshotFlow { list.pager.isScrollInProgress && chats.open != null && morph.landed }.collect { if (it) closed() }
    }

    ListScreen(
        list, rows, mood(link, live, all), style, away = chat?.id, awayAlpha = { if (morph.row.loose) 0f else Geometry.nearing(morph.p) },
        swipes, statusBar, bottomGap, keyboard,
        onOpen = open, onKind = { kind -> soon { list.show(kind) } }, onNew = { enter(chats.of(null, Kind.WEB, null), null) }, onSettings = { settings = true; slide.prepare() }, flight,
        Modifier.behind(settings) { if (settings) slide.p else if (chats.open != null) morph.p else 0f },
    )
    chat?.let { shown ->
        key(shown) {
            val head = ChatHead(conversation?.title ?: shown.title ?: "新对话", conversation?.avatarUrl, moon = shown.id == null || shown.id in deps.pinned)
            ChatWindow(
                shown, head, here?.getOrNull(at), live[shown.id], morph, style,
                width.dp, height.dp, statusBar, bottomGap, clearing, drift, keyboard,
                onPicture = { album.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) }, onOpen = { cover { picture = it } },
                holding = stage.hold != null,
            )
        }
    }
    MorphBack(morph, enabled = chat != null && morph.opening && picture == null)
    picture?.let { opened -> Viewer(opened, with(density) { width.dp.toPx() }, with(density) { height.dp.toPx() }) { cover { picture = null } } }

    val activity = LocalActivity.current
    val report = remember { deps.reports?.let { reports -> ReportState(reports, scope, deps.permits::has) { activity?.let { from -> deps.permits.ask(from, it) } } } }
    LifecycleResumeEffect(report) {
        report?.resumed()
        onPauseOrDispose {}
    }
    val places = remember { deps.places?.let { PlacesState(it, deps.reports!!.on, scope) } }
    if (settings) SettingsScreen(
        deps.address, BuildConfig.VERSION_NAME, report, statusBar, bottomGap, slide, onPlaces = { marking = true; inner.prepare() },
        onLogout = { scope.launch { repo.logout() } }, Modifier.behind(marking) { if (marking) inner.p else 0f },
    )
    MorphBack(slide, enabled = settings && slide.opening)
    if (marking && places != null) PlacesScreen(places, statusBar, bottomGap, inner)
    MorphBack(inner, enabled = marking && inner.opening)
}

/** 前面那一页滑进来到 [p] 时，后面的退下去多少。[covered]：被盖着，读屏软件也不念 */
private fun Modifier.behind(covered: Boolean, p: () -> Float) = graphicsLayer {
    val at = p()
    if (at <= 0f) return@graphicsLayer
    alpha = Geometry.listAlpha(at)
    scaleX = Geometry.listScale(at)
    scaleY = scaleX
}.then(if (covered) Modifier.clearAndSetSemantics {} else Modifier)

/** 标题后面那一句。连不上时先说连不上 */
private fun mood(link: Link, live: Map<String, LiveReply>, all: List<Conversation>?): Mood {
    when (link) {
        is Link.Offline -> return Mood("连接中断", alert = true)
        Link.Connecting -> return Mood("连接中")
        Link.Online, Link.Starting, is Link.SignedOut -> {}
    }
    val (id, reply) = live.entries.firstOrNull { it.value.phase != Phase.FAILED } ?: return Mood("空闲")
    val title = all?.firstOrNull { it.id == id }?.title
    return Mood(listOfNotNull(phaseText(reply), title).joinToString(" · "), busy = true)
}

// ---- 一行在屏幕哪里 ----

/** 列表滚了多远（dp）。那一行被标题栏或搜索框盖住时，先滚出来 */
private fun bringIntoView(list: ListState, style: RowStyle, index: Int, height: Float, bottomGap: Float, density: Density): Float {
    val state = list.scroll
    fun scrolled() = state.firstVisibleItemIndex * style.pitch.value + state.firstVisibleItemScrollOffset / density.density
    val now = scrolled()
    val y = index * style.pitch.value - now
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
