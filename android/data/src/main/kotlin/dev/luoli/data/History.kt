package dev.luoli.data

import kotlin.time.Instant

/**
 * 一个会话手上的消息，按序号排，中间没有缺口。序号本身会跳（空着的不补），所以缺没缺只能看新取的一批和手上的
 * 接没接上，见 [merge]。只有纯函数，何时取见 HttpLuoliRepository
 */
internal data class History(
    val messages: List<Message> = emptyList(),
    val segments: List<SegmentDto> = emptyList(),
    /** 更早的还有没取的 */
    val hasMore: Boolean = false,
    /** 取到过第一批 */
    val loaded: Boolean = false,
    /** 断过，或者还没取过：手上的和最新的之间可能缺了一截，新来的先不接上去 */
    val behind: Boolean = true,
    /** 正在取最新的一批，这是期间来的；没在取时为 null */
    val arrived: List<Message>? = null,
    val loadingOlder: Boolean = false,
    /** 往前取没取到的原因 */
    val error: String? = null,
    /** 最新的一批没取到的原因。再试的时候留着，取到了、人点了再取才清掉 */
    val missed: String? = null,
) {
    val lastSeq get() = messages.lastOrNull()?.seq ?: 0
    fun has(id: String) = messages.any { it.id == id }

    /** 重新连上了：断开期间的都没收到 */
    fun reconnected() = copy(behind = true, arrived = null)

    fun fetching() = copy(arrived = arrived ?: emptyList(), error = null)

    /** 不取了（没取到、不看了） */
    fun stopped(missed: String? = null) = copy(arrived = null, missed = missed)

    /** 来了一条新的，或者有一条被编辑了 */
    fun receive(message: Message): History {
        val held = if (arrived == null) this else copy(arrived = arrived + message)
        return if (behind) held else held.copy(messages = held.messages.with(message, hasMore))
    }

    /**
     * 取到了最新的一批 [page]。和手上的接得上就按 id 合并；接不上（断开期间来的超过一批）时手上的全部不要，
     * 更早的往前翻再取
     */
    fun merge(page: List<Message>, pageHasMore: Boolean, segments: List<SegmentDto>?): History {
        val first = page.firstOrNull()?.seq
        val connected = loaded && first != null && pageHasMore && lastSeq >= first
        val older = if (connected) messages.takeWhile { it.seq < first } else emptyList()
        val more = if (older.isEmpty()) pageHasMore else hasMore
        return copy(
            messages = arrived.orEmpty().fold(older + page) { all, message -> all.with(message, more) },
            segments = segments ?: this.segments,
            hasMore = more, loaded = true, behind = false, arrived = null, error = null, missed = null,
        )
    }

    /** 往前翻的一批，是照 [before] 之前取的；期间手上的整个换过就不要了 */
    fun prepend(page: List<Message>, pageHasMore: Boolean, before: Int): History {
        if (messages.firstOrNull()?.seq != before) return this
        return copy(messages = page.filter { it.seq < before } + messages, hasMore = pageHasMore)
    }

    fun show(kind: Kind, avatar: (String) -> String?): Thread {
        val mine = kind == Kind.WEB || kind == Kind.CLI
        val from = if (hasMore) messages.firstOrNull()?.seq ?: Int.MAX_VALUE else 0
        val lines = segments.filter { it.startSeq >= from }.sortedBy { it.startSeq }.mapNotNull { segment ->
            segmentLine(segment)?.let { text ->
                val at = time(segment.createdAt) ?: Instant.DISTANT_PAST
                ThreadItem.Note("segment:${segment.startSeq}", segment.startSeq, at, text, divider = true)
            }
        }
        val items = messages.map { it.show(mine, avatar) }
        return Thread(
            // 分隔线画在同一个序号的消息前面：排序是稳定的，它先放
            messages = if (lines.isEmpty()) items else (lines + items).sortedBy { it.seq },
            hasMore = hasMore,
            loading = !loaded && missed == null || loadingOlder,
            error = if (loaded) error else missed,
            latest = if (!behind) Latest.Ready else if (missed != null) Latest.Failed(missed) else Latest.Loading,
        )
    }
}

/** 同一条换掉，新的照序号插进去。比手上最早的还早、中间又有没取的，不放：放进去就有缺口 */
private fun List<Message>.with(message: Message, hasMore: Boolean): List<Message> {
    val same = indexOfLast { it.id == message.id }
    if (same >= 0) return toMutableList().also { it[same] = message }
    if (hasMore && message.seq < (firstOrNull()?.seq ?: 0)) return this
    val after = indexOfLast { it.seq < message.seq } + 1
    return toMutableList().also { it.add(after, message) }
}
