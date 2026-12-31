package dev.luoli.data

import dev.luoli.data.LuoliException.Reason
import java.io.OutputStream
import java.util.concurrent.ConcurrentHashMap
import kotlin.time.Clock
import kotlin.time.Duration
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.seconds
import kotlin.time.Instant
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.emitAll
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.launch
import kotlinx.coroutines.selects.select
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import okhttp3.OkHttpClient
import okhttp3.Response
import okhttp3.sse.EventSource
import okhttp3.sse.EventSourceListener

/** 各种等多久。测试里换成短的 */
internal class Timing(
    /** 心跳 25 秒一次，这么久什么都没收到就当断了 */
    val silence: Duration = 60.seconds,
    /** 连上以后 hello 最多等多久 */
    val hello: Duration = 15.seconds,
    /** 回复结束了，它的消息最多等多久 */
    val message: Duration = 3.seconds,
    /** 上一次结束了，排着的那一次最多等多久 */
    val next: Duration = 2.seconds,
    /** 发出去了，消息最多等多久出现在打开着的会话里 */
    val shown: Duration = 2.seconds,
    /** 没收到 202、历史里也没有时，隔多久再看一次 */
    val recheck: Duration = 1500.milliseconds,
    /** 取一次位置最多等多久 */
    val fix: Duration = 45.seconds,
    /** 刚开始看 Wi-Fi，最多等多久才知道连着什么 */
    val wifi: Duration = 8.seconds,
    /** 登记围栏最多等多久 */
    val fence: Duration = 30.seconds,
    /** 重试之前等 */
    val pause: suspend (Duration) -> Unit = { delay(it) },
)

/** 连着失败了几次以后，隔多久再试：1、2、4、8、16 秒，之后都是 30 秒 */
internal fun retryDelay(failures: Int): Duration = if (failures < 5) (1 shl failures).seconds else 30.seconds

/** 一批多少条 */
internal const val pageSize = 100
private const val maxPage = 1000

/** 不看了的会话留几个在手上，再打开时先给它们 */
private const val keptRooms = 10

/**
 * 真的实现：连着核心服务。
 *
 * - 实时事件只在 [connect] 以后收，断了自己重连，直到 [disconnect]。前台、后台由外面定。
 * - 数据都在 lock 里改，改完在锁里依次推出去：先是打开着的会话，再是 [live]，最后是会话列表。所以一次回复的消息进历史时，
 *   会话里先有了它，[live] 才去掉，不会有一刻两边都没有；两边都有的那一刻，界面按回复 id 只画历史的那一份。
 * - 发消息、标已读、退出在 [scope] 里跑，界面走开了也照常做完。[scope] 要用 SupervisorJob。
 */
class HttpLuoliRepository internal constructor(
    baseUrl: String,
    cookies: CookieStore,
    private val scope: CoroutineScope,
    private val timing: Timing,
    phone: Phone? = null,
    tune: OkHttpClient.Builder.() -> Unit = {},
) : ConnectedRepository {
    /** [baseUrl] 须和核心服务的 LUOLI_PUBLIC_URL 相同，否则一律 403。给了 [rootCertificate] 就只信它签的，见 [trustOnly] */
    constructor(baseUrl: String, cookies: CookieStore, scope: CoroutineScope, rootCertificate: ByteArray?, phone: Phone? = null) :
        this(baseUrl, cookies, scope, Timing(), phone, { rootCertificate?.let { trustOnly(it) } })

    private val server = Server(baseUrl, cookies, timing.silence, tune, ::signedOut)

    /** 位置上报。和界面用同一个 [server]：登录的 cookie 每次回应都可能换新，另建一个会互相顶掉 */
    val reporter: Reporter? = phone?.let { Reporter(server, it, scope, timing, { ready.join() }, ::checkLocates) }

    private val _link = MutableStateFlow<Link>(Link.Starting)
    private val _conversations = MutableStateFlow<List<Conversation>?>(null)
    private val _live = MutableStateFlow<Map<String, LiveReply>>(emptyMap())
    override val link: StateFlow<Link> = _link.asStateFlow()
    override val conversations: StateFlow<List<Conversation>?> = _conversations.asStateFlow()
    override val live: StateFlow<Map<String, LiveReply>> = _live.asStateFlow()

    /** 一个会话手上的消息 */
    private class Room {
        var history = History()
        val flow = MutableStateFlow(history.show(Kind.OTHER) { null })
        /** 几处在看 */
        var viewers = 0
        val open get() = viewers > 0
        var fetch: Job? = null
        /** 第几次取最新的一批；取回来时已经不是这一次的，不要 */
        var turn = 0
        val older = Mutex()
    }

    // ---- 下面这些只在 lock 里读写 ----

    private val lock = Any()
    private var rows: Map<String, RowDto> = emptyMap()
    /** 整份列表取到过了。在这之前推来的几行先记着，不当成全部 */
    private var listed = false
    /** 这次连上以后变过的行：取回来的列表可能比它们旧 */
    private val moved = mutableSetOf<String>()
    /** 重新连上时还留着出错说明的会话，那时走到第几条；取到列表以后比一比就清掉 */
    private val failedAt = mutableMapOf<String, Int>()
    private var avatars: Map<String, Map<String, String>> = emptyMap()
    private var talks: Map<String, Talk> = emptyMap()
    private val rooms = LinkedHashMap<String, Room>()
    private var lastLive = 0L
    /** 此刻的这条实时事件连接；已经换掉的，晚到的事件不收 */
    private var current: Listener? = null
    private var wanted = false
    private var connection: Job? = null
    private var lostAt: Instant? = null

    // ---- 这些自己管并发 ----

    private val kick = Channel<Unit>(Channel.CONFLATED)
    /** 核心服务还没答应的已读位置 */
    private val unsentReads = ConcurrentHashMap<String, Int>()
    /** 有一次没送到 */
    private val readLost = Channel<Unit>(Channel.CONFLATED)

    private val ready: Job = scope.launch {
        server.loadCookie()
        synchronized(lock) {
            _link.value = if (server.cookie == null) Link.SignedOut() else Link.Connecting
            if (server.cookie != null && wanted) start()
        }
    }

    // ---- 推出去 ----

    /** [room] 是消息变了的会话，[list] 是会话列表变了 */
    private fun publish(room: String? = null, list: Boolean = false) {
        if (room != null) rooms[room]?.let { show(room, it) }
        val replies = LinkedHashMap<String, LiveReply>()
        talks.forEach { (id, talk) -> talk.show()?.let { replies[id] = it } }
        _live.value = replies
        if (!list) return
        _conversations.value =
            if (listed) rows.values.map { conversationOf(it, server::absolute) }.sortedByDescending { it.lastAt } else null
    }

    private fun show(id: String, room: Room) {
        // 有头像的发言人只有 Telegram 的
        val faces = avatars["telegram"].orEmpty()
        room.flow.value = room.history.show(kindOf(rows[id]?.kind.orEmpty())) { faces[it]?.let(server::absolute) }
    }

    private fun setTalk(id: String, talk: Talk) {
        talks = if (talk.idle) talks - id else talks + (id to talk)
    }

    /** 历史变了：已经在里面的回复，逐字的那一份去掉 */
    private fun landReplies(id: String) {
        val talk = talks[id] ?: return
        val history = rooms[id]?.history ?: return
        val replies = listOfNotNull(talk.current?.id, talk.failed?.reply?.id) + talk.endings.mapNotNull { it.id }
        setTalk(id, replies.filter(history::has).fold(talk, Talk::land))
    }

    // ---- 登录 ----

    override suspend fun login(password: String): LoginResult {
        ready.join()
        val answer = try {
            server.login(password)
        } catch (e: LuoliException) {
            return LoginResult.Unreachable(e.message!!)
        }
        if (answer.status !in 200..299) {
            val refusal = Server.refusal(answer)
            if (refusal.reason != Reason.REFUSED) return LoginResult.Unreachable(refusal.message!!)
            val wait = answer.headers["Retry-After"]?.trim()?.toLongOrNull()?.seconds
            val why = when ((parse(answer.bytes.decodeToString()) as? JsonObject)?.text("code")) {
                "wrong-password" -> Refusal.WRONG
                "locked" -> Refusal.LOCKED
                "paused" -> Refusal.PAUSED
                "no-password" -> Refusal.UNSET
                else -> Refusal.OTHER
            }
            // 核心服务的那一句叫人改用通行密钥，app 里没有
            return LoginResult.Rejected(why, if (why == Refusal.PAUSED) "密码登录已暂停，请稍后再试" else refusal.message!!, wait)
        }
        if (server.cookie == null) return LoginResult.Unreachable(badReply)
        synchronized(lock) {
            _link.value = Link.Connecting
            lostAt = null
            if (wanted) start()
        }
        reporter?.let { scope.launch { it.look(Wake.LOGIN) } }
        return LoginResult.Ok
    }

    override suspend fun logout() {
        inScope { server.logout() }
    }

    override suspend fun passwordSet(): Boolean? = orNull { server.passwordSet() }

    /** 没有登录了（退出、失效）：停掉实时事件，手上的数据都清掉 */
    private fun signedOut(expired: Boolean) {
        synchronized(lock) {
            _link.value = Link.SignedOut(expired)
            current = null
            rows = emptyMap()
            listed = false
            moved.clear()
            failedAt.clear()
            avatars = emptyMap()
            talks = emptyMap()
            rooms.values.forEach { it.fetch?.cancel() }
            rooms.values.retainAll { it.open }
            rooms.forEach { (id, room) ->
                room.turn++
                room.history = History()
                show(id, room)
            }
            publish(list = true)
            connection?.cancel()
            connection = null
        }
        unsentReads.clear()
        reporter?.signedOut()
    }

    // ---- 实时事件的连接 ----

    override fun connect(): Unit = synchronized(lock) {
        wanted = true
        if (connection?.isActive == true) {
            kick.trySend(Unit)
        } else if (_link.value !is Link.SignedOut && _link.value != Link.Starting) {
            server.renewConnections()
            start()
        }
    }

    override fun disconnect(): Unit = synchronized(lock) {
        wanted = false
        connection?.cancel()
        connection = null
        current = null
        if (_link.value is Link.SignedOut || _link.value == Link.Starting) return
        if (_link.value == Link.Online) lostAt = Clock.System.now()
        _link.value = Link.Connecting
    }

    override fun reconnect(): Unit = synchronized(lock) {
        if (!wanted) return
        disconnect()
        connect()
    }

    /** 取不取得到位置变了：连着的那条说的还是原来的，重新连 */
    private fun checkLocates(): Unit = synchronized(lock) {
        if (current?.let { it.locates != reporter?.able } == true) reconnect()
    }

    private fun start() {
        connection?.cancel()
        _link.value = Link.Connecting
        if (lostAt == null) lostAt = Clock.System.now()
        connection = scope.launch {
            ready.join()
            server.cookie?.let { stayConnected() }
        }
    }

    private suspend fun stayConnected() {
        var failures = 0
        while (true) {
            if (follow(server.cookie ?: return)) failures = 0
            synchronized(lock) {
                if (_link.value is Link.SignedOut) return
                if (_link.value == Link.Online) lostAt = Clock.System.now()
                _link.value = Link.Offline(lostAt ?: Clock.System.now())
            }
            kick.tryReceive()
            coroutineScope {
                val timer = launch { timing.pause(retryDelay(failures++)) }
                // 有人催就不等了
                select {
                    timer.onJoin {}
                    kick.onReceive { timer.cancel() }
                }
            }
            server.renewConnections()
        }
    }

    /** 连一次，一直到断开才返回。连上过、列表也取到了，返回 true */
    private suspend fun follow(cookie: String): Boolean {
        val listener = Listener(cookie, reporter?.able == true)
        synchronized(lock) { current = listener }
        val source = server.openEvents(cookie, listener.locates, listener)
        try {
            val greeted = withTimeoutOrNull(timing.hello) {
                select {
                    listener.hello.onAwait { true }
                    listener.closed.onAwait { false }
                }
            }
            if (greeted != true || !catchUp(listener)) return false
            coroutineScope {
                val reads = launch { resendReads() }
                listener.closed.await()
                reads.cancel()
            }
            return true
        } finally {
            source.cancel()
            synchronized(lock) { if (current === listener) current = null }
        }
    }

    /** hello 到了：取会话列表。没取到当没连上 */
    private suspend fun catchUp(listener: Listener): Boolean {
        val list = try {
            server.conversations()
        } catch (_: LuoliException) {
            return false
        }
        synchronized(lock) {
            if (current !== listener) return false
            replaceRows(list)
            _link.value = Link.Online
            lostAt = null
        }
        scope.launch {
            val all = try {
                server.avatars()
            } catch (_: LuoliException) {
                // 没取到就用首字，不影响别的
                return@launch
            }
            synchronized(lock) {
                if (_link.value is Link.SignedOut) return@launch
                avatars = all
                rooms.forEach(::show)
            }
        }
        return true
    }

    /** 一条连接上的事件。都在 OkHttp 读流的线程上依次处理，只改内存里的东西、不等网络，所以不会积压 */
    private inner class Listener(val sentWith: String, val locates: Boolean) : EventSourceListener() {
        val hello = CompletableDeferred<Unit>()
        val closed = CompletableDeferred<Unit>()

        override fun onOpen(eventSource: EventSource, response: Response) {
            val headers = response.headers
            scope.launch { server.takeCookie(sentWith, headers) }
        }

        override fun onEvent(eventSource: EventSource, id: String?, type: String?, data: String) {
            val body = parse(data) as? JsonObject ?: return
            synchronized(lock) {
                if (current !== this) return
                when (type) {
                    "hello" -> {
                        onHello(body)
                        hello.complete(Unit)
                    }
                    "live" -> if (!onLive(body)) {
                        current = null
                        eventSource.cancel()
                    }
                    "message" -> onMessage(body)
                    "conversation" -> body.read<RowDto>()?.let(::putRow)
                    "avatar" -> body.read<AvatarDto>()?.let(::onAvatar)
                    "location" -> reporter?.intervalChanged()
                    "location-request" -> reporter?.asked()
                    // 别的事件（任务、设置……）和以后新加的，app 用不上
                }
            }
        }

        override fun onClosed(eventSource: EventSource) {
            closed.complete(Unit)
        }

        override fun onFailure(eventSource: EventSource, t: Throwable?, response: Response?) {
            // 不换线程：closed 之前就要知道登录没了，不然会去重连
            if (response?.code == 401) scope.launch(start = CoroutineStart.UNDISPATCHED) { server.expire(sentWith) }
            closed.complete(Unit)
        }
    }

    private fun onHello(body: JsonObject) {
        val scene = body["live"] as? JsonObject
        val replies = (scene?.get("replies") as? JsonArray).orEmpty()
            .mapNotNull { it.read<LiveReplyDto>() }.associateBy { it.conversationId }
        lastLive = scene?.number("seq") ?: 0
        moved.clear()
        talks.forEach { (id, talk) -> if (talk.failed != null) failedAt.putIfAbsent(id, rows[id]?.lastSeq ?: 0) }
        rooms.values.forEach { it.history = it.history.reconnected() }
        val now = Clock.System.now()
        (talks.keys + replies.keys).forEach { id ->
            val room = rooms[id]
            setTalk(
                id,
                Talk.rebuild(talks[id], replies[id], now, keep = room?.open == true, server::absolute) { room?.history?.has(it) == true },
            )
        }
        rooms.forEach { (id, room) ->
            if (room.open) fetch(id, room)
            show(id, room)
        }
        publish()
    }

    /** 返回 false：序号接不上，中间缺了，要重新连上拿现场 */
    private fun onLive(body: JsonObject): Boolean {
        // 序号先看：内容读不懂的（以后新加的）跳过，不当成缺了
        val seq = body.number("seq") ?: return true
        if (seq <= lastLive) return true
        if (seq != lastLive + 1) return false
        lastLive = seq
        val event = body.read<LiveEventDto>() ?: return true
        val id = event.conversationId
        val before = talks[id] ?: Talk()
        val after = before.on(event, server::absolute)
        setTalk(id, after)
        if (after.endings.size > before.endings.size) giveUpLater(id, after.endings.last().id)
        if (after.guessed && !before.guessed) scope.launch {
            delay(timing.next)
            synchronized(lock) {
                talks[id]?.let { setTalk(id, it.giveUpGuess()) }
                publish()
            }
        }
        publish()
        return true
    }

    /** 回复结束了，消息一直没来：开着的会话取一次历史，里面也没有就不等了 */
    private fun giveUpLater(id: String, reply: String?) {
        scope.launch {
            delay(timing.message)
            synchronized(lock) {
                val talk = talks[id] ?: return@launch
                if (talk.endings.none { it.id == reply }) return@launch
                val room = rooms[id]
                if (room?.open == true) fetch(id, room) else setTalk(id, talk.giveUp(listOf(reply)))
                publish()
            }
        }
    }

    private fun onMessage(body: JsonObject) {
        val id = body.text("conversationId") ?: return
        val dto = body["message"]?.read<MessageDto>() ?: return
        val room = rooms[id]
        if (room != null) {
            room.history = room.history.receive(messageOf(dto, server::absolute))
            landReplies(id)
        }
        // 没在看的会话，不用等它出现在手上的历史里
        if (room?.open != true) talks[id]?.let { setTalk(id, it.land(dto.id)) }
        publish(room = id)
    }

    private fun onAvatar(change: AvatarDto) {
        val before = avatars[change.platform].orEmpty()
        val after = if (change.src == null) before - change.id else before + (change.id to change.src)
        avatars = avatars + (change.platform to after)
        rooms.forEach(::show)
    }

    // ---- 会话列表 ----

    /** 推来的行、接口返回的行，先后不一定，比手上的旧就不收 */
    private fun putRow(row: RowDto) {
        val before = rows[row.id]
        if (!acceptRow(row)) return
        val room = rooms[row.id]
        if (before != null && before.segments != row.segments && room?.open == true) fetchSegments(row.id, room)
    }

    private fun acceptRow(pushed: RowDto): Boolean {
        val row = pushed.readTo(unsentReads[pushed.id])
        val before = rows[row.id]
        moved += row.id
        if (before != null && row.olderThan(before)) return false
        rows = rows + (row.id to row)
        publish(room = row.id.takeIf { before?.kind != row.kind }, list = true)
        return true
    }

    private fun replaceRows(list: List<RowDto>) {
        val before = rows
        val next = LinkedHashMap<String, RowDto>()
        list.forEach { fresh ->
            val row = fresh.readTo(unsentReads[fresh.id])
            val old = before[row.id]
            next[row.id] = if (old != null && row.id in moved && row.olderThan(old)) old else row
        }
        // 取列表的时候刚建好的
        moved.forEach { id -> if (id !in next) before[id]?.let { next[id] = it } }
        // 断开期间会话又往下走了，之前的出错就过去了
        failedAt.forEach { (id, seq) ->
            if (next[id]?.lastSeq != seq) talks[id]?.let { setTalk(id, it.copy(failed = null)) }
        }
        failedAt.clear()
        rows = next
        listed = true
        rooms.forEach(::show)
        publish(list = true)
    }

    private fun RowDto.olderThan(other: RowDto) =
        if (lastSeq != other.lastSeq) lastSeq < other.lastSeq
        else readSeq < other.readSeq || messages < other.messages || segments < other.segments

    /** 标了已读、核心服务还没答应的，也照读过的算：不然正看着时来一条，未读数会冒出来又没 */
    private fun RowDto.readTo(seq: Int?): RowDto {
        if (seq == null || seq <= readSeq) return this
        return copy(readSeq = seq.coerceAtMost(maxOf(lastSeq, readSeq)), unread = if (seq >= lastSeq) 0 else unread)
    }

    override suspend fun markRead(conversationId: String, seq: Int) {
        synchronized(lock) {
            val row = rows[conversationId] ?: return
            if (seq <= row.readSeq) return
            // 先在手上清掉，不等核心服务
            unsentReads.merge(conversationId, seq, ::maxOf)
            rows = rows + (conversationId to row.readTo(seq))
            moved += conversationId
            publish(list = true)
        }
        inScope { if (orNull { sendRead(conversationId, seq) } == null) readLost.trySend(Unit) }
    }

    /** 连着的时候补送没送到的：断开期间攒下的，和连着却没送到的。送不出去就隔一会儿再试，不挡着别的 */
    private suspend fun resendReads() {
        while (true) {
            var failures = 0
            while (unsentReads.isNotEmpty()) {
                val missed = unsentReads.count { (id, seq) -> orNull { sendRead(id, seq) } == null }
                if (missed > 0) timing.pause(retryDelay(failures++))
            }
            readLost.receive()
        }
    }

    /** 没送到时抛出去，这一条留着再送 */
    private suspend fun sendRead(conversationId: String, seq: Int) {
        val row = try {
            server.markRead(conversationId, seq)
        } catch (e: LuoliException) {
            if (e.reason != Reason.REFUSED) throw e
            null
        }
        if (row != null) synchronized(lock) { putRow(row) }
        unsentReads.remove(conversationId, seq)
    }

    // ---- 一个会话的消息 ----

    override fun thread(conversationId: String): Flow<Thread> = flow {
        val room = synchronized(lock) {
            val room = rooms.remove(conversationId) ?: Room()
            // 留着的太多时去掉最久没看的
            rooms.filterValues { !it.open }.keys.toList().dropLast(keptRooms - 1).forEach(rooms::remove)
            rooms[conversationId] = room
            room.viewers++
            fetch(conversationId, room)
            publish(room = conversationId)
            room
        }
        try {
            emitAll(room.flow)
        } finally {
            synchronized(lock) { leave(conversationId, room) }
        }
    }

    private fun leave(id: String, room: Room) {
        room.viewers--
        if (room.open) return
        room.fetch?.cancel()
        room.turn++
        room.history = room.history.stopped()
        talks[id]?.let { setTalk(id, it.copy(endings = emptyList())) }
        publish()
    }

    /** 取最新的一批；正在取的换掉 */
    private fun fetch(id: String, room: Room) {
        room.fetch?.cancel()
        room.history = room.history.copy(missed = null).fetching()
        val turn = ++room.turn
        room.fetch = scope.launch { fetchLatest(id, room, turn) }
    }

    private suspend fun fetchLatest(id: String, room: Room, turn: Int) {
        ready.join()
        var failures = 0
        while (true) {
            var limit = pageSize
            // 已经结束的回复：之后才取的历史里要是没有，就是没写进去
            var ended = emptyList<String?>()
            synchronized(lock) {
                if (room.turn != turn) return
                room.history = room.history.fetching()
                val row = rows[id]
                // 第一次打开时，一次取到第一条未读
                if (row != null && !room.history.loaded && row.unread > 0) {
                    limit = (row.lastSeq - row.readSeq + 1).coerceIn(pageSize, maxPage)
                }
                ended = talks[id]?.endings.orEmpty().map { it.id }
            }
            val failure = try {
                val (detail, page) = coroutineScope {
                    val detail = async { orNull { server.conversation(id) } }
                    val page = server.messages(id, limit)
                    detail.await() to page
                }
                synchronized(lock) {
                    if (room.turn != turn) return
                    detail?.let { acceptRow(it.conversation) }
                    room.history =
                        room.history.merge(page.messages.map { messageOf(it, server::absolute) }, page.hasMore, detail?.segments)
                    landReplies(id)
                    talks[id]?.let { setTalk(id, it.giveUp(ended)) }
                    publish(room = id)
                }
                return
            } catch (e: LuoliException) {
                e
            }
            synchronized(lock) {
                if (room.turn != turn) return
                room.history = room.history.stopped(failure.message)
                publish(room = id)
                // 断着时不用在这里试，连上以后会重新取；核心服务说没有的，再取也没有
                if (current == null || failure.reason == Reason.REFUSED) return
            }
            timing.pause(retryDelay(failures++))
        }
    }

    /** 切了新的一段：分隔线重新取。没取到就等下次打开 */
    private fun fetchSegments(id: String, room: Room) {
        scope.launch {
            val detail = orNull { server.conversation(id) } ?: return@launch
            synchronized(lock) {
                if (!room.open || !room.history.loaded) return@launch
                room.history = room.history.copy(segments = detail.segments)
                publish(room = id)
            }
        }
    }

    override fun refresh(conversationId: String): Unit = synchronized(lock) {
        val room = rooms[conversationId]?.takeIf { it.open } ?: return
        if (_link.value != Link.Online) {
            // 断着：手上的是不是最新的说不准，当成没取到。连上以后本来就会再取一次
            room.history = room.history.reconnected()
            if (wanted) connect()
        }
        fetch(conversationId, room)
        publish(room = conversationId)
    }

    override suspend fun loadOlder(conversationId: String): Result<Unit> = result {
        val room = synchronized(lock) { rooms[conversationId] } ?: return@result
        if (!room.older.tryLock()) {
            // 已经在取了：等它取完，不多取一批
            room.older.withLock {}
            return@result
        }
        try {
            val before = synchronized(lock) {
                val history = room.history
                val first = history.messages.firstOrNull()?.takeIf { history.hasMore } ?: return@result
                room.history = history.copy(loadingOlder = true, error = null)
                publish(room = conversationId)
                first.seq
            }
            var failure: String? = null
            try {
                val page = server.messages(conversationId, pageSize, before)
                val older = page.messages.map { messageOf(it, server::absolute) }
                synchronized(lock) { room.history = room.history.prepend(older, page.hasMore, before) }
            } catch (e: LuoliException) {
                failure = e.message
                throw e
            } finally {
                synchronized(lock) {
                    room.history = room.history.copy(loadingOlder = false, error = failure)
                    publish(room = conversationId)
                }
            }
        } finally {
            room.older.unlock()
        }
    }

    // ---- 发消息 ----

    private val outbox = Outbox(server, timing, _link, object : Outbox.Desk {
        override fun mark(conversationId: String?): Outbox.Mark? = synchronized(lock) {
            // 连着的时候手上的就是最新的
            if (_link.value != Link.Online) return null
            if (conversationId == null) return Outbox.Mark(0, rows.keys.toSet())
            val row = rows[conversationId] ?: return null
            Outbox.Mark(maxOf(row.lastSeq, rooms[conversationId]?.history?.lastSeq ?: 0), emptySet())
        }

        override fun place(id: String, title: String?, text: String) {
            synchronized(lock) {
                if (id in rows) return
                val last = LastDto(0, "user", text = text.ifBlank { "[图片]" })
                moved += id
                rows = rows + (id to RowDto(id, "web", title, lastAt = Clock.System.now().toString(), last = last))
                publish(list = true)
            }
        }
    })

    override suspend fun send(conversationId: String?, text: String, images: List<LocalImage>): Result<Sent> =
        inScope { outbox.send(conversationId, text, images).also { awaitShown(it) } }

    /** 会话开着时，等这一条出现在里面再说发成了：界面接着就把「发送中」的那一份拿掉 */
    private suspend fun awaitShown(sent: Sent) {
        val seq = sent.seq ?: return
        val room = synchronized(lock) { rooms[sent.conversationId]?.takeIf { it.open } } ?: return
        suspend fun wait() = withTimeoutOrNull(timing.shown) {
            room.flow.first { thread -> thread.messages.any { it is ThreadItem.Person && it.seq == seq } }
        }
        if (wait() != null) return
        // 实时事件断着：自己去取
        synchronized(lock) { if (room.open) fetch(sent.conversationId, room) }
        wait()
    }

    override suspend fun retry(conversationId: String): Result<Unit> = inScope {
        outbox.retry(conversationId)
    }

    override suspend fun abort(conversationId: String): Result<Unit> = inScope { server.abort(conversationId) }

    override suspend fun image(url: String, into: OutputStream): Result<Unit> = result { server.file(url, into) }

    // ---- 小工具 ----

    /** 在自己的作用域里做完，调用的人走开了也不停。照调用的先后开始 */
    private suspend fun <T> inScope(run: suspend () -> T): Result<T> =
        scope.async(start = CoroutineStart.UNDISPATCHED) { result(run) }.await()

    private suspend fun <T> result(run: suspend () -> T): Result<T> {
        ready.join()
        return try {
            Result.success(run())
        } catch (e: LuoliException) {
            Result.failure(e)
        }
    }

    private suspend fun <T> orNull(run: suspend () -> T): T? = try {
        run()
    } catch (_: LuoliException) {
        null
    }
}
