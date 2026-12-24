package dev.luoli.data

import dev.luoli.data.LuoliException.Reason
import java.util.concurrent.ConcurrentHashMap
import kotlin.time.Duration
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.selects.select
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * 发消息。接口不去重，而 202 可能丢在路上，所以没收到时先查历史再定发没发成：说错了，人会重发出两条。
 */
internal class Outbox(
    private val server: Server,
    private val timing: Timing,
    private val link: StateFlow<Link>,
    private val desk: Desk,
) {
    /** 要看、要改的手上的数据 */
    interface Desk {
        /** 手上的说不准（没连着、没见过这个会话）时为 null */
        fun mark(conversationId: String?): Mark?

        /** 刚建的会话先占一行，完整的那一行随后推来 */
        fun place(id: String, title: String?, text: String)
    }

    /** 发之前历史到哪里、有哪些会话：之后多出来的才可能是这一条 */
    class Mark(val seq: Int, val known: Set<String>)

    private class Draft(val conversationId: String?, val text: String, val files: List<String>) {
        fun body() = JsonObject(
            buildMap {
                conversationId?.let { put("conversationId", JsonPrimitive(it)) }
                if (text.isNotBlank()) put("text", JsonPrimitive(text))
                if (files.isNotEmpty()) put("files", JsonArray(files.map(::JsonPrimitive)))
                put("detached", JsonPrimitive(true))
            },
        )

        fun isIt(message: MessageDto) = message.role == "user" && message.eventType() == null &&
            message.plainText().trim() == text.trim() && message.fileRefs() == files
    }

    /** 同一个会话的几句依次发：次序不乱，也不会把后一句认成没收到 202 的前一句 */
    private val lines = ConcurrentHashMap<String, Mutex>()

    /**
     * 会话 → 已经认下的最后一条。刚发成的那条可能还没推到，[Mark] 里看不出来；没有它，紧接着发一句一样的、
     * 又丢了，会把前一句认成这一句
     */
    private val taken = ConcurrentHashMap<String, Int>()

    suspend fun send(conversationId: String?, text: String, images: List<LocalImage>): Sent =
        lines.computeIfAbsent(conversationId.orEmpty()) { Mutex() }.withLock {
            // 先传图片：有一张没传上去就都不发
            val files = coroutineScope { images.map { async { server.upload(it) } }.awaitAll() }
            val draft = Draft(conversationId, text, files)
            val mark = desk.mark(conversationId) ?: askMark(conversationId)
            val sent = try {
                val accepted = server.chat(draft.body())
                val id = accepted.text("conversationId") ?: conversationId ?: throw LuoliException(Reason.FAILED, badReply)
                if (conversationId == null) desk.place(id, accepted.text("title"), text)
                Sent(id, accepted.number("seq")?.toInt())
            } catch (e: LuoliException) {
                // 被明确拒绝的一定没进历史；别的都说不准
                if (e.reason == Reason.REFUSED || e.reason == Reason.SIGNED_OUT) throw e
                find(draft, mark) ?: throw e
            }
            taken.merge(sent.conversationId, sent.seq ?: 0, ::maxOf)
            sent
        }

    /** 没收到回应时不用查：真的开始了的话，再点一次只会被拒绝，不会回两次 */
    suspend fun retry(conversationId: String) {
        val yes = JsonPrimitive(true)
        val body = JsonObject(mapOf("conversationId" to JsonPrimitive(conversationId), "retry" to yes, "detached" to yes))
        server.chat(body)
    }

    private suspend fun askMark(id: String?): Mark {
        if (id == null) return Mark(0, server.conversations().mapTo(mutableSetOf()) { it.id })
        return Mark(server.messages(id, 1).messages.lastOrNull()?.seq ?: 0, emptySet())
    }

    /** 查历史里有没有；查不了就一直等到能查。返回 null 是确实没有 */
    private suspend fun find(draft: Draft, mark: Mark): Sent? {
        var failures = 0
        var missed = false
        while (true) {
            val found = try {
                look(draft, mark)
            } catch (e: LuoliException) {
                if (e.reason == Reason.SIGNED_OUT || e.reason == Reason.REFUSED) throw e
                pause(retryDelay(failures++))
                continue
            }
            if (found != null) return found
            // 请求可能还在路上（反向代理收下了、还没转到）：隔一会儿再看一次
            if (missed) return null
            missed = true
            timing.pause(timing.recheck)
        }
    }

    private suspend fun look(draft: Draft, mark: Mark): Sent? {
        if (draft.conversationId != null) {
            val after = maxOf(mark.seq, taken[draft.conversationId] ?: 0)
            return server.messages(draft.conversationId, pageSize).messages
                .firstOrNull { it.seq > after && draft.isIt(it) }
                ?.let { Sent(draft.conversationId, it.seq) }
        }
        val fresh = server.conversations().filter { it.kind == "web" && it.id !in mark.known && !taken.containsKey(it.id) }
        return fresh.firstNotNullOfOrNull { row ->
            server.messages(row.id, pageSize).messages.firstOrNull(draft::isIt)?.let { Sent(row.id, it.seq) }
        }
    }

    /** 断着时，连上了就不等了 */
    private suspend fun pause(time: Duration) = coroutineScope {
        val timer = launch { timing.pause(time) }
        if (link.value == Link.Online) return@coroutineScope
        val online = launch { link.first { it == Link.Online } }
        select {
            timer.onJoin {}
            online.onJoin {}
        }
        online.cancel()
        timer.cancel()
    }
}
