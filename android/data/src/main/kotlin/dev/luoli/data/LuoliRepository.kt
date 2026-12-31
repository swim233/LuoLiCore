package dev.luoli.data

import java.io.File
import java.io.OutputStream
import kotlin.time.Duration
import kotlin.time.Instant
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.StateFlow

/** 界面和数据之间唯一的接口。:data 写真的实现，:app 开发时用假的。 */
interface LuoliRepository {
    /** 连着没有、登录着没有。界面据此显示登录页、「连接中断」 */
    val link: StateFlow<Link>
    /** 会话列表，已按 lastAt 倒序；还没取到时为 null（显示占位），断线时留着上一次的 */
    val conversations: StateFlow<List<Conversation>?>
    /** 进行中的回复，按会话 id */
    val live: StateFlow<Map<String, LiveReply>>

    suspend fun login(password: String): LoginResult
    suspend fun logout()
    /** 核心服务设过登录密码没有。连不上、说不准时为空 */
    suspend fun passwordSet(): Boolean?

    /** 打开一个会话：先给手上有的，再取最新的一批；之后的新消息、编辑都会推新的一份。不再收集时停 */
    fun thread(conversationId: String): Flow<Thread>
    suspend fun loadOlder(conversationId: String): Result<Unit>
    /** 马上再取一次最新的一批，断着时先重连。[Thread.latest] 说取没取到 */
    fun refresh(conversationId: String)
    suspend fun markRead(conversationId: String, seq: Int)

    /** 发一句。conversationId 为 null 时新建。返回以后消息已经在历史里，回复从 live 看 */
    suspend fun send(conversationId: String?, text: String, images: List<LocalImage>): Result<Sent>
    suspend fun retry(conversationId: String): Result<Unit>
    suspend fun abort(conversationId: String): Result<Unit>

    /** 取头像、图片，来一段往 [into] 里写一段，不整张放在内存里。它们要带着登录才取得到，所以经这里取，不把地址直接交出去 */
    suspend fun image(url: String, into: OutputStream): Result<Unit>
}

/** 真的连着核心服务的。什么时候连、什么时候断由 app 定，界面用不着 */
interface ConnectedRepository : LuoliRepository {
    /** 开始收实时事件（到前台时调）。已经连着时不变；断着、正等着重连时马上再连一次 */
    fun connect()

    /** 不收实时事件了（到后台时调）。手上的数据都留着 */
    fun disconnect()

    /** 换了网络（Wi-Fi 换流量）：旧的连接还像活着，其实不通了，马上重新连 */
    fun reconnect()
}

/** 位置上报：设置里的开关和清空。什么时候报、怎么报不用界面管 */
interface Reports {
    /** 开关。没有登录、没有权限时也留着原来的 */
    val on: StateFlow<Boolean>
    suspend fun turn(on: Boolean)

    /** 清空位置记录。先丢掉手机上待发的和正在取的，再告诉核心服务。没告诉成，手机上的也已经丢了。失败的是 [LuoliException] */
    suspend fun clear(): Result<Unit>
}

sealed interface Link {
    /** 还没读出存着的登录，不知道该画登录页还是会话列表 */
    data object Starting : Link
    /** [expired]：本来登录着，被核心服务退出了 */
    data class SignedOut(val expired: Boolean = false) : Link
    data object Connecting : Link
    data object Online : Link
    /** since：从什么时候断的 */
    data class Offline(val since: Instant) : Link
}

sealed interface LoginResult {
    data object Ok : LoginResult
    data class Rejected(val why: Refusal, val message: String, val retryAfter: Duration?) : LoginResult
    data class Unreachable(val message: String) : LoginResult
}

/** 密码错、同一个来源错太多次、密码登录整个停了、还没设过密码 */
enum class Refusal { WRONG, LOCKED, PAUSED, UNSET, OTHER }

enum class Kind { GROUP, PRIVATE, WEB, CLI, OTHER }

data class Conversation(
    val id: String,
    val kind: Kind,
    /** 已经去掉「与 … 的私聊」 */
    val title: String,
    val avatarUrl: String?,
    val lastAt: Instant,
    /** 群聊里带发言人；没有消息时为 null */
    val preview: Preview?,
    val unread: Int,
    val readSeq: Int,
)

data class Preview(val author: String?, val fromHer: Boolean, val text: String)

/** loading、error 说的是第一次取、往前取；[latest] 是最新的一批到手没有 */
data class Thread(
    val messages: List<ThreadItem>, val hasMore: Boolean, val loading: Boolean, val error: String?,
    val latest: Latest = Latest.Ready,
)

/** 不是 [Ready] 时，手上的最后一条后面可能还有。没取到会自己再试，这期间一直是 [Failed]，不来回变 */
sealed interface Latest {
    data object Ready : Latest
    data object Loading : Latest
    data class Failed(val message: String) : Latest
}

sealed interface ThreadItem {
    val id: String
    val seq: Int
    val at: Instant

    data class Person(
        override val id: String, override val seq: Int, override val at: Instant,
        /** 网页、CLI 会话里自己发的 */
        val mine: Boolean,
        val author: String, val avatarUrl: String?,
        val text: String, val images: List<RemoteImage>,
        /** 气泡最上面的引用行：转发自谁、回复了哪一条，照面板的次序和文字 */
        val quotes: List<Quote> = emptyList(),
    ) : ThreadItem

    data class Her(
        override val id: String, override val seq: Int, override val at: Instant,
        val steps: List<Step>, val text: String, val images: List<RemoteImage>, val ending: Ending,
        /** 她发出的文件，一次调用一份。网页会话里的图片仍在 images，画在前面 */
        val sent: List<SentFiles> = emptyList(),
    ) : ThreadItem

    /** 任务到点、监听触发这类一行灰字。[divider] 是段的分隔线，它不是一条消息，seq 是这一段从哪条开始，那一条可能还没有 */
    data class Note(override val id: String, override val seq: Int, override val at: Instant, val text: String, val divider: Boolean = false) : ThreadItem
}

enum class Ending { DONE, ABORTED, FAILED }

/** who 是谁（没有时为 null），text 是原文的一行 */
/** at 是原消息发出的时间，只有转发时有；怎么写由界面定 */
data class Quote(val forward: Boolean, val who: String?, val text: String?, val at: Instant? = null)

/** 一次调用发出的：文件、下面的说明文字、没发出的。files 可以是空的（都是图片，在 images 里），说明文字照样画 */
data class SentFiles(val files: List<SentFile>, val caption: String?, val failed: List<FailedFile>)
/** size 是核心服务写好的（如「220 KB」）。saved 为 false 时写「未保存」（Telegram 会话里的文件不存） */
data class SentFile(val name: String, val size: String, val saved: Boolean)
data class FailedFile(val url: String, val reason: String)

/** 思考和工具，历史消息和进行中的回复用同一种 */
sealed interface Step {
    data class Thinking(val text: String, val took: Duration?) : Step
    /** ok 为 null 是还在执行。error 是出错原因的第一行，[id] 是这次调用的，可能是空的 */
    data class Tool(
        val title: String, val summary: String?, val took: Duration?, val ok: Boolean?, val error: String?,
        val id: String = "", val detail: ToolDetail = ToolDetail(),
    ) : Step
}

/** 点开一个工具看到的，只有核心服务存下来的那一份 */
data class ToolDetail(
    val params: List<Param> = emptyList(),
    /** 只有一个字符串参数，摘要里已经完整写着它 */
    val told: Boolean = false,
    /** 还没有、出错了的为空 */
    val result: ToolResult? = null,
    val images: List<RemoteImage> = emptyList(),
    /** 出错的完整原因；进行中的只有第一行。没有说明的为空 */
    val reason: String? = null,
)

/** key 为空：不是一个键一个值的，value 是整段原文 */
data class Param(val key: String?, val value: String)
/** chars 是原来有多长；truncated 时 text 只有开头 */
data class ToolResult(val text: String, val chars: Int, val truncated: Boolean)

/** phase 是界面上写的状态：等待合并、思考中、调用工具（toolTitle）、回复中 */
data class LiveReply(
    val replyId: String?, val phase: Phase, val toolTitle: String?, val startedAt: Instant,
    val steps: List<Step>, val text: String,
    /** 还排着一次 */
    val queued: Boolean,
    /** 出错时的一句话，留到下一次回复开始 */
    val error: String?,
)

/** RETRY：请求失败后核心服务自己在重试，界面写「重试中」，同面板 */
enum class Phase { WAITING, THINKING, TOOL, REPLYING, RETRY, FAILED }

data class RemoteImage(val url: String, val width: Int?, val height: Int?)
/** 手机上的一张图，已经转成核心服务收的格式。发的时候才读，发完以前 [file] 不能动 */
data class LocalImage(val file: File, val mediaType: String)
data class Sent(val conversationId: String, val seq: Int?)
