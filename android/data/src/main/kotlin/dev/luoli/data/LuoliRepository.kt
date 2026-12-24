package dev.luoli.data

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

    /** 打开一个会话：先给手上有的，再取最新的一批；之后的新消息、编辑都会推新的一份。不再收集时停 */
    fun thread(conversationId: String): Flow<Thread>
    suspend fun loadOlder(conversationId: String): Result<Unit>
    suspend fun markRead(conversationId: String, seq: Int)

    /** 发一句。conversationId 为 null 时新建。返回以后消息已经在历史里，回复从 live 看 */
    suspend fun send(conversationId: String?, text: String, images: List<LocalImage>): Result<Sent>
    suspend fun retry(conversationId: String): Result<Unit>
    suspend fun abort(conversationId: String): Result<Unit>
}

sealed interface Link {
    data object SignedOut : Link
    data object Connecting : Link
    data object Online : Link
    /** since：从什么时候断的 */
    data class Offline(val since: Instant) : Link
}

sealed interface LoginResult {
    data object Ok : LoginResult
    data class Rejected(val message: String, val retryAfter: Duration?) : LoginResult
    data class Unreachable(val message: String) : LoginResult
}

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

data class Thread(val messages: List<ThreadItem>, val hasMore: Boolean, val loading: Boolean, val error: String?)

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

    /** 任务到点、监听触发这类一行灰字；段的分隔线 */
    data class Note(override val id: String, override val seq: Int, override val at: Instant, val text: String) : ThreadItem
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
    /** ok 为 null 是还在执行 */
    data class Tool(val title: String, val summary: String?, val took: Duration?, val ok: Boolean?, val error: String?) : Step
}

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
/** 已经转成核心服务收的格式 */
data class LocalImage(val bytes: ByteArray, val mediaType: String)
data class Sent(val conversationId: String, val seq: Int?)
