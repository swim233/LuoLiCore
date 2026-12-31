package dev.luoli.app.chat

import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.clearText
import androidx.compose.foundation.text.input.insert
import androidx.compose.foundation.text.input.placeCursorAtEnd
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.geometry.Offset
import dev.luoli.app.core.MAX_PICTURES
import dev.luoli.app.core.Picked
import dev.luoli.data.Conversation
import dev.luoli.data.Kind
import dev.luoli.data.Latest
import dev.luoli.data.Link
import dev.luoli.data.LuoliRepository
import dev.luoli.data.Phase
import dev.luoli.data.Thread
import kotlin.time.Clock
import kotlin.time.Duration.Companion.seconds
import kotlin.time.Instant
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

private const val TOO_MANY = "一条消息最多 $MAX_PICTURES 张图片"

/** 最底下的一行。[failed] 为空是还在等 */
data class Late(val failed: String?)

/** 待发的一张图。还没读好时 [image] 为空 */
class Pending(val key: Int) {
    var image by mutableStateOf<Picked.Ready?>(null)
}

/**
 * 一个会话在界面上记着的东西：写了一半的字、滚到哪、展开了哪些、刚发出的几句。
 * 关掉对话以后留着，再打开还在原处。[scope] 比对话开着的时间长：发到一半关掉，照样发完。
 */
@Stable
class ChatState(
    id: String?, val kind: Kind,
    /** 打开时的名字。会话列表还没取到时先用它 */
    val title: String?,
    private val repo: LuoliRepository, private val scope: CoroutineScope, private val clock: Clock, written: String = "",
) {
    /** 新对话在第一句发出之前没有 */
    var id by mutableStateOf(id)
        private set
    var thread by mutableStateOf<Thread?>(null)
        private set
    /** 手上的历史整个换掉了，新的还没取到第一条没看过的：先照旧的那份画着 */
    var kept by mutableStateOf<Thread?>(null)
        private set
    val draft = TextFieldState(written)
    /** 待发的图，跟着下一句一起发 */
    val pictures = mutableStateListOf<Pending>()
    val outgoing = mutableStateListOf<Outgoing>()
    /** 新对话的第一句还没被收下时不能再发，否则会另建一个会话 */
    var creating by mutableStateOf(false)
        private set
    /** 输入框上面的一句提示，如发送失败的原因 */
    var notice by mutableStateOf<String?>(null)
        private set

    /** 已经知道停在哪算起（[enter] 过）。进程被收走以后再打开时，要等会话列表取到 */
    var entered by mutableStateOf(false)
        private set
    /** 还没决定停在哪时为空 */
    var scroll by mutableStateOf<LazyListState?>(null)
    /** 贴着最底下：有新的就跟着往下走。往上翻走、看不见时来了新的就不再是；停回底下又是，见 MessageList 的 Rest */
    var stick by mutableStateOf(true)
    /** 「以下是新消息」画在这个序号后面。打开的那一刻定下，看不见时来了新的再重新定 */
    var readSeq by mutableStateOf<Int?>(null)
        private set
    /** 等不到、取不到第一条没看过的：不再等，照手上有的显示 */
    private var gaveUp by mutableStateOf(false)
    /** 看到第几条了 */
    var seen by mutableIntStateOf(0)
        private set
    /** 点开了的思考和工具 */
    val unfolded = mutableStateMapOf<String, Boolean>()
    /** 点开了的工具里，点过「显示全部」的 */
    val whole = mutableStateMapOf<String, Boolean>()
    /** 展开时占住的上面那块空（像素），见 [hold]。回到最底下就不用了 */
    var spare by mutableIntStateOf(0)
    /** 点了展开、收起，还没停稳。点下的那一刻就算，不等它动起来 */
    var held by mutableStateOf(false)
        private set
    /** 正有几处在展开、收起 */
    var folding by mutableIntStateOf(0)
        private set
    /** 正要从输入框飞出去的：哪一句 → 输入框里的字在屏幕哪里 */
    val flights = HashMap<String, Offset>()

    /** 看得见：app 在前台，没有开着大图。看不见时来的不算看过，也不追 */
    var watched by mutableStateOf(true)
        private set
    private var link by mutableStateOf(repo.link.value)
    /** 最新的一批等久了还没到、或者取不到：画在最底下的一行 */
    var late by mutableStateOf<Late?>(null)
        private set
    private val lateNow: Late?
        get() = when (val latest = thread?.latest) {
            is Latest.Failed -> Late(latest.message)
            Latest.Loading -> Late(null)
            else -> Late("无法连接核心服务").takeIf { link is Link.Offline }
        }

    /** 会话列表里的这一行 */
    private var listed by mutableStateOf<Conversation?>(null)
    /** 列表上说有没看过的，手上却一条也没有：最新的一批还没取到。这时手上的最后一条不是真的最底下 */
    val owed: Boolean get() = listed.let { it != null && it.unread > 0 && thread?.has(maxOf(seen, it.readSeq)) != true }

    /** 看不见、断着，或者漏掉的还没补齐：这时候来的都是没看见的 */
    private var behind = false
    /** 没跟上的时候，人自己回到了最底下：补来的照旧跟着走 */
    private var chosen = false
    /** 打开时就知道有没看过的，手上还没有。取到以后要停到「以下是新消息」 */
    private var promised = false
    /** 人自己翻动过：取到以后不挪走 */
    private var moved = false
    /** 看不见以前她这次回复说到哪了 */
    private var heard: Int? = null
    private var catching: Job? = null

    private var leftAt: Instant? = null
    /** 是新对话，还没建成就关掉了 */
    private var gone = false
    private var sent = 0
    private var marks = 0

    /** 打开时停在哪：离开以后没有新的就还在原处；有未读的停在「以下是新消息」，否则在最底下 */
    fun enter(conversation: Conversation?, watched: Boolean) {
        entered = true
        this.watched = watched
        listed = conversation
        seen = maxOf(seen, conversation?.readSeq ?: 0)
        if (scroll == null || conversation?.lastAt != leftAt || owed) {
            val unread = conversation != null && conversation.unread > 0
            readSeq = seen.takeIf { unread }
            gaveUp = false
            stick = !unread
            scroll = null
            kept = null
            spare = 0
        }
        promised = owed
        moved = false
        chosen = false
        heard = null
        behind = true
        if (watched) catchUp()
    }

    fun leave(conversation: Conversation?) {
        leftAt = conversation?.lastAt
        catching?.cancel()
        late = null
        // 已经收下的以后照历史画。留着的话，历史换过、找不到它时会当成还没发出去。
        outgoing.removeAll { it.seq != null }
        // 新对话关掉就回不来了
        if (id == null) {
            gone = true
            pictures.toList().forEach(::remove)
        }
    }

    suspend fun follow() = coroutineScope {
        val id = id ?: return@coroutineScope
        launch { repo.conversations.collect { relist(it) } }
        launch {
            repo.link.collect {
                // 每断一次都重新算：断开以前自己回到了底下，说的不是这次漏掉的也要跟着走。
                if (link == Link.Online && it != Link.Online) chosen = false
                link = it
                if (it == Link.Online || !watched || behind) return@collect
                behind = true
                catchUp()
            }
        }
        // 平常一眨眼就取到、一两秒就重新连上，不写。
        launch {
            snapshotFlow { lateNow }.collectLatest {
                if (it != null && late == null) delay(1500)
                late = it
            }
        }
        repo.thread(id).collect(::receive)
    }

    private fun relist(all: List<Conversation>?) {
        listed = all?.firstOrNull { it.id == id }
    }

    private fun receive(next: Thread) {
        val now = thread
        val last = now?.messages?.takeIf { it.isNotEmpty() }?.lastSeq()
        val first = next.messages.firstOrNull()?.seq
        val due = promised && readSeq.let { it != null && next.has(it) }
        if (due) {
            promised = false
            gaveUp = false
        }
        if (last != null && first != null && scroll != null) {
            val replaced = first > last // 漏掉的超过一批，手上的全部换成了最新的一批
            if (behind && next.messages.lastSeq() > last) {
                if (!chosen) stick = false
                readSeq = seen
                if (watched) behind = false
            }
            if (replaced && stick) {
                scroll = null
                readSeq = null
            } else if (replaced || due && !stick && !moved) {
                kept = kept ?: now
                readSeq = seen
                gaveUp = false
            }
        }
        thread = next
    }

    // ---- 跟没跟上 ----

    fun watch(on: Boolean) {
        if (on == watched) return
        watched = on
        if (on) return catchUp()
        catching?.cancel()
        heard = heard ?: spoken()
        behind = true
        chosen = false
    }

    /**
     * 连着、列表上说的都在手上，才算跟上了。不靠等多久：网慢时漏掉的那一批可能半分钟才到，也可能一直不到。
     * 列表在连上的那一刻就是新的（数据模块先换列表，再说连上了）。
     */
    private fun catchUp() {
        catching?.cancel()
        relist(repo.conversations.value)
        if (repo.link.value == Link.Online && !owed) return caughtUp()
        catching = scope.launch {
            val talk = launch {
                repo.live.first { heard != null && spoken() != heard }
                stick = false
            }
            repo.link.first { it == Link.Online }
            relist(repo.conversations.value)
            snapshotFlow { owed }.first { !it }
            talk.cancel()
            caughtUp()
        }
    }

    private fun caughtUp() {
        if (heard != null && spoken() != heard) stick = false
        heard = null
        behind = false
    }

    private fun spoken() = repo.live.value[id]?.let { it.steps.size + it.text.length } ?: 0

    /** 人自己要回到最底下 */
    fun toEnd() {
        stick = true
        held = false
        chosen = true
        heard = null
    }

    /** 人自己翻走了，或者点开了什么要看：不跟着往下走 */
    fun lift() {
        stick = false
        chosen = false
        moved = true
    }

    /**
     * 要展开、收起什么了：不再跟着往下走，点的那一行也不动。话少、一屏放得下时整块是贴着底的，往下长会把上面的顶上去，
     * 所以先把上面空着的占住。
     */
    fun hold() {
        lift()
        held = true
        val top = scroll?.layoutInfo?.visibleItemsInfo?.firstOrNull() ?: return
        if (top.index == 0 && top.offset > 0) spare += top.offset
    }

    /** 展开、收起的途中：列表里后面的行挨着它走，不再各自滑一遍 */
    suspend fun fold(move: suspend () -> Unit) {
        folding++
        try {
            move()
        } finally {
            if (--folding == 0) held = false
        }
    }

    // ---- 停在第一条没看过的 ----

    /** 第一条没看过的到了手上，前面也接得上 */
    val reached: Boolean
        get() {
            val seq = readSeq ?: return true
            val now = thread ?: return false
            return gaveUp || now.has(seq) && (!now.hasMore || now.messages.first().seq <= seq + 1)
        }

    private fun Thread.has(seq: Int) = messages.any { it.seq > seq && countsUnread(it, kind) }

    /** 位置没定、或者历史换过时，把第一条没看过的取到手上 */
    suspend fun settle() = coroutineScope {
        launch {
            snapshotFlow { kept != null && reached }.collect {
                if (it) {
                    scroll = null
                    kept = null
                }
            }
        }
        snapshotFlow { thread != null && (scroll == null || kept != null) && !reached }.collectLatest { if (it) reach() }
    }

    private suspend fun reach() {
        val id = id ?: return
        val seq = readSeq ?: return
        // 手上的可能还是上次看的：等最新的一批来。断着时等不来，先照手上的显示。
        if (repo.link.value == Link.Online) withTimeoutOrNull(2.seconds) { snapshotFlow { thread?.has(seq) == true }.first { it } }
        if (thread?.has(seq) == true) repeat(20) {
            if (reached) return
            fun first() = thread?.messages?.firstOrNull()?.seq
            val before = first()
            if (repo.loadOlder(id).isFailure) {
                gaveUp = true
                return
            }
            // 取到的那一批稍后才流到这里，等它到；一直不到就不等了。
            withTimeoutOrNull(3.seconds) { snapshotFlow { first() != before || thread?.hasMore == false }.first { it } }
                ?: run { gaveUp = true; return }
        }
        gaveUp = true
    }

    fun loadOlder() {
        val id = id ?: return
        val now = thread ?: return
        if (now.hasMore && !now.loading) scope.launch { repo.loadOlder(id) }
    }

    /** 再取一次最新的一批 */
    fun refresh() = id?.let(repo::refresh)

    /** 看到了这一条 */
    fun saw(seq: Int) {
        val id = id ?: return
        if (seq <= seen) return
        seen = seq
        scope.launch { repo.markRead(id, seq) }
    }

    /** 添上选来的图，一张一张读（大的要转、要缩）。不能发的说明原因，别的照样留着 */
    fun attach(chosen: List<suspend () -> Picked>) {
        val room = MAX_PICTURES - pictures.size
        val places = chosen.take(room).map { Pending(marks++) }
        pictures += places
        val refused = LinkedHashSet<String>()
        if (chosen.size > room) refused += TOO_MANY
        notice = refused.firstOrNull()
        scope.launch {
            for ((place, read) in places.zip(chosen)) {
                if (place !in pictures) continue // 还没读就移除了
                when (val picked = read()) {
                    is Picked.Ready -> if (place in pictures) place.image = picked else discard(listOf(picked)) // 读的时候移除了
                    is Picked.Refused -> {
                        pictures -= place
                        refused += picked.why
                    }
                }
            }
            if (refused.isNotEmpty()) notice = refused.joinToString("；")
        }
    }

    fun remove(place: Pending) {
        pictures -= place
        discard(listOfNotNull(place.image))
    }

    /** 不再用了的，临时文件删掉。没有登录了的那些由 Pictures 清 */
    private fun discard(images: List<Picked.Ready>) {
        scope.launch(Dispatchers.IO) { images.forEach { it.image.file.delete() } }
    }

    /** 有能发的，而且图都读好了 */
    val ready get() = (draft.text.isNotBlank() || pictures.isNotEmpty()) && pictures.all { it.image != null }

    /** [from] 是输入框里的字在屏幕哪里 */
    fun send(from: Offset) {
        val text = draft.text.toString().trim()
        if (creating || !ready) return
        // 没发成的放回来以后可能超过
        if (pictures.size > MAX_PICTURES) {
            notice = TOO_MANY
            return
        }
        val held = pictures.toList()
        val images = held.mapNotNull { it.image }
        val running = id?.let { repo.live.value[it] }?.takeIf { it.phase != Phase.FAILED }?.startedAt
        val one = Outgoing("sent:${sent++}", text, images, clock.now(), after = thread?.messages?.lastSeq() ?: 0, behind = running)
        draft.clearText()
        pictures.clear()
        notice = null
        flights[one.key] = from
        outgoing += one
        toEnd()
        behind = false // 接下来到的是自己这一句，跟着它走
        creating = id == null
        scope.launch {
            repo.send(id, text, images.map { it.image })
                .onSuccess { result ->
                    val at = outgoing.indexOfFirst { it.key == one.key }
                    if (at >= 0) outgoing[at] = outgoing[at].copy(seq = result.seq)
                    id = result.conversationId
                    discard(images)
                }
                .onFailure { cause ->
                    // 没发成的放回输入框，排在后来写的前面。
                    outgoing.removeAll { it.key == one.key }
                    if (gone && id == null) discard(images) else pictures.addAll(0, held)
                    draft.edit {
                        if (text.isNotEmpty()) insert(0, if (length > 0) "$text\n" else text)
                        placeCursorAtEnd()
                    }
                    notice = listOfNotNull("发送失败", cause.message).joinToString("：")
                }
            creating = false
        }
    }

    fun abort() = ask("中止失败") { repo.abort(it) }

    fun retry() {
        toEnd()
        ask("重试失败") { repo.retry(it) }
    }

    private fun ask(failed: String, what: suspend (String) -> Result<Unit>) {
        val id = id ?: return
        notice = null
        scope.launch { what(id).onFailure { notice = listOfNotNull(failed, it.message).joinToString("：") } }
    }
}
