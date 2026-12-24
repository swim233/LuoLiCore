package dev.luoli.app.chat

import dev.luoli.app.core.Picked
import dev.luoli.app.ui.dayLabel
import dev.luoli.app.ui.fullTime
import dev.luoli.app.ui.sameDay
import dev.luoli.data.Ending
import dev.luoli.data.Kind
import dev.luoli.data.LiveReply
import dev.luoli.data.Phase
import dev.luoli.data.Quote
import dev.luoli.data.RemoteImage
import dev.luoli.data.SentFiles
import dev.luoli.data.Step
import dev.luoli.data.ThreadItem
import java.time.ZoneId
import kotlin.time.Instant

/* 对话里从上到下是哪些行。历史消息、正在进行的回复、刚发出还没进历史的话，在这里排成一列。纯函数。 */

sealed interface ChatRow {
    val key: String

    data class Day(override val key: String, val text: String) : ChatRow

    /** 以下是新消息。key 带着画在哪条后面：线挪了地方就是另一行，列表不会跟着它走 */
    data class Cut(val seq: Int) : ChatRow {
        override val key = "cut:$seq"
    }

    /** 段的分隔线不是一条消息，没有 [seq] */
    data class Note(override val key: String, val seq: Int?, val text: String) : ChatRow

    data class Said(
        override val key: String,
        val seq: Int?,
        val at: Instant,
        val mine: Boolean,
        val author: String,
        val avatarUrl: String?,
        val text: String,
        val images: List<Picture>,
        /** 转发自谁、回复了哪一条，写在气泡最上面 */
        val quotes: List<QuoteLine>,
        /** 接着上一条说的：不再写名字、时间，离得也近 */
        val joined: Boolean,
        /** 她正在回复，这一条等着下一次 */
        val queued: Boolean,
        /** 自己刚发出的，从输入框飞过来 */
        val flies: Boolean,
        /** 核心服务还没收下 */
        val sending: Boolean,
    ) : ChatRow

    data class Hers(
        override val key: String,
        val seq: Int?,
        /** 正在回复时为空 */
        val at: Instant?,
        val steps: List<Step>,
        val text: String,
        val images: List<Picture>,
        val sent: List<SentFiles>,
        val ending: Ending,
        /** 还在进行 */
        val live: LiveReply?,
        val error: String?,
        val canRetry: Boolean,
    ) : ChatRow
}

/** 引用行。回复的左边有一道竖线 */
data class QuoteLine(val reply: Boolean, val text: String)

/** 一张图：历史里的给地址，刚发出的手上就有。发成以后手上只剩小图，看大图要照 [Local.remote] 去取，历史里来了才有 */
sealed interface Picture {
    data class Remote(val image: RemoteImage) : Picture
    data class Local(val image: Picked.Ready, val remote: RemoteImage? = null) : Picture
}

/** 刚按下发送的一句。核心服务收下以后有 [seq]，历史里来了同一条就换成那一条，行不变 */
data class Outgoing(
    val key: String,
    val text: String,
    val images: List<Picked.Ready>,
    val at: Instant,
    /** 按下时历史里最后一条的序号 */
    val after: Int,
    val seq: Int? = null,
    /** 按下时她正在回复的那一次是几点开始的，这一句排在它后面。不拿手机的钟和核心服务的比 */
    val behind: Instant? = null,
)

/** 段的分隔线不是一条消息：它的序号是这一段从哪条开始，那一条可能还没有 */
private val ThreadItem.divides get() = this is ThreadItem.Note && divider

/** 手上最后一条消息的序号 */
fun List<ThreadItem>.lastSeq() = lastOrNull { !it.divides }?.seq ?: 0

/** 历史里的哪一条是刚发出的哪一句：消息 id → 那一句的 key。先认序号，核心服务还没回话时认内容 */
fun matchOutgoing(items: List<ThreadItem>, outgoing: List<Outgoing>): Map<String, String> {
    val found = LinkedHashMap<String, String>()
    for (sent in outgoing) {
        val item = items.firstOrNull { it is ThreadItem.Person && it.mine && it.id !in found && it.isSame(sent) }
        if (item != null) found[item.id] = sent.key
    }
    return found
}

private fun ThreadItem.Person.isSame(sent: Outgoing) =
    if (sent.seq != null) seq == sent.seq else seq > sent.after && text == sent.text && images.size == sent.images.size

/** 这一条算不算未读：Telegram 里数别人说的，网页会话里数她说的 */
fun countsUnread(item: ThreadItem, kind: Kind) = when (item) {
    is ThreadItem.Person -> kind != Kind.WEB && !item.mine
    is ThreadItem.Her -> kind == Kind.WEB
    is ThreadItem.Note -> false
}

fun chatRows(
    kind: Kind,
    items: List<ThreadItem>,
    live: LiveReply?,
    outgoing: List<Outgoing>,
    /** 「以下是新消息」画在序号大于它的第一条未读前面；不画时为空 */
    readSeq: Int?,
    now: Instant,
    zone: ZoneId,
): List<ChatRow> {
    val sent = matchOutgoing(items, outgoing)
    val flying = outgoing.associateBy { it.key }
    // 收下了、历史里却没有的：历史还没到它那里才是正在发；历史已经过了它（换成了更新的一批），就不再画。
    val latest = items.lastSeq()
    val pending = outgoing.filter { it.key !in sent.values && (it.seq == null || it.seq > latest) }
    val reply = live?.takeIf { shows(it, items) }
    val rows = ArrayList<ChatRow>()
    var before: Instant? = null
    var cut = readSeq == null
    var speaker: String? = null // 上一条是谁说的：别人是名字，自己是 MINE
    var liveShown = reply == null

    fun day(at: Instant, key: String) {
        val last = before
        if (last == null || !sameDay(last, at, zone)) {
            rows += ChatRow.Day("day:$key", dayLabel(at, now, zone))
            speaker = null
        }
        before = at
    }

    fun showLive() {
        if (reply == null || liveShown) return
        liveShown = true
        day(reply.startedAt, "live")
        rows += ChatRow.Hers(
            key = replyKey(reply.replyId), seq = null, at = null, steps = reply.steps, text = reply.text, images = emptyList(), sent = emptyList(),
            ending = if (reply.phase == Phase.FAILED) Ending.FAILED else Ending.DONE,
            live = reply.takeIf { it.phase != Phase.FAILED }, error = reply.error, canRetry = kind == Kind.WEB && reply.phase == Phase.FAILED,
        )
        speaker = null
    }

    // 她开始回复以后才来的，都排在进行中的回复后面：核心在开始时就给回复留好了序号，写进历史以后也是这个次序。
    val running = live?.takeIf { it.phase != Phase.FAILED }

    fun joins(who: String): Boolean = (speaker == who).also { speaker = who }

    for ((i, item) in items.withIndex()) {
        if (live != null && item.at > live.startedAt) showLive()
        day(item.at, item.id)
        if (!cut && readSeq != null && item.seq > readSeq && countsUnread(item, kind)) {
            cut = true
            rows += ChatRow.Cut(readSeq)
            speaker = null
        }
        when (item) {
            is ThreadItem.Note -> {
                rows += ChatRow.Note(item.id, item.seq.takeIf { !item.divider }, item.text)
                speaker = null
            }
            is ThreadItem.Her -> {
                val newest = i == items.lastIndex && pending.isEmpty() && (reply == null)
                rows += ChatRow.Hers(
                    key = replyKey(item.id), seq = item.seq, at = item.at, steps = item.steps, text = item.text,
                    images = item.images.map(Picture::Remote), sent = item.sent, ending = item.ending, live = null,
                    error = live?.error?.takeIf { live.phase == Phase.FAILED && live.replyId == item.id },
                    canRetry = kind == Kind.WEB && item.ending == Ending.FAILED && newest,
                )
                speaker = null
            }
            is ThreadItem.Person -> {
                val own = sent[item.id]
                rows += ChatRow.Said(
                    key = own ?: item.id, seq = item.seq, at = item.at, mine = item.mine, author = item.author,
                    avatarUrl = item.avatarUrl, text = item.text,
                    // 刚发出的图手上就有，换成地址会重新取一遍、闪一下。
                    images = flying[own]?.images?.mapIndexed { n, image -> Picture.Local(image, item.images.getOrNull(n)) } ?: item.images.map(Picture::Remote),
                    quotes = item.quotes.map { quoteLine(it, now, zone) },
                    joined = joins(if (item.mine) MINE else item.author),
                    queued = item.mine && running != null && item.at > running.startedAt, flies = own != null, sending = false,
                )
            }
        }
    }
    for (it in pending) {
        val waits = running != null && it.behind == running.startedAt
        if (waits) showLive()
        day(it.at, it.key)
        rows += ChatRow.Said(
            key = it.key, seq = null, at = it.at, mine = true, author = "", avatarUrl = null, text = it.text,
            images = it.images.map { image -> Picture.Local(image) }, quotes = emptyList(), joined = joins(MINE), queued = waits, flies = true, sending = true,
        )
    }
    showLive()
    return rows
}

private fun quoteLine(quote: Quote, now: Instant, zone: ZoneId): QuoteLine {
    val text = if (quote.forward) listOfNotNull(quote.who?.let { "转发自 $it" } ?: "转发的消息", quote.at?.let { fullTime(it, now, zone) }).joinToString(" · ")
    else listOfNotNull(listOfNotNull("回复", quote.who).joinToString(" "), quote.text).joinToString("：")
    return QuoteLine(reply = !quote.forward, text)
}

/** 进行中的回复要不要单独画一行：已经写进历史的不画，还在等着合并、什么都没有的也不画 */
private fun shows(live: LiveReply, items: List<ThreadItem>): Boolean = when {
    live.replyId != null && items.any { it.id == live.replyId } -> false
    live.phase == Phase.WAITING -> live.steps.isNotEmpty() || live.text.isNotEmpty()
    else -> true
}

/** 回复从进行中到写进历史是同一行，展开着的、滚到哪都留着 */
private fun replyKey(replyId: String?) = "reply:${replyId ?: "pending"}"

private const val MINE = "\u0000"

/** 序号在 [seq] 后面的还有几条未读 */
fun unreadAfter(rows: List<ChatRow>, kind: Kind, seq: Int) = rows.count { row ->
    when (row) {
        is ChatRow.Said -> kind != Kind.WEB && !row.mine && row.seq != null && row.seq > seq
        is ChatRow.Hers -> kind == Kind.WEB && row.seq != null && row.seq > seq
        else -> false
    }
}

/** 一行离上一行多远（dp）。同一个人接着说的贴近，她的话前后留得多 */
fun gapBefore(row: ChatRow, prev: ChatRow?, group: Boolean): Int = when (row) {
    is ChatRow.Said -> when {
        row.joined -> 3
        row.mine -> if (prev is ChatRow.Said && !prev.mine) 18 else 20
        else -> 14
    }
    is ChatRow.Hers -> if (group) 18 else 20
    is ChatRow.Day, is ChatRow.Note, is ChatRow.Cut -> 20
}
