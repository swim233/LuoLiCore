package dev.luoli.data

import dev.luoli.data.LuoliException.Reason
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlin.time.Duration
import kotlin.time.toJavaDuration
import kotlinx.coroutines.CancellableContinuation
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import okhttp3.Call
import okhttp3.Callback
import okhttp3.ConnectionPool
import okhttp3.Dispatcher
import okhttp3.Headers
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.Response
import okhttp3.sse.EventSource
import okhttp3.sse.EventSourceListener
import okhttp3.sse.EventSources
import okio.BufferedSink

internal const val unreachable = "无法连接核心服务"
private const val notSignedIn = "登录已失效，请重新登录"
internal const val badReply = "无法读取核心服务的响应"

/** 一次回应。body 只在要原始字节时用 */
internal class Answer(val status: Int, val bytes: ByteArray, val headers: Headers)

/**
 * 核心服务的接口：地址、cookie、出错换成 [LuoliException]。cookie 只发给 [base]：不跟着跳转走，图片的地址也要先对过
 */
internal class Server(
    baseUrl: String,
    private val cookies: CookieStore,
    private val silence: Duration,
    /** 用例借它换掉 OkHttp 的零件 */
    tune: OkHttpClient.Builder.() -> Unit = {},
    /** 没有登录了（失效、退出），cookie 已经去掉 */
    private val onSignedOut: () -> Unit,
) {
    val base: HttpUrl = baseUrl.toHttpUrl()

    private val template = OkHttpClient.Builder()
        .followRedirects(false)
        .followSslRedirects(false)
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .writeTimeout(30, TimeUnit.SECONDS)
        .apply(tune)
        .build()

    /**
     * 一套连接。图片另用一套连接和名额：下得慢时，别的请求不用排在它们后面。
     * 名额是同时最多几个请求，OkHttp 默认 5 个，而实时事件一直占着一个，所以图片以外的放宽
     */
    private inner class Lines {
        val main: OkHttpClient = template.newBuilder()
            .connectionPool(ConnectionPool()).dispatcher(Dispatcher().apply { maxRequestsPerHost = maxRequests }).build()
        val images: OkHttpClient = template.newBuilder().connectionPool(ConnectionPool()).dispatcher(Dispatcher()).build()

        // 心跳是注释行，okhttp-sse 不往外报；它也是字节，所以直接限制多久没读到东西
        val events = EventSources.createFactory(main.newBuilder().readTimeout(silence.toJavaDuration()).build())

        /** 关掉空着的。关 HTTPS 的连接要先往网上写一句，安卓不许在主线程上做，所以交给 OkHttp 自己的线程 */
        fun close() = main.dispatcher.executorService.execute {
            main.connectionPool.evictAll()
            images.connectionPool.evictAll()
        }
    }

    @Volatile
    private var lines = Lines()

    @Volatile
    var cookie: String? = null
        private set
    private val saving = Mutex()

    fun absolute(path: String): String = base.resolve(path)?.toString().orEmpty()

    suspend fun loadCookie() {
        cookie = attempt { cookies.load() }?.takeIf(::sendable)
    }

    /**
     * 手上的还是 [from] 时换成 [to]（null 是没有登录了）。晚到的旧回应换不掉新登录的。
     * 存不下也接着用，只是下次打开要重新登录
     */
    private suspend fun replaceCookie(from: String?, to: String?, then: () -> Unit = {}) {
        synchronized(this) {
            if (cookie != from) return
            if (cookie == to) return then()
            cookie = to
        }
        then()
        // 正在跑的请求可能就是被这一下取消的，也要存完
        withContext(NonCancellable) { saving.withLock { attempt { cookies.save(cookie) } } }
    }

    /** 带着 [sentWith] 的请求被回了 401 */
    suspend fun expire(sentWith: String) = replaceCookie(sentWith, null, onSignedOut)

    private suspend fun <T> attempt(run: suspend () -> T): T? =
        try {
            run()
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            null
        }

    // ---- 各个接口 ----

    suspend fun conversations(): List<RowDto> =
        get("api/conversations").items("conversations").mapNotNull { it.read<RowDto>() }

    suspend fun conversation(id: String): DetailDto =
        get("api/conversations", id).read<DetailDto>() ?: throw LuoliException(Reason.FAILED, badReply)

    suspend fun messages(id: String, limit: Int, before: Int? = null): PageDto {
        val query = listOfNotNull("limit" to limit, before?.let { "before" to it })
        val body = get("api/conversations", id, "messages", query = query)
        val more = ((body as? JsonObject)?.get("hasMore") as? JsonPrimitive)?.booleanOrNull == true
        return PageDto(body.items("messages").mapNotNull { it.read<MessageDto>() }, more)
    }

    suspend fun avatars(): Map<String, Map<String, String>> =
        (get("api/avatars") as? JsonObject)?.get("avatars")?.read() ?: emptyMap()

    suspend fun markRead(id: String, seq: Int): RowDto? =
        post(url("api/conversations", id, "read"), JsonObject(mapOf("seq" to JsonPrimitive(seq)))).read()

    suspend fun abort(id: String) {
        post(url("api/chat", id, "abort"), JsonObject(emptyMap()))
    }

    /** 只有 202 算收下 */
    suspend fun chat(body: JsonObject): JsonObject {
        val reply = send(jsonRequest(url("api/chat"), body))
        if (reply.status != 202) throw refusal(reply)
        return reply.json() as? JsonObject ?: throw LuoliException(Reason.FAILED, badReply)
    }

    suspend fun upload(image: LocalImage): String {
        val type = image.mediaType.toMediaTypeOrNull() ?: throw LuoliException(Reason.REFUSED, "不支持此图片格式")
        val request = Request.Builder().url(url("api/files")).post(Bytes(image.bytes, type, once = false))
        val body = checked(send(request)).json() as? JsonObject
        return body?.text("url") ?: throw LuoliException(Reason.FAILED, badReply)
    }

    suspend fun file(address: String): ByteArray {
        val target = base.resolve(address)
        if (target == null || target.scheme != base.scheme || target.host != base.host || target.port != base.port) {
            throw LuoliException(Reason.REFUSED, "图片不在核心服务上")
        }
        return checked(send(Request.Builder().url(target), lines.images)).bytes
    }

    /** 登录：密码错、被锁都不算出错，看回应的状态码 */
    suspend fun login(password: String): Answer {
        val body = JsonObject(mapOf("password" to JsonPrimitive(password)))
        return exchange(jsonRequest(url("api/auth/login"), body), cookie)
    }

    /** 先在手机上退出，再告诉核心服务；告诉不成也算退出了 */
    suspend fun logout() {
        val sentWith = cookie ?: return
        expire(sentWith)
        attempt { lines.main.newCall(jsonRequest(url("api/auth/logout"), JsonObject(emptyMap())).signed(sentWith).build()).await() }
    }

    /** 回应里带的新 cookie 换掉手上的 */
    suspend fun takeCookie(sentWith: String?, headers: Headers) {
        val fresh = headers.values("Set-Cookie").mapNotNull(::loginCookie).lastOrNull() ?: return
        if (sendable(fresh)) replaceCookie(sentWith, fresh)
    }

    fun openEvents(sentWith: String, listener: EventSourceListener): EventSource =
        lines.events.newEventSource(Request.Builder().url(url("api/events")).signed(sentWith).build(), listener)

    /**
     * 之后的请求都走新的连接。换了网络、睡了一觉以后，旧的多半没反应了，自己却不知道；上面还有别的请求时关不掉，
     * 新的请求又会接着走它，一直等到超时。所以整套换掉，旧的上面还没完的由它自己完
     */
    @Synchronized
    fun renewConnections() {
        val old = lines
        lines = Lines()
        old.close()
    }

    // ---- 收发 ----

    private fun url(vararg path: String, query: List<Pair<String, Any>> = emptyList()): HttpUrl {
        val builder = base.newBuilder()
        // 会话 id 当一整段放，里面的斜杠会转义
        path.forEachIndexed { index, part ->
            if (index == 0) builder.addPathSegments(part) else builder.addPathSegment(part)
        }
        query.forEach { (name, value) -> builder.addQueryParameter(name, value.toString()) }
        return builder.build()
    }

    private fun jsonRequest(url: HttpUrl, body: JsonObject) =
        Request.Builder().url(url).post(Bytes(body.toString().toByteArray(), jsonType, once = true))

    private suspend fun get(vararg path: String, query: List<Pair<String, Any>> = emptyList()): JsonElement =
        checked(send(Request.Builder().url(url(*path, query = query)))).json()

    private suspend fun post(url: HttpUrl, body: JsonObject): JsonElement = checked(send(jsonRequest(url, body))).json()

    /** 要登录的请求 */
    private suspend fun send(request: Request.Builder, client: OkHttpClient = lines.main): Answer {
        val sentWith = cookie ?: throw LuoliException(Reason.SIGNED_OUT, notSignedIn)
        val reply = exchange(request, sentWith, client)
        if (reply.status == 401) {
            expire(sentWith)
            throw LuoliException(Reason.SIGNED_OUT, notSignedIn, 401)
        }
        return reply
    }

    private suspend fun exchange(request: Request.Builder, sentWith: String?, client: OkHttpClient = lines.main): Answer {
        val reply = client.newCall(request.signed(sentWith).build()).await()
        if (reply.status != 401) takeCookie(sentWith, reply.headers)
        return reply
    }

    private fun Request.Builder.signed(cookie: String?) = apply {
        header("User-Agent", "LuoLi (Android)")
        if (cookie != null) header("Cookie", cookie)
    }

    private fun checked(reply: Answer): Answer = if (reply.status in 200..299) reply else throw refusal(reply)

    private fun Answer.json(): JsonElement =
        parse(bytes.decodeToString()) ?: throw LuoliException(Reason.FAILED, badReply, status)

    companion object {
        private val jsonType = "application/json".toMediaType()
        private const val maxRequests = 64

        /** 核心服务出错时带着一句说明；没有的（如反向代理回的 502）当没连上核心服务 */
        fun refusal(reply: Answer): LuoliException {
            val said = (parse(reply.bytes.decodeToString()) as? JsonObject)?.text("error")
            return when {
                said == null -> LuoliException(Reason.FAILED, unreachable, reply.status)
                reply.status == 500 -> LuoliException(Reason.FAILED, said, reply.status)
                else -> LuoliException(Reason.REFUSED, said, reply.status)
            }
        }

        private fun JsonElement.items(key: String): List<JsonElement> = ((this as? JsonObject)?.get(key) as? JsonArray).orEmpty()

        private val cookieName = Regex("^(__Host-)?luoli_login$")

        /** Set-Cookie 里登录的那一个，写成请求里的样子；别的 cookie、清掉它的都不算（登录失效看 401） */
        private fun loginCookie(header: String): String? = header.substringBefore(';').trim()
            .takeIf { cookieName.matches(it.substringBefore('=')) && it.substringAfter('=', "").isNotEmpty() }

        private fun sendable(cookie: String) = cookie.isNotEmpty() && cookie.all { it in ' '..'~' }
    }
}

/**
 * 请求体。[once]：不许 OkHttp 断线时自己再发一遍。它默认会，而发消息、输密码多发一遍都是错的
 */
private class Bytes(private val bytes: ByteArray, private val type: MediaType, private val once: Boolean) : RequestBody() {
    override fun contentType() = type
    override fun contentLength() = bytes.size.toLong()
    override fun isOneShot() = once
    override fun writeTo(sink: BufferedSink) {
        sink.write(bytes)
    }
}

/** 发出去，读完整个回应 */
private suspend fun Call.await(): Answer = suspendCancellableCoroutine { waiting: CancellableContinuation<Answer> ->
    waiting.invokeOnCancellation { cancel() }
    enqueue(object : Callback {
        override fun onResponse(call: Call, response: Response) {
            val reply = try {
                response.use { Answer(it.code, it.body.bytes(), it.headers) }
            } catch (_: IOException) {
                return onFailure(call, IOException())
            }
            waiting.resume(reply)
        }

        // 原来的异常里有地址，不往外带
        override fun onFailure(call: Call, e: IOException) {
            if (waiting.isActive) waiting.resumeWithException(LuoliException(Reason.OFFLINE, unreachable))
        }
    })
}
