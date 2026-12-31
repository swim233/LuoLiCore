package dev.luoli.data

import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FilterOutputStream
import java.net.InetAddress
import java.net.Socket
import java.net.SocketAddress
import java.net.URLDecoder
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.LinkedBlockingQueue
import javax.net.SocketFactory
import kotlin.time.Clock
import kotlin.time.Duration
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import mockwebserver3.Dispatcher
import mockwebserver3.MockResponse
import mockwebserver3.MockResponseBody
import mockwebserver3.MockWebServer
import mockwebserver3.RecordedRequest
import okhttp3.OkHttpClient
import okio.BufferedSink

/** 写 JSON：obj("seq" to 1, "message" to obj(...)) */
fun obj(vararg fields: Pair<String, Any?>) = JsonObject(fields.associate { (key, value) -> key to jsonOf(value) })

private fun jsonOf(value: Any?): JsonElement = when (value) {
    null -> JsonNull
    is JsonElement -> value
    is Boolean -> JsonPrimitive(value)
    is Number -> JsonPrimitive(value)
    is List<*> -> JsonArray(value.map(::jsonOf))
    else -> JsonPrimitive(value.toString())
}

fun words(text: String) = obj("type" to "text", "text" to text)

private operator fun JsonObject.plus(fields: JsonObject) = JsonObject(this as Map<String, JsonElement> + fields)

/** 假的核心服务：有历史、会话列表和实时事件，形状照 src/server/types.ts。内容都是编的 */
class FakeCore : Dispatcher(), AutoCloseable {
    val web = MockWebServer().also { it.dispatcher = this }
    val url get() = web.url("/").toString()

    /** 收到过的请求，如「GET /api/conversations」，不带查询参数 */
    val calls = CopyOnWriteArrayList<Pair<String, RecordedRequest>>()
    fun count(call: String) = calls.count { it.first == call }
    fun last(call: String) = calls.last { it.first == call }.second

    /** 先问它，返回 null 照平常的回 */
    @Volatile var override: (call: String, request: RecordedRequest) -> MockResponse? = { _, _ -> null }

    /** 卡住一次回应用的门，用例失败时也会放开 */
    class Gate {
        private val reached = CountDownLatch(1)
        private val opened = CountDownLatch(1)
        val waiting get() = reached.count == 0L
        fun pass() {
            reached.countDown()
            opened.await()
        }
        fun open() = opened.countDown()
    }
    private val gates = CopyOnWriteArrayList<Gate>()
    fun gate() = Gate().also { gates += it }

    @Volatile var token = "token-1"
    @Volatile var passwordSet = true
    private val rows = LinkedHashMap<String, JsonObject>()
    private val messages = HashMap<String, MutableList<JsonObject>>()
    private val segments = HashMap<String, List<JsonObject>>()
    private val streams = CopyOnWriteArrayList<Stream>()
    /** 现场：会话 id → 这个回复 */
    val scene = LinkedHashMap<String, JsonObject>()
    /** 收下的位置，照收到的先后；id 见过的不再记。清空时一起没 */
    val points = CopyOnWriteArrayList<JsonObject>()
    @Volatile var interval = obj("minutes" to 60)
    /** 标记的地点，按编号 */
    val places = java.util.concurrent.ConcurrentSkipListMap<String, JsonObject>()
    private var liveSeq = 100
    private var ids = 0

    /** 一条 SSE。HTTP/1.1 的要自己分块写。空串是正常结束 */
    private class Stream(val chunked: Boolean) : MockResponseBody {
        val queue = LinkedBlockingQueue<String>()
        override val contentLength = -1L
        override fun writeTo(sink: BufferedSink) {
            while (true) {
                val text = queue.take()
                if (!chunked) sink.writeUtf8(if (text == BROKEN) "" else text).flush()
                // 读不懂的块长：对面当连接坏了
                else if (text == BROKEN) sink.writeUtf8("坏了\r\n").flush()
                else sink.writeHexadecimalUnsignedLong(text.toByteArray().size.toLong()).writeUtf8("\r\n").writeUtf8(text).writeUtf8("\r\n").flush()
                if (text.isEmpty() || text == BROKEN) return
            }
        }
    }

    val connected get() = streams.size
    val unsent get() = streams.sumOf { it.queue.size }

    @Synchronized
    fun conversation(id: String, kind: String = "web", vararg fields: Pair<String, Any?>) {
        val now = Clock.System.now().toString()
        rows[id] = obj(
            "id" to id, "platform" to if (kind == "web" || kind == "cli") kind else "telegram", "kind" to kind,
            "title" to "会话 $id", "createdAt" to now, "lastAt" to now, "messages" to 0, "segments" to 1, "unread" to 0,
            "readSeq" to 0, "memories" to 0,
        ) + obj(*fields)
        if (id !in messages) messages[id] = mutableListOf()
    }

    @Synchronized
    fun row(id: String, vararg fields: Pair<String, Any?>, push: Boolean = true) {
        rows[id] = rows.getValue(id) + obj(*fields)
        if (push) push("conversation", rows.getValue(id))
    }

    @Synchronized
    fun rowOf(id: String) = rows.getValue(id)

    @Synchronized
    fun remove(id: String) {
        rows -= id
    }

    @Synchronized
    fun segments(id: String, vararg all: JsonObject) {
        segments[id] = all.toList()
    }

    /** 写进历史，推 message 和 conversation。[id] 相同的算编辑 */
    @Synchronized
    fun write(
        conversation: String, text: String, role: String = "user", seq: Int? = null, id: String = "m-${++ids}",
        parts: List<JsonObject> = listOf(words(text)), metadata: JsonObject? = null, push: Boolean = true,
        extra: JsonObject = obj(),
    ): Int {
        val all = messages.getValue(conversation)
        val old = all.indexOfFirst { it.text("id") == id }
        val number = seq ?: if (old >= 0) all[old].int("seq") else (all.lastOrNull()?.int("seq") ?: 0) + 1
        val now = Clock.System.now().toString()
        val dto = obj(
            "seq" to number, "id" to id, "role" to role, "createdAt" to now,
            "message" to obj(
                "id" to id, "role" to role, "parts" to parts,
                "metadata" to (metadata ?: if (role == "user") obj("author" to obj("name" to "阿柠"), "createdAt" to now) else obj("createdAt" to now)),
            ),
            "tools" to obj(), "images" to obj(),
        ) + extra
        if (old >= 0) all[old] = dto else all += dto
        all.sortBy { it.int("seq") }
        val last = all.last()
        val lastText = ((last["message"] as JsonObject)["parts"] as JsonArray).filterIsInstance<JsonObject>().firstNotNullOfOrNull { it.text("text") }
        val preview = obj("seq" to last.int("seq"), "createdAt" to now, "role" to last.text("role"), "text" to lastText.orEmpty())
        if (push) push("message", obj("conversationId" to conversation, "message" to dto, "edited" to (old >= 0)))
        row(conversation, "messages" to all.size, "last" to preview, "lastAt" to now, push = push)
        return number
    }

    /** 推一个 live 事件。[skip] 是假装中间丢了几个 */
    @Synchronized
    fun live(type: String, conversation: String, vararg fields: Pair<String, Any?>, skip: Int = 0) {
        liveSeq += 1 + skip
        push(
            "live",
            obj("type" to type, "seq" to liveSeq, "conversationId" to conversation, "at" to Clock.System.now().toString()) + obj(*fields),
        )
    }

    @Synchronized
    fun push(event: String, data: JsonElement) {
        streams.forEach { it.queue += "event: $event\ndata: $data\n\n" }
    }

    fun raw(text: String) = streams.forEach { it.queue += text }

    /** 掐断全部实时事件的连接。[politely] 是核心服务自己结束的（退出、积压太多） */
    fun drop(politely: Boolean = false) {
        val all = streams.toList()
        streams.clear()
        all.forEach { it.queue += if (politely) "" else BROKEN }
    }

    @Synchronized
    private fun openStream(chunked: Boolean): MockResponse {
        val stream = Stream(chunked)
        val hello = obj("startedAt" to "2026-01-01T00:00:00Z", "live" to obj("seq" to liveSeq, "replies" to scene.values.toList()))
        stream.queue += "event: hello\ndata: $hello\n\n"
        streams += stream
        return MockResponse.Builder().addHeader("Content-Type", "text/event-stream").body(stream)
            .apply { if (chunked) setHeader("Transfer-Encoding", "chunked") }.build()
    }

    override fun dispatch(request: RecordedRequest): MockResponse {
        val path = request.url.encodedPath
        val call = "${request.method} $path"
        calls += call to request
        override(call, request)?.let { return it }
        if (call == "GET /api/auth") return answer(obj("loggedIn" to false, "passwordSet" to passwordSet, "passkeyAvailable" to false, "passkeyAdded" to false))
        if (call == "POST /api/auth/login") {
            val right = request.json().text("password") == PASSWORD
            return if (right) MockResponse.Builder().code(204).addHeader("Set-Cookie", cookie(token)).build()
            else answer(obj("error" to "密码错误", "code" to "wrong-password"), 401)
        }
        if (request.headers["Cookie"] != "__Host-luoli_login=$token") return answer(obj("error" to "未登录"), 401)
        if (request.method != "GET" && request.headers["Content-Type"]?.startsWith("image/") != true &&
            request.headers["Content-Type"]?.startsWith("application/json") != true
        ) return answer(obj("error" to "请求体必须是 JSON"), 415)
        return route(call, path.split('/').filter { it.isNotEmpty() }, request)
    }

    @Synchronized
    private fun route(call: String, path: List<String>, request: RecordedRequest): MockResponse = when {
        call == "GET /api/events" -> openStream(chunked = request.version == "HTTP/1.1")
        call == "GET /api/conversations" -> answer(obj("conversations" to rows.values.toList()))
        call == "GET /api/location" -> answer(obj("interval" to interval, "places" to places.values.toList(), "last" to null))
        path.take(3) == listOf("api", "location", "places") -> place(path.getOrNull(3)?.let { URLDecoder.decode(it, Charsets.UTF_8) }, request)
        call == "POST /api/location/points" -> takePoints(request)
        call == "DELETE /api/location/points" -> MockResponse.Builder().code(204).build().also { points.clear() }
        call == "GET /api/avatars" -> answer(obj("avatars" to obj("telegram" to obj("7" to "/api/files/face.jpg"))))
        call == "POST /api/auth/logout" -> MockResponse.Builder().code(204).addHeader("Set-Cookie", "__Host-luoli_login=; Max-Age=0; Path=/").build()
        call == "POST /api/files" -> answer(obj("url" to "luoli-file:${request.body!!.utf8()}.jpg", "src" to "/api/files/x.jpg"))
        path.take(2) == listOf("api", "files") -> MockResponse.Builder().body("图").build()
        call == "POST /api/chat" -> chat(request.json())
        path.last() == "abort" -> answer(obj("aborted" to true))
        path.last() == "read" -> {
            row(path[2], "readSeq" to request.json().int("seq"), "unread" to 0)
            answer(rows.getValue(path[2]))
        }
        path.last() == "messages" -> {
            val before = request.url.queryParameter("before")?.toInt() ?: Int.MAX_VALUE
            val limit = request.url.queryParameter("limit")!!.toInt()
            val all = messages.getValue(path[2]).filter { it.int("seq") < before }
            answer(obj("messages" to all.takeLast(limit), "hasMore" to (all.size > limit)))
        }
        path.take(2) == listOf("api", "conversations") ->
            rows[path[2]]?.let { answer(obj("conversation" to it, "segments" to segments[path[2]].orEmpty())) }
                ?: answer(obj("error" to "没有这个会话"), 404)
        else -> answer(obj("error" to "没有这个接口"), 404)
    }

    /** 增、改、删标记的地点，照核心服务的规矩：不许重名；整个换掉，没给的回到默认 */
    private fun place(id: String?, request: RecordedRequest): MockResponse {
        if (id != null && id !in places) return answer(obj("error" to "没有这个地点", "code" to "missing"), 404)
        if (request.method == "DELETE") return MockResponse.Builder().code(204).build().also { places -= id!! }
        val asked = request.json()
        if (places.any { (other, it) -> other != id && it.text("name") == asked.text("name") }) {
            return answer(obj("error" to "已有同名的地点", "code" to "duplicate"), 409)
        }
        val new = id ?: "place-${places.size + 1}"
        val place = obj("id" to new, "radius" to 150, "wifi" to emptyList<Any>(), "resident" to false) + asked
        places[new] = place
        return answer(place)
    }

    fun takePoints(request: RecordedRequest): MockResponse {
        val batch = (request.json()["points"] as JsonArray).map { it as JsonObject }
        batch.filterTo(points) { point -> points.none { it.text("id") == point.text("id") } }
        return answer(obj("received" to batch.size))
    }

    /** 收下一句：写进历史，回 202。不会自己开始回复 */
    fun chat(body: JsonObject): MockResponse {
        if (body["retry"] != null) return answer(obj("conversationId" to body.text("conversationId")), 202)
        val id = body.text("conversationId") ?: "new-${++ids}".also { conversation(it) }
        val files = (body["files"] as? JsonArray).orEmpty().map { obj("type" to "file", "mediaType" to "image/jpeg", "url" to it) }
        val text = body.text("text")
        val seq = write(id, text.orEmpty(), parts = listOfNotNull(text?.let(::words)) + files)
        return answer(obj("conversationId" to id, "seq" to seq), 202)
    }

    override fun close() {
        gates.forEach(Gate::open)
        drop()
        web.close()
    }

    companion object {
        private const val BROKEN = "broken"
        const val PASSWORD = "correct horse battery"
        fun cookie(token: String) = "__Host-luoli_login=$token; Max-Age=2592000; Path=/; HttpOnly; Secure; SameSite=Strict"
        fun answer(body: JsonObject, code: Int = 200) =
            MockResponse.Builder().code(code).addHeader("Content-Type", "application/json").body(body.toString()).build()
    }
}

fun RecordedRequest.json() = parse(body!!.utf8()) as JsonObject
fun JsonObject.int(key: String) = (getValue(key) as JsonPrimitive).content.toInt()

class MemoryCookies(@Volatile var value: String? = null) : CookieStore {
    /** 存之前、读之前先等它 */
    @Volatile var before: suspend () -> Unit = {}
    @Volatile var reading: suspend () -> Unit = {}
    override suspend fun load() = value.also { reading() }
    override suspend fun save(cookie: String?) {
        before()
        value = cookie
    }
}

/** 一个用例的场面：假的核心服务，加上连着它的仓库。[signedIn] 是 cookie 已经存着 */
class Stage(signedIn: Boolean = true) {
    val core = FakeCore()
    val cookies = MemoryCookies(if (signedIn) "__Host-luoli_login=${core.token}" else null)
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    /** 重试前各等了多久 */
    val pauses = CopyOnWriteArrayList<Duration>()
    /** 重试前真的等多久 */
    var pause: suspend (Duration) -> Unit = { delay(20) }
    var silence = 60.seconds
    /** 能报位置的手机，要在用 [repo] 之前给 */
    var phone: FakePhone? = null
    /** 取一次位置最多等多久 */
    var fix = 5.seconds
    /** 换掉 OkHttp 的零件 */
    var tune: OkHttpClient.Builder.() -> Unit = {}
    val repo by lazy {
        HttpLuoliRepository(
            core.url, cookies, scope,
            Timing(silence, hello = 2.seconds, message = .3.seconds, next = .2.seconds, shown = .5.seconds, recheck = .05.seconds, fix = fix) {
                pauses += it
                pause(it)
            },
            phone,
            { tune() },
        )
    }

    suspend fun online() {
        repo.connect()
        repo.link.until { it == Link.Online }
        // 头像是连上以后另外取的，等它取完，免得撞上用例接着改的东西
        eventually { core.count("GET /api/avatars") > 0 }
        delay(20)
    }
}

/** 记下在哪些线程上碰过网络。空着的 HTTPS 连接关的时候要往网上写，所以关也算 */
class WatchedSockets : SocketFactory() {
    val threads = CopyOnWriteArrayList<String>()

    private inner class Watched : Socket() {
        private fun touch() {
            threads += java.lang.Thread.currentThread().name
        }
        override fun connect(endpoint: SocketAddress?, timeout: Int) {
            touch()
            super.connect(endpoint, timeout)
        }
        override fun getOutputStream() = object : FilterOutputStream(super.getOutputStream()) {
            override fun write(b: ByteArray, off: Int, len: Int) {
                touch()
                out.write(b, off, len)
            }
        }
        override fun close() {
            touch()
            super.close()
        }
    }

    override fun createSocket(): Socket = Watched()
    override fun createSocket(host: String?, port: Int) = throw UnsupportedOperationException()
    override fun createSocket(host: String?, port: Int, localHost: InetAddress?, localPort: Int) = throw UnsupportedOperationException()
    override fun createSocket(host: InetAddress?, port: Int) = throw UnsupportedOperationException()
    override fun createSocket(address: InetAddress?, port: Int, localAddress: InetAddress?, localPort: Int) = throw UnsupportedOperationException()
}

/** 开过的连接都记着 */
class CountedSockets : SocketFactory() {
    val all = CopyOnWriteArrayList<Socket>()
    override fun createSocket(): Socket = Socket().also { all += it }
    override fun createSocket(host: String?, port: Int) = throw UnsupportedOperationException()
    override fun createSocket(host: String?, port: Int, localHost: InetAddress?, localPort: Int) = throw UnsupportedOperationException()
    override fun createSocket(host: InetAddress?, port: Int) = throw UnsupportedOperationException()
    override fun createSocket(address: InetAddress?, port: Int, localAddress: InetAddress?, localPort: Int) = throw UnsupportedOperationException()
}

fun stage(signedIn: Boolean = true, run: suspend Stage.() -> Unit) {
    val stage = Stage(signedIn)
    stage.core.web.start()
    try {
        runBlocking { withTimeout(20.seconds) { stage.run() } }
    } finally {
        stage.scope.cancel()
        stage.core.close()
    }
}

/** 手机上的一张图，内容就是这几个字 */
fun picture(text: String, mediaType: String = "image/webp") =
    LocalImage(File.createTempFile("luoli", null).apply { deleteOnExit(); writeText(text) }, mediaType)

/** 取一张图，拿到整个内容 */
suspend fun LuoliRepository.image(url: String): Result<ByteArray> = ByteArrayOutputStream().let { into -> image(url, into).map { into.toByteArray() } }

/** 等到成立为止 */
suspend fun <T> Flow<T>.until(check: (T) -> Boolean): T = withTimeout(5.seconds) { first(check) }

suspend fun eventually(what: String = "条件", check: () -> Boolean) {
    val end = System.nanoTime() + 5_000_000_000
    while (!check()) {
        if (System.nanoTime() > end) throw AssertionError("等不到：$what")
        delay(5)
    }
}
