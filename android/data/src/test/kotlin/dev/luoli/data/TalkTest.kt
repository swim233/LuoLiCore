package dev.luoli.data

import kotlin.time.Duration.Companion.seconds
import kotlin.time.Instant
import kotlinx.serialization.json.JsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** 逐字的段怎么拼成一次回复 */
class TalkTest {
    private val start = Instant.parse("2026-01-01T08:00:00Z")
    private var clock = 0

    private fun event(type: String, vararg fields: Pair<String, Any?>): LiveEventDto {
        val base = mapOf("type" to type, "conversationId" to "c", "replyId" to "r1", "at" to (start + (clock++).seconds).toString())
        return obj(*(base + fields).toList().toTypedArray()).read<LiveEventDto>()!!
    }

    private fun Talk.then(type: String, vararg fields: Pair<String, Any?>) = on(event(type, *fields)) { "https://core.test$it" }
    private val begun get() = Talk().then("start", "state" to "thinking", "again" to false)

    @Test
    fun `思考、工具、文字依次拼起来，状态和耗时照事件`() {
        var talk = begun
        assertEquals(LiveReply("r1", Phase.THINKING, null, start, emptyList(), "", false, null), talk.show())

        talk = talk.then("reasoning-start", "part" to 0, "step" to 1, "state" to "thinking")
            .then("reasoning-delta", "part" to 0, "text" to "先查", "state" to "thinking")
            .then("reasoning-delta", "part" to 0, "text" to "天气", "state" to "thinking")
        assertEquals(listOf(Step.Thinking("先查天气", null)), talk.show()!!.steps)

        talk = talk.then("reasoning-end", "part" to 0, "startedAt" to (start + 1.seconds).toString(), "state" to "thinking")
            .then("text-delta", "part" to 1, "step" to 1, "text" to "我看看", "state" to "replying")
            .then(
                "tool-start", "part" to 2, "step" to 1, "callId" to "t1", "name" to "web_search", "title" to "在线搜索",
                "input" to """{"query":"海边 天气","count":3}""", "state" to "tool", "toolName" to "web_search", "toolTitle" to "在线搜索",
            )
        val searching = talk.show()!!
        val params = listOf(Param("query", "海边 天气"), Param("count", "3"))
        assertEquals(Phase.TOOL, searching.phase)
        assertEquals("在线搜索", searching.toolTitle)
        assertEquals(
            listOf(Step.Thinking("先查天气", 3.seconds), Step.Tool("在线搜索", "海边 天气 count=3", null, null, null, "t1", ToolDetail(params))),
            searching.steps,
        )

        talk = talk.then(
            "tool-end", "part" to 2, "callId" to "t1", "startedAt" to (start + 6.seconds).toString(), "ok" to false,
            "error" to "超时", "summary" to "海边 天气", "state" to "thinking",
        ).then("text-delta", "part" to 3, "step" to 2, "text" to "没查到", "state" to "replying")
        val done = talk.show()!!
        assertEquals(Step.Tool("在线搜索", "海边 天气", 1.seconds, false, "超时", "t1", ToolDetail(params, reason = "超时")), done.steps[1])
        assertEquals(Phase.REPLYING, done.phase)
        assertNull(done.toolTitle)
        assertEquals("我看看\n\n没查到", done.text)
    }

    @Test
    fun `途中出错重来：作废的段去掉，后面接着放在原来的位置`() {
        val talk = begun.then("text-delta", "part" to 0, "text" to "第一步", "state" to "replying")
            .then("text-delta", "part" to 1, "text" to "写坏了", "state" to "replying")
            .then("retry", "retry" to obj("phase" to "stream", "attempt" to 1, "maxRetries" to 2), "state" to "retry")
        assertEquals(Phase.RETRY, talk.show()!!.phase)
        val again = talk.then("reset", "step" to 2, "keep" to 1, "state" to "thinking")
        assertEquals(Phase.THINKING, again.show()!!.phase)
        assertEquals("第一步", again.show()!!.text)
        assertEquals("第一步\n\n重写", again.then("text-delta", "part" to 1, "text" to "重写", "state" to "replying").show()!!.text)
    }

    @Test
    fun `等待、排队、取消`() {
        val waiting = Talk().then("wait", "replyId" to null, "state" to "waiting")
        assertEquals(Phase.WAITING, waiting.show()!!.phase)
        assertNull(waiting.then("cancel").show())
        val queued = begun.then("again", "queuedFrom" to 5, "state" to "thinking")
        assertEquals(true, queued.show()!!.queued)
        assertEquals(false, queued.then("dequeue", "state" to "thinking").show()!!.queued)
        // 上一次刚结束又被触发：现场里新建一条等待中的
        assertEquals(Phase.WAITING, Talk().then("again", "replyId" to null, "state" to "waiting").show()!!.phase)
    }

    @Test
    fun `结束以后消息没到就接着画，到了才去掉，两个先后都行`() {
        val said = begun.then("text-delta", "part" to 0, "text" to "好", "state" to "replying")
        val ended = said.then("end", "outcome" to "completed", "startedAt" to start.toString())
        assertEquals("好", ended.show()!!.text)
        assertNull(ended.land("r1").show())
        val landed = said.land("r1")
        assertNull(landed.show())
        assertNull(landed.then("end", "outcome" to "completed", "startedAt" to start.toString()).show())
        // 下一次已经开始了，上一次的消息还没到：先画完上一次的
        val next = ended.then("start", "replyId" to "r2", "state" to "thinking")
        assertEquals("r1" to true, next.show()!!.let { it.replyId to it.queued })
        assertEquals("r2", next.land("r1").show()!!.replyId)
    }

    @Test
    fun `不会写进历史、认不出是哪条消息的，结束就去掉`() {
        val said = begun.then("text-delta", "part" to 0, "text" to "<标记>", "state" to "replying")
        assertNull(said.then("end", "outcome" to "completed", "discarded" to true).show())
        val thought = begun.then("reasoning-start", "part" to 0, "state" to "thinking")
        assertNull(thought.then("end", "outcome" to "aborted").show())
        // 没有 id 的等不到它的消息
        val nameless = Talk().then("start", "replyId" to null, "state" to "thinking")
            .then("text-delta", "replyId" to null, "part" to 0, "text" to "字", "state" to "replying")
        assertNull(nameless.then("end", "replyId" to null, "outcome" to "aborted").show())
    }

    @Test
    fun `还排着一次时，两次之间算在等，不闪`() {
        val ended = begun.then("text-delta", "part" to 0, "text" to "好", "state" to "replying")
            .then("again", "state" to "replying").land("r1")
        assertEquals(Phase.WAITING, ended.show()!!.phase)
        val between = ended.then("end", "outcome" to "completed")
        assertEquals(Phase.WAITING, between.show()!!.phase)
        assertNull(between.giveUpGuess().show())
        val next = between.then("start", "replyId" to "r2", "state" to "thinking", "again" to false)
        assertEquals("r2" to false, next.show()!!.let { it.replyId to it.queued })
        assertEquals(next, next.giveUpGuess())
    }

    @Test
    fun `出错的一句话留到下一次开始，写进历史的内容不再画`() {
        val said = begun.then("text-delta", "part" to 0, "text" to "说到一半", "state" to "replying")
        val failed = said.then("end", "outcome" to "failed", "error" to "请求失败（429）")
        assertEquals(LiveReply("r1", Phase.FAILED, null, start, emptyList(), "说到一半", false, "请求失败（429）"), failed.show())
        for (landed in listOf(failed.land("r1"), said.land("r1").then("end", "outcome" to "failed", "error" to "请求失败（429）"))) {
            assertEquals("" to "请求失败（429）", landed.show()!!.let { it.text to it.error })
        }
        assertNull(failed.then("start", "replyId" to "r2", "state" to "thinking").show()!!.error)
    }

    @Test
    fun `现场里不认识的段占着位置，后面的下标才对得上`() {
        val scene = obj(
            "conversationId" to "c", "replyId" to "r1", "state" to "retry", "startedAt" to start.toString(), "again" to false,
            "parts" to listOf(
                obj("type" to "hologram", "text" to 3), obj("type" to "text", "step" to 1, "text" to "前半"),
            ),
        ).read<LiveReplyDto>()
        val talk = Talk.rebuild(null, scene, start, keep = false, { "https://core.test$it" }) { false }
        assertEquals(Phase.RETRY, talk.show()!!.phase)
        assertEquals("前半句", talk.then("text-delta", "part" to 1, "text" to "句", "state" to "replying").show()!!.text)
    }

    @Test
    fun `没有执行的工具不算出错，也不写耗时`() {
        val talk = begun.then("tool-start", "part" to 0, "name" to "fetch", "input" to "", "state" to "tool", "toolName" to "fetch")
        assertEquals("fetch", talk.show()!!.toolTitle)
        val skipped = talk.then(
            "tool-end", "part" to 0, "ok" to true, "startedAt" to start.toString(), "summary" to "example.com",
            "skipped" to obj("limit" to 3), "state" to "thinking",
        )
        assertEquals(Step.Tool("fetch", "example.com · 未执行（超出 3 次上限）", null, true, null), skipped.show()!!.steps.single())
    }

    @Test
    fun `缺字段、不认识的事件不影响已有的`() {
        val talk = begun.then("text-delta", "part" to 0, "text" to "好", "state" to "replying")
        assertEquals(talk, talk.then("sparkle", "state" to "replying"))
        assertEquals(talk.show()!!.text, talk.then("reasoning-delta", "part" to 9, "text" to "?", "state" to "replying").show()!!.text)
        assertEquals(talk.show()!!.text, talk.then("tool-end", "state" to "replying").show()!!.text)
        assertEquals(Phase.THINKING, talk.then("retry", "state" to "daydreaming").show()!!.phase)
        assertNull(JsonObject(emptyMap()).read<LiveEventDto>())
    }
}
