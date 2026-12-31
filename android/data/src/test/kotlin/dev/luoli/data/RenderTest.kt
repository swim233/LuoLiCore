package dev.luoli.data

import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Instant
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

/** 接口的样子换成界面的样子 */
class RenderTest {
    private val absolute = { path: String -> "https://core.test$path" }
    private val at = "2026-01-01T08:00:00Z"

    private fun show(role: String, metadata: Any?, parts: List<Any>, vararg fields: Pair<String, Any?>): ThreadItem {
        val dto = obj(
            "seq" to 3, "id" to "m3", "role" to role, "createdAt" to at,
            "message" to obj("id" to "m3", "role" to role, "metadata" to metadata, "parts" to parts), *fields,
        ).read<MessageDto>()!!
        return messageOf(dto, absolute).show(mine = true) { "face:$it" }
    }

    @Test
    fun `她的一条：过程、文字、发出的图片和文件、怎么结束的`() {
        val sent = obj(
            "type" to "luoli-content", "parts" to emptyList<Any>(),
            "ui" to obj(
                "type" to "luoli-sent-files", "caption" to " 路上拍的\n",
                "failed" to listOf(obj("url" to "https://example.com/b", "reason" to "下载失败（HTTP 404）")),
                "groups" to listOf(
                    obj(
                        "kind" to "single",
                        "files" to listOf(
                            obj("kind" to "image", "name" to "海.jpg", "file" to "luoli-file:sea.jpg", "width" to 640, "height" to 480),
                            obj("kind" to "document", "name" to "表.pdf", "size" to "220 KB", "file" to "luoli-file:a.pdf"),
                            obj("kind" to "image", "name" to "没存.jpg", "size" to "860 B"),
                        ),
                    ),
                ),
            ),
        )
        val item = show(
            "assistant", obj("createdAt" to at, "reasoningMs" to listOf(2500, null), "aborted" to true),
            listOf(
                obj("type" to "step-start"),
                obj("type" to "reasoning", "text" to "先发图"),
                words("稍等"),
                obj("type" to "tool-send_file", "toolCallId" to "t1", "state" to "output-available", "input" to obj("urls" to listOf("a")), "output" to sent),
                obj("type" to "tool-fetch", "toolCallId" to "t2", "state" to "output-error", "input" to obj("url" to "https://example.com"), "errorText" to "连不上\n第二行"),
                obj("type" to "reasoning", "text" to "再想"),
                words("发好了"),
                "不是对象",
            ),
            "tools" to obj("t1" to obj("title" to "发送文件", "summary" to "海.jpg", "durationMs" to 1200, "chars" to 1, "truncated" to false)),
        )
        assertEquals(
            ThreadItem.Her(
                "m3", 3, Instant.parse(at),
                listOf(
                    Step.Thinking("先发图", 2500.milliseconds),
                    Step.Tool("发送文件", "海.jpg", 1200.milliseconds, true, null, "t1", ToolDetail(listOf(Param("urls", """["a"]""")), result = ToolResult("", 1, false))),
                    // 收着时只露第一行，点开是完整的原因。唯一的参数摘要里已经写着了
                    Step.Tool("fetch", "https://example.com", null, false, "连不上", "t2", ToolDetail(listOf(Param("url", "https://example.com")), told = true, reason = "连不上\n第二行")),
                    Step.Thinking("再想", null),
                ),
                "稍等\n\n发好了",
                listOf(RemoteImage("https://core.test/api/files/sea.jpg", 640, 480)),
                Ending.ABORTED,
                listOf(
                    SentFiles(
                        // 没有存的图片取不到，也算文件，不会整条是空的
                        listOf(SentFile("表.pdf", "220 KB", true), SentFile("没存.jpg", "860 B", false)),
                        "路上拍的", listOf(FailedFile("https://example.com/b", "下载失败（HTTP 404）")),
                    ),
                ),
            ),
            item,
        )
        // 只有图片：有说明文字才留着这一份
        fun onlyPicture(vararg more: Pair<String, Any?>): ThreadItem.Her {
            val files = listOf(obj("kind" to "image", "name" to "海.jpg", "size" to "1 KB", "file" to "luoli-file:sea.jpg"))
            val ui = obj("type" to "luoli-sent-files", "groups" to listOf(obj("kind" to "single", "files" to files)), "failed" to emptyList<Any>(), *more)
            val part = obj("type" to "tool-send_file", "state" to "output-available", "output" to obj("type" to "luoli-content", "ui" to ui))
            return show("assistant", obj(), listOf(part)) as ThreadItem.Her
        }
        assertEquals(1 to emptyList<SentFiles>(), onlyPicture().let { it.images.size to it.sent })
        assertEquals(1 to listOf(SentFiles(emptyList(), "看海", emptyList())), onlyPicture("caption" to "看海").let { it.images.size to it.sent })
    }

    @Test
    fun `点开工具看到的，历史里、逐字的、重新连上的一样`() {
        val input = obj("query" to "海边 天气", "days" to listOf(1, 2), "near" to obj("lit" to true))
        val picture = obj("src" to "/api/files/a.jpg", "width" to 10, "height" to 20)
        fun history(output: Any?, chars: Int, truncated: Boolean) = show(
            "assistant", obj(), listOf(obj("type" to "tool-look", "toolCallId" to "t1", "state" to "output-available", "input" to input, "output" to output)),
            "tools" to obj("t1" to obj("summary" to "海边", "durationMs" to 1000, "chars" to chars, "truncated" to truncated)), "images" to obj("luoli-file:a.jpg" to picture),
        ).let { (it as ThreadItem.Her).steps.single() }

        /** [text] 是核心服务的 trimToolOutput 写好的 */
        fun check(why: String, output: Any?, text: String, shown: String, chars: Int = text.length, truncated: Boolean = false, images: List<JsonObject> = emptyList()) {
            val call = arrayOf("callId" to "t1", "name" to "look", "input" to input.toString(), "summary" to "海边")
            val end = arrayOf("ok" to true, "startedAt" to at, "output" to obj("text" to text, "chars" to chars, "truncated" to truncated), "images" to images)
            fun event(type: String, at: String, vararg fields: Pair<String, Any?>) =
                obj("type" to type, "conversationId" to "c", "replyId" to "r", "at" to at, "part" to 0, *fields).read<LiveEventDto>()!!
            val live = Talk().on(event("start", at), absolute).on(event("tool-start", at, *call), absolute).on(event("tool-end", "2026-01-01T08:00:01Z", *end), absolute)
            val scene = obj("conversationId" to "c", "replyId" to "r", "startedAt" to at, "parts" to listOf(obj("type" to "tool", "endedAt" to "2026-01-01T08:00:01Z", *call, *end)))
            val back = Talk.rebuild(null, scene.read<LiveReplyDto>(), Instant.parse(at), keep = false, absolute) { false }
            val params = listOf(Param("query", "海边 天气"), Param("days", "[1,2]"), Param("near", """{"lit":true}"""))
            val expected = ToolDetail(params, result = ToolResult(shown, chars, truncated), images = images.map { RemoteImage("https://core.test/api/files/a.jpg", 10, 20) })
            val step = history(output, chars, truncated)
            assertEquals(why, expected, (step as Step.Tool).detail)
            assertEquals("$why：逐字的", step, live.show()!!.steps.single())
            assertEquals("$why：重新连上的", step, back.show()!!.steps.single())
        }
        check("文字", "多云\n有风", "多云\n有风", "多云\n有风")
        check("对象", obj("wind" to 3.5, "tags" to listOf("凉"), "more" to obj()), """{"wind":3.5,"tags":["凉"],"more":{}}""", "{\n  \"wind\": 3.5,\n  \"tags\": [\n    \"凉\"\n  ],\n  \"more\": {}\n}")
        check("像数组、其实是一句话", "[图片无法保存：image/png]", "[图片无法保存：image/png]", "[图片无法保存：image/png]")
        check("截短了的", """{"wind":3.5,"ta""", """{"wind":3.5,"ta""", """{"wind":3.5,"ta""", chars = 5000, truncated = true)
        val kept = obj(
            "type" to "luoli-content", "parts" to listOf(words("在海边"), obj("type" to "image", "url" to "luoli-file:a.jpg"), words("有风")),
            "transient" to listOf(words("只给模型看的")), "ui" to obj("secret" to "画别的用的"),
        )
        check("只有存下来的文字和图片", kept, "在海边\n有风", "在海边\n有风", images = listOf(picture))
        val lost = history(obj("type" to "luoli-content", "parts" to listOf(obj("type" to "image", "url" to "luoli-file:gone.jpg"))), 0, false) as Step.Tool
        assertEquals("图片不在了", listOf(RemoteImage("", null, null)), lost.detail.images)
    }

    @Test
    fun `参数怎么写`() {
        fun detail(input: JsonElement?, summary: String? = null, reason: String? = null) = toolStep("t", "look", summary = summary, title = null, input = input, took = null, ok = null, reason = reason, skipped = null, output = null, images = emptyList()).detail
        for (none in listOf(null, obj(), JsonPrimitive(""))) assertEquals(emptyList<Param>(), detail(none).params)
        val long = detail(obj("text" to "字".repeat(3000))).params.single().value
        assertEquals(2000 to '…', long.length to long.last())
        assertEquals("截断了、读不出来的照原文", listOf(Param(null, """{"text":"字…""")), detail(JsonPrimitive("""{"text":"字…""")).params)
        assertEquals(true, detail(obj("url" to "https://example.com/a"), "https://example.com/a · 首页").told)
        assertFalse("摘要里只有一截", detail(obj("url" to "https://example.com/a?b=1"), "https://example.com/a").told)
        assertFalse("还有别的参数", detail(obj("url" to "a", "page" to 2), "a").told)
        assertEquals("没有说明的", null, detail(null, reason = " \n").reason)
    }

    @Test
    fun `人的一条：图片、丢了的图片、头像、引用`() {
        val item = show(
            "user", obj("author" to obj("name" to "阿柠", "id" to "7"), "createdAt" to at),
            listOf(words("看"), obj("type" to "file", "url" to "luoli-file:a.jpg"), obj("type" to "file", "url" to "luoli-file:b.jpg")),
            "images" to obj("luoli-file:a.jpg" to obj("src" to "/api/files/a.jpg", "width" to 10, "height" to 20), "luoli-file:b.jpg" to null),
        )
        val images = listOf(RemoteImage("https://core.test/api/files/a.jpg", 10, 20), RemoteImage("", null, null))
        assertEquals(ThreadItem.Person("m3", 3, Instant.parse(at), true, "阿柠", "face:7", "看", images), item)

        fun quotes(vararg metadata: Pair<String, Any?>) = (show("user", obj(*metadata), listOf(words("看"))) as ThreadItem.Person).quotes
        val forward = "forward" to obj("name" to "观鸟频道", "type" to "channel", "createdAt" to at)
        assertEquals(
            "转发在上、回复在下",
            listOf(Quote(true, "观鸟频道", null, Instant.parse(at)), Quote(false, "小满", "几点出发？")),
            quotes("replyTo" to obj("name" to "小满", "uid" to "9", "text" to "几点出发？"), forward),
        )
        assertEquals(listOf(Quote(false, "洛璃", null)), quotes("replyTo" to obj("name" to "bot", "assistant" to true)))
        assertEquals(
            listOf(Quote(false, "小满（其他聊天）", "在")),
            quotes("replyTo" to obj("name" to "小满", "external" to true, "text" to "在")),
        )
    }

    @Test
    fun `事件写成一行，说法和面板相同`() {
        fun line(event: String, body: String, task: Any? = null, workerTitle: String? = null) = (
            show(
                "user", obj("event" to obj("type" to event), "createdAt" to at), listOf(words(body)),
                "task" to task, "workerTitle" to workerTitle,
            ) as ThreadItem.Note
            ).text
        val task = obj("id" to 1, "ref" to "#a3f9c2", "action" to "提醒买船票", "scheduleText" to "每天 08:00")
        assertEquals("任务触发 · 提醒买船票", line("task", "任务触发：提醒买船票", task))
        assertEquals("任务超时 · 每天 08:00 提醒买船票", line("task-missed", "…", task))
        assertEquals("任务触发 · 提醒买船票", line("task", "任务到点：提醒买船票。别忘了"))
        assertEquals("任务超时 · 提醒买船票", line("task-missed", "任务超时：提醒买船票（原定 11-15 09:00 触发"))
        assertEquals("插件 qa9 · 请喝水", line("plugin", "来自插件 qa9：请喝水。\n第二行"))
        assertEquals("worker 已结束 · 整理照片", line("worker", "worker 已结束\n工作说明：整理照片。按日期\n结论：…"))
        // 有标题的写标题
        val titled = obj("action" to "提醒买船票，带上证件", "scheduleText" to "每天 08:00", "title" to "买船票")
        assertEquals("任务超时 · 每天 08:00 买船票", line("task-missed", "…", titled))
        assertEquals("worker 已结束 · 照片归档", line("worker", "worker 已结束\n工作说明：整理照片", workerTitle = "照片归档"))
        assertEquals("事件 · 以后新加的", line("comet", "以后新加的"))
    }

    @Test
    fun `会话的名字和预览`() {
        fun row(kind: String, last: Any?, title: String? = "望潮镇") = conversationOf(
            obj("id" to "c", "kind" to kind, "title" to title, "lastAt" to at, "last" to last, "unread" to 2, "readSeq" to 5, "avatar" to "/api/files/g.jpg")
                .read<RowDto>()!!,
            absolute,
        )
        fun last(role: String, text: String, vararg more: Pair<String, Any?>) = obj("seq" to 7, "role" to role, "text" to text, "createdAt" to at, *more)

        assertEquals(
            Conversation("c", Kind.GROUP, "望潮镇", "https://core.test/api/files/g.jpg", Instant.parse(at), Preview("阿柠", false, "走吧 八点"), 2, 5),
            row("group", last("user", "走吧\n八点", "author" to "阿柠")),
        )
        assertEquals("小满", row("private", null, "与 小满 的私聊").title)
        assertEquals(null, row("private", last("user", "谢啦", "author" to "小满")).preview!!.author)
        assertEquals("与 小满 的私聊", row("group", null, "与 小满 的私聊").title)
        assertEquals("CLI 会话", row("cli", null, null).title)
        assertEquals(Preview(null, true, "# 标题\n**好**"), row("web", last("assistant", "# 标题\n**好**\n")).preview)
        assertEquals(Preview(null, false, "任务触发 · 喝水"), row("group", last("user", "任务触发：喝水", "event" to "task")).preview)
        assertEquals("任务触发 · 买水", row("group", last("user", "任务触发：喝水", "event" to "task", "title" to "买水")).preview!!.text)
        val done = "worker 已结束\n工作说明：整理照片。按日期"
        assertEquals("worker 已结束 · 整理照片", row("web", last("user", done, "event" to "worker")).preview!!.text)
        assertEquals("worker 已结束 · 照片归档", row("web", last("user", done, "event" to "worker", "title" to "照片归档")).preview!!.text)
        assertEquals(Kind.OTHER, row("telepathy", null).kind)
    }

    @Test
    fun `截短不切开表情`() {
        assertEquals("ab…", clip("ab😂cd", 4))
        assertFalse(clip("😂".repeat(50), 70).dropLast(1).last().isHighSurrogate())
    }
}
