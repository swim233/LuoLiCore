package dev.luoli.data

import kotlin.time.Instant
import kotlinx.serialization.json.JsonPrimitive

// 一个会话此刻的回复：由 hello 里的现场和之后的 live 事件拼出来。只有纯函数，何时调用见 HttpLuoliRepository

/** 逐字拼着的一次回复 */
internal data class Reply(
    val id: String?,
    val state: String,
    val tool: String?,
    val startedAt: Instant,
    /** 这次之后还排着一次 */
    val again: Boolean,
    val parts: List<Part> = emptyList(),
) {
    /** 说过话、调过工具的，结束时会写进历史；只想过的不写 */
    val leavesMessage get() = parts.any { it is Part.Words && it.text.isNotBlank() || it is Part.Call }

    fun show(phase: Phase = phaseOf(state), queued: Boolean = again, error: String? = null) = LiveReply(
        replyId = id, phase = phase, toolTitle = tool.takeIf { phase == Phase.TOOL }, startedAt = startedAt,
        steps = parts.mapNotNull { it.step() },
        text = joinTexts(parts.mapNotNull { (it as? Part.Words)?.text }),
        queued = queued, error = error,
    )
}

/** 事件里的 part 是它在 parts 里的下标 */
internal sealed interface Part {
    data class Thought(val text: String, val startedAt: Instant?, val endedAt: Instant?) : Part
    data class Words(val text: String) : Part
    data class Call(
        val id: String, val name: String, val title: String?, val summary: String?, val input: String,
        val startedAt: Instant?, val endedAt: Instant?, val ok: Boolean?, val error: String?, val skipped: SkippedDto?,
        val output: OutputDto?, val images: List<RemoteImage>,
    ) : Part {
        /** 来一点字就要整个画一遍，参数、结果只在这一段变了时排一次 */
        val step by lazy {
            toolStep(
                id, name, title, summary, parse(input) ?: JsonPrimitive(input), between(startedAt, endedAt), ok, error, skipped, output, images,
            )
        }
    }
    /** 不认识的一段：不画，占着下标 */
    data object Unknown : Part

    fun step(): Step? = when (this) {
        is Thought -> Step.Thinking(text, between(startedAt, endedAt))
        is Call -> step
        is Words, Unknown -> null
    }
}

private fun between(start: Instant?, end: Instant?) = if (start == null || end == null) null else end - start

private fun phaseOf(state: String) = when (state) {
    "waiting" -> Phase.WAITING
    "replying" -> Phase.REPLYING
    "tool" -> Phase.TOOL
    "retry" -> Phase.RETRY
    // thinking；以后新加的也当在想
    else -> Phase.THINKING
}

/**
 * - [current]：进行中的。[landed] 是它的消息已经在历史里、end 还没到；[guessed] 是上一次结束时还排着一次、
 *   下一次的 start 还没到，先当它在等，免得「回复中」闪一下没了又来。
 * - [endings]：已经结束、消息还没进历史的，照先后。消息和 end 哪个先到不一定，所以留着画到消息来为止。一次只画得下
 *   一个，先画最早的。
 * - [failed]：出错的，留到下一次回复开始。
 */
internal data class Talk(
    val current: Reply? = null,
    val landed: Boolean = false,
    val guessed: Boolean = false,
    val endings: List<Reply> = emptyList(),
    val failed: Failed? = null,
) {
    data class Failed(val reply: Reply, val error: String)

    val idle get() = current == null && endings.isEmpty() && failed == null

    fun show(): LiveReply? {
        endings.firstOrNull()?.let { return it.show(queued = it.again || current != null) }
        if (current != null) {
            if (!landed) return current.show()
            return if (current.again) current.copy(id = null, parts = emptyList()).show(Phase.WAITING) else null
        }
        return failed?.let { it.reply.show(Phase.FAILED, queued = false, error = it.error) }
    }

    /** 回复 [id] 的消息已经在历史里了：历史那一份接着画，这边的内容去掉 */
    fun land(id: String): Talk = copy(
        landed = landed || current != null && current.id == id,
        endings = endings.filter { it.id != id },
        failed = failed?.let { if (it.reply.id == id) it.copy(reply = it.reply.copy(parts = emptyList())) else it },
    )

    /** 等不到这几个回复的消息了（没有写进历史） */
    fun giveUp(ids: Collection<String?>): Talk = copy(endings = endings.filter { it.id !in ids })

    fun giveUpGuess(): Talk = if (guessed) copy(current = null, guessed = false) else this

    /** [absolute] 把图片的地址补全 */
    fun on(event: LiveEventDto, absolute: (String) -> String): Talk {
        val at = time(event.at) ?: Instant.DISTANT_PAST
        return when (event.type) {
            "wait" -> begin(Reply(null, "waiting", null, at, again = false))
            "again" ->
                if (current == null || guessed) begin(Reply(null, event.state ?: "waiting", null, at, again = true))
                else progress(event) { copy(again = true) }
            "dequeue" -> progress(event) { copy(again = false) }
            "cancel" -> copy(current = null, landed = false, guessed = false)
            "start" -> begin(Reply(event.replyId, "thinking", null, at, event.again)).progress(event) { this }
            "end" -> end(event)
            "retry" -> progress(event) { this }
            "reset" -> progress(event) { copy(parts = parts.take(event.keep)) }
            "reasoning-start" -> progress(event) { put(event.part, Part.Thought("", at, null)) }
            "reasoning-delta" -> progress(event) {
                change<Part.Thought>(event.part) { it.copy(text = it.text + event.text) }
            }
            "reasoning-end" -> progress(event) {
                change<Part.Thought>(event.part) { it.copy(startedAt = time(event.startedAt) ?: it.startedAt, endedAt = at) }
            }
            "text-delta" -> progress(event) {
                if (event.part >= parts.size) put(event.part, Part.Words(event.text))
                else change<Part.Words>(event.part) { it.copy(text = it.text + event.text) }
            }
            "tool-start" -> progress(event) {
                put(
                    event.part,
                    Part.Call(
                        event.callId, event.name, event.title, event.summary, event.input,
                        startedAt = at, endedAt = null, ok = null, error = null, skipped = null, output = null, images = emptyList(),
                    ),
                )
            }
            "tool-end" -> progress(event) {
                change<Part.Call>(event.part) {
                    it.copy(
                        title = event.title ?: it.title, summary = event.summary ?: it.summary,
                        startedAt = time(event.startedAt) ?: it.startedAt, endedAt = at,
                        ok = event.ok, error = event.error, skipped = event.skipped,
                        output = event.output, images = event.images.map { image -> imageOf(image, absolute) },
                    )
                }
            }
            // 以后新加的
            else -> this
        }
    }

    private fun begin(reply: Reply) =
        copy(current = reply, landed = false, guessed = false, failed = if (reply.state == "waiting") failed else null)

    /** 回复还在进行的事件都带着这一刻的状态 */
    private fun progress(event: LiveEventDto, change: Reply.() -> Reply): Talk {
        val now = current ?: return this
        val state = event.state ?: now.state
        return copy(
            current = now.change().copy(
                id = event.replyId ?: now.id, state = state, tool = event.toolTitle ?: event.toolName,
            ),
            guessed = false,
        )
    }

    private fun end(event: LiveEventDto): Talk {
        val done = current ?: return this
        val next = Reply(null, "waiting", null, time(event.at) ?: done.startedAt, again = true)
        val again = done.again && event.outcome != "failed"
        // 没有 id 的认不出是哪条消息，不等
        val waits = done.id != null && !landed && !event.discarded && event.outcome != "failed" && done.leavesMessage
        return copy(
            current = next.takeIf { again }, landed = false, guessed = again,
            endings = if (waits) endings + done else endings,
            failed =
                if (event.outcome != "failed") null
                else Failed(if (landed) done.copy(parts = emptyList()) else done, event.error ?: "请求失败"),
        )
    }

    companion object {
        /**
         * 重新连上：照现场重建。[live] 是现场里这个会话的那一条，没有就是没在回复。断开前画着、现场里已经没有的，
         * 多半是断开期间说完了：[keep]（这个会话正开着、马上会取历史）时接着画到历史来为止，不会先消失再出现
         */
        fun rebuild(before: Talk?, live: LiveReplyDto?, now: Instant, keep: Boolean, absolute: (String) -> String, has: (String) -> Boolean): Talk {
            val current = live?.let { replyOf(it, now, absolute) }
            val shown = before?.endings.orEmpty() + listOfNotNull(before?.current?.takeIf { !before.landed && !before.guessed })
            return Talk(
                current = current,
                landed = current?.id?.let(has) == true,
                endings = shown.filter {
                    keep && it.id != null && it.id != current?.id && it.leavesMessage && !has(it.id)
                },
                failed = before?.failed.takeIf { current == null },
            )
        }

        private fun replyOf(dto: LiveReplyDto, now: Instant, absolute: (String) -> String) = Reply(
            id = dto.replyId, state = dto.state, tool = dto.toolTitle ?: dto.toolName,
            startedAt = time(dto.startedAt) ?: time(dto.waitingSince) ?: now,
            again = dto.again, parts = dto.parts.map { partOf(it.read<LivePartDto>(), absolute) },
        )

        private fun partOf(dto: LivePartDto?, absolute: (String) -> String): Part = when (dto?.type) {
            "reasoning" -> Part.Thought(dto.text, time(dto.startedAt), time(dto.endedAt))
            "text" -> Part.Words(dto.text)
            "tool" -> Part.Call(
                dto.callId, dto.name, dto.title, dto.summary, dto.input,
                time(dto.startedAt), time(dto.endedAt), dto.ok, dto.error, dto.skipped, dto.output, dto.images.map { imageOf(it, absolute) },
            )
            else -> Part.Unknown
        }
    }
}

/** 放在第 [index] 段：平常就是末尾。对不上时补空位，不让一处错带歪后面的 */
private fun Reply.put(index: Int, part: Part): Reply {
    if (index < 0) return this
    val filled = parts + List((index - parts.size).coerceIn(0, 100)) { Part.Unknown }
    return copy(parts = if (index < filled.size) filled.toMutableList().also { it[index] = part } else filled + part)
}

private inline fun <reified T : Part> Reply.change(index: Int, change: (T) -> T): Reply {
    val part = parts.getOrNull(index) as? T ?: return this
    return copy(parts = parts.toMutableList().also { it[index] = change(part) })
}
