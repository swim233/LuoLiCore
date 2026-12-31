package dev.luoli.app

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasStateDescription
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTouchInput
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** 点开一个工具看参数和结果 */
class ToolsTest : OnFakes() {
    private fun tool(summary: String) = ui.onNode(hasText(summary) and (hasStateDescription("已收起") or hasStateDescription("已展开")))
    private fun opened(summary: String) = tool(summary).fetchSemanticsNode().config.getOrNull(SemanticsProperties.StateDescription) == "已展开"
    private fun scroll(by: Float) {
        ui.onNodeWithTag("messages").performSemanticsAction(SemanticsActions.ScrollBy) { it(0f, by) }
        ui.waitForIdle()
    }

    @Test fun 进行中的也能点开_点的那一行不动_写进历史以后还开着() {
        show()
        open("retry")
        runBlocking { repo.send("retry", "明天的天气和船票，卡住", emptyList()) }
        ui.waitUntil(10_000) { repo.live.value["retry"]?.steps?.size == 3 }
        ui.onNodeWithText("在线搜索 · 望潮镇 船票 班次").performClick()
        ui.waitForIdle()
        scroll(dp(400f))

        val place = tool("天气 逐小时预报").fetchSemanticsNode().positionInRoot.y
        tool("天气 逐小时预报").performClick()
        ui.waitForIdle()
        assertEquals("往下展开，点的这一行不动", place, tool("天气 逐小时预报").fetchSemanticsNode().positionInRoot.y, 1f)
        ui.onNodeWithText("service: 天气").assertIsDisplayed()
        assertTrue(texts("东门湖边", substring = true).isNotEmpty())
        tool("望潮镇 船票 班次").performSemanticsAction(SemanticsActions.OnClick)
        ui.waitForIdle()
        assertTrue(texts("正在调用…").isNotEmpty())

        runBlocking { repo.abort("retry") }
        answered("retry")
        ui.waitForIdle()
        assertTrue(opened("天气 逐小时预报") && opened("望潮镇 船票 班次"))
        assertTrue(texts("service: 天气").isNotEmpty() && texts("东门湖边", substring = true).isNotEmpty())
        assertEquals("没完成的写原因，不写两遍", 1, texts("工具调用未完成").size)
    }

    @Test fun 长的先露几行_能显示全部再收起() {
        show()
        open("pocket")
        ui.onNodeWithText("思考了 4 秒 · 在线搜索 · 抓取网页").performClick()
        ui.waitForIdle()
        tool("望潮角灯塔 开放时间").performClick()
        ui.waitForIdle()
        /** 点开的这一块多高：上下两行隔多远 */
        fun tall() = tool("望潮镇旅游公告").fetchSemanticsNode().positionInRoot.y - tool("望潮角灯塔 开放时间").fetchSemanticsNode().positionInRoot.y
        val short = tall()
        ui.onNodeWithContentDescription("显示全部").performSemanticsAction(SemanticsActions.OnClick)
        ui.waitForIdle()
        val more = tall() - short
        assertTrue("下面的让开了 $more", more > dp(400f))

        // 看到最后再收起：工具那一行早就滚上去了，钮留在手指底下。
        scroll(more + dp(200f))
        val button = ui.onNodeWithContentDescription("收起")
        val place = button.fetchSemanticsNode().positionInRoot.y
        button.performClick()
        ui.waitForIdle()
        assertEquals("钮还在原处", place, ui.onNodeWithContentDescription("显示全部").fetchSemanticsNode().positionInRoot.y, 1f)
        assertEquals("藏回去一样多", short, tall(), 1f)
    }

    @Test fun 往左划不算点_抖一下算_往右拖能回列表() {
        show()
        open("pocket")
        fun drag(summary: String, by: Float) {
            tool(summary).performTouchInput {
                down(Offset(width * .4f, centerY))
                repeat(6) { moveBy(Offset(dp(by) / 6, 0f)) }
                up()
            }
            ui.waitForIdle()
        }
        val steps = "思考了 2 秒 · 在线搜索 · 创建任务"
        drag(steps, -60f)
        assertTrue("往左划了一下", !opened(steps))
        drag(steps, -4f)
        assertTrue("手指抖了一下", opened(steps))
        drag("东堤路 面馆", -60f)
        assertTrue("往左划了一下", !opened("东堤路 面馆"))
        drag("东堤路 面馆", 200f)
        assertTrue("往右拖回了列表", !shown("chat"))
    }

    @Test fun 点下时那一行正好没了_以后停在底下照样跟着新的走() {
        show()
        open("retry")
        runBlocking { repo.send("retry", "明天的天气，卡住", emptyList()) }
        ui.waitUntil(10_000) { repo.live.value["retry"]?.steps?.size == 3 }
        ui.onNodeWithText("在线搜索 · 望潮镇 船票 班次").performClick()
        ui.waitForIdle()
        scroll(dp(2000f))
        calm()
        val tap = tool("天气 逐小时预报").fetchSemanticsNode().config[SemanticsActions.OnClick].action!!
        ui.runOnUiThread {
            tap()
            repo.live.update { all -> all.mapValues { (_, reply) -> reply.copy(steps = reply.steps.take(1)) } }
        }
        calm()
        runBlocking { repo.abort("retry") }
        answered("retry")
        calm()
        repo.arrive("retry", 12)
        calm()
        assertEquals(12, arrived().maxOf { it.second })
    }
}
