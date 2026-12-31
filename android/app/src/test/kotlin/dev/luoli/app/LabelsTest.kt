package dev.luoli.app

import dev.luoli.app.list.shownConversations
import dev.luoli.app.ui.dayLabel
import dev.luoli.app.ui.initial
import dev.luoli.app.ui.listTime
import dev.luoli.app.ui.previewText
import dev.luoli.app.ui.resultLabel
import dev.luoli.app.ui.runningLabel
import dev.luoli.app.ui.stepsLabel
import dev.luoli.app.ui.tookText
import dev.luoli.data.Conversation
import dev.luoli.data.Kind
import dev.luoli.data.LiveReply
import dev.luoli.data.Phase
import dev.luoli.data.Preview
import dev.luoli.data.Step
import dev.luoli.data.ToolResult
import java.time.ZoneId
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.seconds
import kotlin.time.Instant
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class LabelsTest {
    private val zone = ZoneId.of("Asia/Shanghai")
    private val now = Instant.parse("2026-12-23T16:48:00+08:00") // 星期三
    private fun time(text: String) = listTime(Instant.parse("$text+08:00"), now, zone)

    @Test fun `列表的时间`() {
        assertEquals("09:05", time("2026-12-23T09:05:00"))
        assertEquals("昨天", time("2026-12-22T23:59:00"))
        assertEquals("周一", time("2026-12-21T08:00:00"))
        assertEquals("周四", time("2026-12-17T08:00:00"))
        assertEquals("12-16", time("2026-12-16T08:00:00"))
        assertEquals("2025-12-16", time("2025-12-16T08:00:00"))
        assertEquals("昨天", dayLabel(Instant.parse("2026-12-22T00:00:00+08:00"), now, zone))
        assertEquals("12-21", dayLabel(Instant.parse("2026-12-21T00:00:00+08:00"), now, zone))
    }

    @Test fun `预览只在群里写谁说的，换行压成一行`() {
        assertEquals("阿柠：八点\n东门".replace("\n", " "), previewText(Preview("阿柠", false, "八点\n东门"), Kind.GROUP))
        assertEquals("洛璃：好", previewText(Preview(null, true, "好"), Kind.GROUP))
        assertEquals("好", previewText(Preview(null, true, "好"), Kind.WEB))
        assertEquals("谢啦", previewText(Preview("小满", false, "谢啦"), Kind.PRIVATE))
        assertEquals("尚无消息", previewText(null, Kind.WEB))
        assertEquals("两件： 还相机 改 a.ts", previewText(Preview(null, true, "**两件**：\n\n- 还相机\n- 改 `a.ts`"), Kind.WEB))
        assertEquals("截在半个加粗里", previewText(Preview(null, true, "截在**半个加粗里"), Kind.WEB))
        assertEquals(listOf("（无文字）", "（无文字）"), listOf("", "---").map { previewText(Preview(null, true, it), Kind.WEB) })
        assertEquals("**原样**", previewText(Preview("小满", false, "**原样**"), Kind.PRIVATE))
    }

    @Test fun `没有头像时的字跳过数字和标点`() {
        assertEquals("羽", initial("3 号 羽毛球".replace("号 ", "")))
        assertEquals("周", initial("「周末」市集"))
        assertEquals("𠮷", initial("𠮷野家"))
        assertEquals("1", initial("123"))
        assertEquals("", initial(""))
    }

    @Test fun `思考和工具收成一行，同名的合起来数`() {
        val steps = listOf(
            Step.Thinking("", 1400.milliseconds), tool("在线搜索"), Step.Thinking("", 2100.milliseconds), tool("在线搜索"), tool("抓取网页"),
        )
        assertEquals("思考了 4 秒 · 在线搜索 2 次 · 抓取网页", stepsLabel(steps))
        assertEquals("思考过程", stepsLabel(listOf(Step.Thinking("", null))))
        assertEquals("思考了 1 秒", stepsLabel(listOf(Step.Thinking("", 200.milliseconds))))
        assertNull(stepsLabel(emptyList()))
    }

    @Test fun `进行中写正在做的那一步`() {
        val running = Step.Tool("在线搜索", "船票 班次", null, null, null)
        assertEquals("思考中 3 秒", runningLabel(live(Phase.THINKING), 2300.milliseconds))
        assertEquals("在线搜索 · 船票 班次", runningLabel(live(Phase.TOOL, listOf(tool("抓取网页"), running)), 0.seconds))
        assertNull(runningLabel(live(Phase.REPLYING), 0.seconds))
    }

    @Test fun `工具的耗时、结果有多长`() {
        assertEquals("0.1 秒", tookText(80.milliseconds))
        assertEquals("9.9 秒", tookText(9900.milliseconds))
        assertEquals("10 秒", tookText(9960.milliseconds))
        assertEquals("1 分 5 秒", tookText(65.seconds))
        assertEquals("结果 · 共 2,345 字符，这里只有开头", resultLabel(ToolResult("开头", 2345, true)))
        assertEquals("结果 · 共 2 字符", resultLabel(ToolResult("两个", 2, false)))
    }

    @Test fun `置顶的在最前，分类和搜索照条件挑`() {
        val all = listOf(row("a", Kind.GROUP, "周末骑行", "东门集合"), row("b", Kind.WEB, "给脚本加上重试", "Retry 三次"), row("c", Kind.WEB, "随身", "好"))
        fun ids(kind: Kind?, query: String) = shownConversations(all, setOf("c"), kind, query).map { it.id }
        assertEquals(listOf("c", "a", "b"), ids(null, ""))
        assertEquals(listOf("c", "b"), ids(Kind.WEB, ""))
        assertEquals(listOf("b"), ids(null, " retry "))
        assertEquals(listOf("a"), ids(null, "集合"))
        assertEquals(emptyList<String>(), ids(Kind.CLI, ""))
    }

    private fun tool(title: String) = Step.Tool(title, null, 1.seconds, true, null)
    private fun live(phase: Phase, steps: List<Step> = emptyList()) = LiveReply("r", phase, null, now, steps, "", false, null)
    private fun row(id: String, kind: Kind, title: String, text: String) =
        Conversation(id, kind, title, null, now, Preview(null, false, text), 0, 0)
}
