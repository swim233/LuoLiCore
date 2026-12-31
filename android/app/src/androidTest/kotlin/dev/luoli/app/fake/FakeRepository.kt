package dev.luoli.app.fake

import androidx.test.platform.app.InstrumentationRegistry
import dev.luoli.data.ConnectedRepository
import dev.luoli.data.Conversation
import dev.luoli.data.Ending
import dev.luoli.data.Kind
import dev.luoli.data.Latest
import dev.luoli.data.Link
import dev.luoli.data.LiveReply
import dev.luoli.data.LocalImage
import dev.luoli.data.LoginResult
import dev.luoli.data.Phase
import dev.luoli.data.Preview
import dev.luoli.data.Quote
import dev.luoli.data.Refusal
import dev.luoli.data.RemoteImage
import dev.luoli.data.Sent
import dev.luoli.data.Step
import dev.luoli.data.Thread
import dev.luoli.data.ThreadItem
import java.io.File
import java.io.OutputStream
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import java.util.UUID
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.time.Clock
import kotlin.time.Duration
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.seconds
import kotlin.time.Instant
import kotlin.time.TimeSource
import kotlin.time.toKotlinInstant
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.channelFlow
import kotlinx.coroutines.flow.collect
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.takeWhile
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private val TODAY = LocalDate.of(2026, 12, 23)
private fun at(daysAgo: Int, time: String): Instant {
    val (h, m) = time.split(':').map(String::toInt)
    return TODAY.minusDays(daysAgo.toLong()).atTime(LocalTime.of(h, m)).atZone(ZoneId.systemDefault()).toInstant().toKotlinInstant()
}

/** 从编好的 16:48 开始走的钟 */
class FakeClock : Clock {
    private val started = TimeSource.Monotonic.markNow()
    override fun now() = at(0, "16:48") + started.elapsedNow()
}

/**
 * 假的核心服务，界面的用例用它。她照 [SCRIPTS] 依次回；说的话里有「出错」时这次回复会失败，重试就好；
 * 有「慢」时这一句要过四秒才收下；有「卡住」时最后一个工具一直在执行，直到中止。回复的序号在开始时就留好，途中再说的排在它后面，和核心一样。
 * [pace] 是快慢：测试里用小一点的数，说到一半也能改。[quiet] 时不会自己来新消息。
 */
class FakeRepository(
    private val scope: CoroutineScope,
    private val clock: Clock,
    private val cache: File? = null,
    var pace: Double = 1.0,
    quiet: Boolean = false,
) : ConnectedRepository {
    private class Box(val row: Conversation, val items: List<ThreadItem>, val shown: Int, val loading: Boolean = false, val next: Int = items.size + 1)

    private val boxes = MutableStateFlow(fakeConversations().associate { it.id to build(it) })
    private val rows = MutableStateFlow<List<Conversation>?>(null)
    override val link = MutableStateFlow<Link>(Link.Online)
    override val conversations: StateFlow<List<Conversation>?> = rows
    override val live = MutableStateFlow<Map<String, LiveReply>>(emptyMap())
    /** 取最新的一批要多久，用例和手工重现时调慢；[Duration.INFINITE] 是一直取不到 */
    var slow = Duration.ZERO
    /** 最新的一批取不到的原因。改了以后要 [refresh] 才会再取 */
    var broken: String? = null
    private val again = MutableStateFlow(0)
    /** 发消息会怎么失败 */
    var refuses: String? = null
    /** 密码是它才对 */
    var password = "对的密码"
    var refusal: LoginResult = LoginResult.Rejected(Refusal.WRONG, "密码错误", null)
    /** 被叫过连、断、重新连，依次记着 */
    val calls = CopyOnWriteArrayList<String>()
    override fun connect() { calls += "连" }
    override fun disconnect() { calls += "断" }
    override fun reconnect() { calls += "重连" }

    /** 图给到一半时先做这件事 */
    var midway: suspend () -> Unit = {}
    /** 取过几次图 */
    var fetched = 0
        private set
    /** 每个会话上次给出去的，也就是界面手上的 */
    private val held = HashMap<String, Thread>()
    private val jobs = HashMap<String, Job>()
    private var turns = 0
    private var made = 0

    init {
        publish()
        if (!quiet) scope.launch {
            rest(7.seconds)
            append("regex") { seq -> ThreadItem.Person("regex-$seq", seq, clock.now(), false, "一只橘子", null, "懂了！原来是少了结尾", emptyList()) }
        }
    }

    private fun build(c: FakeConversation): Box {
        val items = c.lines.mapIndexed { i, line ->
            val id = "${c.id}-${i + 1}"
            val time = at(c.daysAgo, line.time) + i.milliseconds
            when (line) {
                is Says -> ThreadItem.Person(
                    id, i + 1, time, line.who == "我", line.who ?: "", null, line.text, listOfNotNull(line.picture?.let(::picture)),
                    line.quotes.map { q -> Quote(q.at != null, q.who, q.text, q.at?.let { at(it.first, it.second) }) },
                )
                is Replies -> ThreadItem.Her(id, i + 1, time, line.steps, line.text, emptyList(), line.ending, line.sent)
                is Event -> ThreadItem.Note(id, i + 1, time, line.text)
            }
        }
        val avatar = c.avatar?.let { "file:///android_asset/fake/av_$it.webp" }
        return Box(counted(Conversation(c.id, c.kind, c.title, avatar, items.last().at, null, 0, c.read), items), items, PAGE)
    }

    private fun counted(row: Conversation, items: List<ThreadItem>): Conversation {
        val last = items.lastOrNull { it !is ThreadItem.Note }
        return row.copy(
            lastAt = last?.at ?: row.lastAt,
            preview = when (last) {
                is ThreadItem.Person -> Preview(last.author, false, if (last.images.isEmpty()) last.text else "[图片] ${last.text}".trim())
                is ThreadItem.Her -> Preview(null, true, last.text.take(80))
                else -> null
            },
            unread = items.count { it.seq > row.readSeq && if (row.kind == Kind.WEB) it is ThreadItem.Her else it is ThreadItem.Person && !it.mine && row.kind != Kind.CLI },
        )
    }

    /** 断着时列表不动，连上的那一刻换成新的 */
    private fun publish() {
        if (rows.value == null || link.value == Link.Online) rows.value = latest()
    }

    private fun latest() = boxes.value.values.map { it.row }.sortedByDescending { it.lastAt }

    private fun change(id: String, how: (Box) -> Box) {
        boxes.update { it + (id to how(it.getValue(id))) }
        publish()
    }

    /** [at] 是早先占好的序号 */
    private fun append(id: String, at: Int? = null, make: (Int) -> ThreadItem): Int {
        var seq = 0
        change(id) { box ->
            seq = at ?: box.next
            val items = (box.items + make(seq)).sortedBy { it.seq }
            Box(counted(box.row, items), items, box.shown + 1, next = maxOf(box.next, seq + 1))
        }
        return seq
    }

    /** 断开、连上。和真的一样，先换新列表，再说连上了 */
    fun connect(on: Boolean) {
        if (on) rows.value = latest()
        link.value = if (on) Link.Online else Link.Connecting
    }

    /** 用例和手工重现用：来 [count] 条没看过的。[fresh] 是断开期间漏掉的超过了一批：手上的全部不要，只剩最新的一批 */
    fun arrive(id: String, count: Int, fresh: Boolean = false) = change(id) { box ->
        val news = List(count) { i ->
            val seq = box.next + i
            if (box.row.kind == Kind.WEB) ThreadItem.Her("$id-$seq", seq, clock.now(), emptyList(), "新来的第 ${i + 1} 条", emptyList(), Ending.DONE)
            else ThreadItem.Person("$id-$seq", seq, clock.now(), false, "阿岚", null, "新来的第 ${i + 1} 条", emptyList())
        }
        val items = box.items + news
        Box(counted(box.row, items), items, if (fresh) PAGE else box.shown + count, next = box.next + count)
    }

    /** 在别处删掉了 */
    fun drop(id: String) {
        boxes.update { it - id }
        publish()
    }

    /** 来一行灰字 */
    fun note(id: String, text: String): Int = append(id) { ThreadItem.Note("$id-$it", it, clock.now(), text) }

    /** 先占一个序号 */
    private fun reserve(id: String): Int {
        val seq = boxes.value.getValue(id).next
        change(id) { Box(it.row, it.items, it.shown, it.loading, next = seq + 1) }
        return seq
    }

    private suspend fun rest(time: Duration) = delay(time * pace)

    override suspend fun login(password: String): LoginResult {
        rest(300.milliseconds)
        if (password != this.password) return refusal
        link.value = Link.Online
        return LoginResult.Ok
    }

    override suspend fun logout() {
        link.value = Link.SignedOut()
    }

    /** 设没设过密码 */
    var set = true
    override suspend fun passwordSet() = set

    /** 图都在测试自己的包里，发出去的在 [cache] 里 */
    override suspend fun image(url: String, into: OutputStream): Result<Unit> = withContext(Dispatchers.IO) {
        fetched++
        runCatching {
            val bytes = if ("/fake/" !in url) File(url.removePrefix("file://")).readBytes()
            else InstrumentationRegistry.getInstrumentation().context.assets.open("fake/" + url.substringAfterLast('/')).use { it.readBytes() }
            into.write(bytes, 0, bytes.size / 2)
            midway()
            into.write(bytes, bytes.size / 2, bytes.size - bytes.size / 2)
        }
    }

    override fun refresh(conversationId: String) = again.update { it + 1 }

    private fun Box.thread() = Thread(items.takeLast(shown), items.size > shown, loading, null)

    /** 和真的一样：先给手上有的，取到最新的一批再往下给；断着时停在那里，连上以后重新取 */
    override fun thread(conversationId: String): Flow<Thread> = channelFlow {
        val old = held[conversationId]
        if (slow > Duration.ZERO || broken != null) send(old?.copy(latest = Latest.Loading) ?: Thread(emptyList(), hasMore = false, loading = true, error = null))
        else if (link.value != Link.Online) send(held[conversationId] ?: boxes.value.getValue(conversationId).thread())
        link.map { it == Link.Online }.distinctUntilChanged().collectLatest { on ->
            if (!on) return@collectLatest
            again.takeWhile {
                held[conversationId]?.let { send(it.copy(latest = Latest.Loading)) }
                delay(slow)
                val why = broken
                if (why != null) send(held[conversationId]?.copy(latest = Latest.Failed(why)) ?: Thread(emptyList(), hasMore = false, loading = false, error = why))
                why != null
            }.collect()
            boxes.map { it[conversationId] }.filterNotNull().collect { box -> send(box.thread().also { held[conversationId] = it }) }
        }
    }

    override suspend fun loadOlder(conversationId: String): Result<Unit> {
        change(conversationId) { Box(it.row, it.items, it.shown, loading = true, next = it.next) }
        rest(250.milliseconds)
        delay(slow.coerceAtMost(30.seconds))
        if (slow.isInfinite()) {
            change(conversationId) { Box(it.row, it.items, it.shown, next = it.next) }
            return Result.failure(IllegalStateException("读取超时"))
        }
        change(conversationId) { Box(it.row, it.items, minOf(it.items.size, it.shown + PAGE), next = it.next) }
        return Result.success(Unit)
    }

    override suspend fun markRead(conversationId: String, seq: Int) {
        change(conversationId) { box ->
            if (seq <= box.row.readSeq) box else Box(counted(box.row.copy(readSeq = seq), box.items), box.items, box.shown, box.loading, box.next)
        }
        // 断着时列表不动，自己标的先在手上清掉。
        if (link.value != Link.Online && seq >= (held[conversationId]?.messages?.lastOrNull()?.seq ?: 0)) {
            rows.update { all -> all?.map { if (it.id == conversationId) it.copy(readSeq = maxOf(it.readSeq, seq), unread = 0) else it } }
        }
    }

    override suspend fun send(conversationId: String?, text: String, images: List<LocalImage>): Result<Sent> {
        rest(if ("慢" in text) 4.seconds else 120.milliseconds)
        refuses?.let { return Result.failure(IllegalStateException(it)) }
        if (link.value != Link.Online) return Result.failure(IllegalStateException("与核心服务的连接中断"))
        val id = conversationId ?: "new-${++made}".also { new ->
            val title = text.ifEmpty { "图片" }.let { if (it.length > 16) it.take(16) + "…" else it }
            boxes.update { it + (new to Box(Conversation(new, Kind.WEB, title, null, clock.now(), null, 0, 0), emptyList(), PAGE)) }
        }
        val stored = images.map { image ->
            val file = File(cache, "sent-${UUID.randomUUID()}") // 以前跑剩下的还在，不能重名
            image.file.copyTo(file)
            RemoteImage("file://${file.path}", null, null)
        }
        val seq = append(id) { ThreadItem.Person("$id-$it", it, clock.now(), true, "我", null, text, stored) }
        if (jobs[id]?.isActive == true) edit(id) { it.copy(queued = true) } else jobs[id] = scope.launch { reply(id, fails = "出错" in text, stuck = "卡住" in text) }
        return Result.success(Sent(id, seq))
    }

    override suspend fun retry(conversationId: String): Result<Unit> {
        if (jobs[conversationId]?.isActive != true) jobs[conversationId] = scope.launch { reply(conversationId, fails = false) }
        return Result.success(Unit)
    }

    override suspend fun abort(conversationId: String): Result<Unit> {
        jobs[conversationId]?.cancel()
        return Result.success(Unit)
    }

    private fun edit(id: String, how: (LiveReply) -> LiveReply) = live.update { all -> all[id]?.let { all + (id to how(it)) } ?: all }

    private suspend fun reply(id: String, fails: Boolean, stuck: Boolean = false) {
        val script = SCRIPTS[turns++ % SCRIPTS.size]
        val seq = reserve(id)
        val replyId = "$id-r$turns"
        live.update { it + (id to LiveReply(replyId, Phase.THINKING, null, clock.now(), emptyList(), "", false, null)) }
        try {
            rest(420.milliseconds)
            edit(id) { it.copy(steps = listOf(Step.Thinking(script.note, null))) }
            rest(script.think.seconds)
            edit(id) { it.copy(steps = listOf(Step.Thinking(script.note, script.think.seconds))) }
            for (use in script.tools) {
                val running = Step.Tool(use.title, use.about, null, null, null, "$turns ${use.title}", use.detail.copy(result = null, images = emptyList()))
                edit(id) { it.copy(phase = Phase.TOOL, toolTitle = use.title, steps = it.steps + running) }
                rest(if (stuck && use == script.tools.last()) Duration.INFINITE else use.time)
                edit(id) { it.copy(steps = it.steps.dropLast(1) + running.copy(took = use.time, ok = true, detail = use.detail)) }
            }
            edit(id) { it.copy(phase = Phase.REPLYING, toolTitle = null) }
            val text = if (fails) script.text.take(script.text.length / 3) else script.text
            for (piece in Regex("[A-Za-z0-9:.]+|[\\s\\S]{1,3}").findAll(text)) {
                edit(id) { it.copy(text = it.text + piece.value) }
                rest(34.milliseconds)
            }
            rest(320.milliseconds)
            finish(id, seq, replyId, if (fails) Ending.FAILED else Ending.DONE)
        } catch (e: CancellationException) {
            finish(id, seq, replyId, Ending.ABORTED)
            throw e
        }
    }

    /** 先写进历史、再从进行中拿掉；接着看有没有排着的 */
    private fun finish(id: String, seq: Int, replyId: String, ending: Ending) {
        val done = live.value.getValue(id)
        append(id, seq) { ThreadItem.Her(replyId, it, clock.now(), done.steps.map(::settle), done.text, emptyList(), ending) }
        live.update { if (ending == Ending.FAILED) it + (id to done.copy(phase = Phase.FAILED, steps = emptyList(), text = "", queued = false, error = "模型服务响应超时")) else it - id }
        if (ending == Ending.DONE && boxes.value.getValue(id).items.count { it is ThreadItem.Her } == 1) change(id) {
            Box(it.row.copy(title = if (id.startsWith("new-")) "明天的天气和船票" else it.row.title), it.items, it.shown, next = it.next)
        }
        if (done.queued && ending != Ending.ABORTED) jobs[id] = scope.launch { reply(id, fails = false) }
    }

    private fun settle(step: Step) = when {
        step is Step.Thinking && step.took == null -> step.copy(took = 1.seconds)
        step is Step.Tool && step.ok == null -> UNFINISHED.let { step.copy(ok = false, error = it, detail = step.detail.copy(reason = it)) }
        else -> step
    }

    private companion object {
        const val PAGE = 50
        const val UNFINISHED = "工具调用未完成"
    }
}
