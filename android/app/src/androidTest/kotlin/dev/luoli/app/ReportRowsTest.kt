package dev.luoli.app

import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsOff
import androidx.compose.ui.test.assertIsOn
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.dp
import dev.luoli.app.core.Want
import dev.luoli.data.LuoliException
import kotlinx.coroutines.CompletableDeferred
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** 设置里位置上报的两行。打开时依次问什么见 ReportStateTest */
class ReportRowsTest : OnFakes() {
    private val switch get() = ui.onNodeWithText("位置上报")
    private val clear get() = ui.onNodeWithText("清空位置记录", substring = true)

    private fun settings() {
        show()
        ui.onNodeWithContentDescription("设置").performClick()
        ui.waitForIdle()
    }

    private fun press(yes: String) {
        ui.onNode(hasText(yes) and hasAnyAncestor(hasTestTag("ask"))).performClick()
        ui.waitForIdle()
    }

    @Test fun 默认关着_念得出是开关_都给了就直接打开_关掉先问() {
        settings()
        switch.assertIsOff().assert(SemanticsMatcher.expectValue(SemanticsProperties.Role, Role.Switch)).assertHeightIsAtLeast(48.dp)
        switch.performClick()
        ui.waitForIdle()
        switch.assertIsOn()
        assertTrue("什么都没要", permits.asked.isEmpty() && !shown("ask"))

        switch.performClick()
        ui.onNodeWithText("关闭后不再上报新的位置，已上报的位置保留不变。").assertIsDisplayed()
        press("取消")
        switch.assertIsOn()
        switch.performClick()
        press("关闭")
        switch.assertIsOff()
    }

    @Test fun 位置权限不够_先说明再去系统页_回来就开着() {
        permits.has = permits.has.copy(location = false)
        settings()
        switch.performClick()
        ui.onNodeWithText("须始终允许访问位置信息").assertIsDisplayed()
        press("前往设置")
        assertEquals(listOf(Want.PAGE), permits.asked)
        switch.assertIsOff()
        away { permits.has = permits.has.copy(location = true) }
        switch.assertIsOn()
    }

    @Test fun 开着时权限被收回_写明_点它去系统页_不动开关() {
        reports.on.value = true
        settings()
        assertTrue(texts("未授予位置权限").isEmpty())
        away { permits.has = permits.has.copy(location = false) }
        ui.onNodeWithText("未授予位置权限").assertHeightIsAtLeast(48.dp).performClick()
        ui.waitForIdle()
        assertEquals(listOf(Want.PAGE), permits.asked)
        assertTrue(!shown("ask"))
        switch.assertIsOn()
        away { permits.has = permits.has.copy(location = true) }
        assertTrue(texts("未授予位置权限").isEmpty())
    }

    @Test fun 清空先问_等着时不能再点_失败留到下一次点_成了过一会儿去掉() {
        settings()
        clear.performClick()
        press("取消")
        ui.onNodeWithText("清空位置记录").assertIsDisplayed()
        clear.performClick()
        press("清空")
        ui.onNodeWithText("清空中…").assertIsNotEnabled()
        reports.cleared.complete(Result.failure(LuoliException(LuoliException.Reason.OFFLINE, "无法连接核心服务")))
        ui.waitForIdle()
        ui.mainClock.advanceTimeBy(10_000)
        ui.onNodeWithText("清空失败：无法连接核心服务").assertIsDisplayed()

        clear.performClick()
        ui.waitForIdle()
        assertTrue("再点就去掉", texts("清空失败：无法连接核心服务").isEmpty())
        reports.cleared = CompletableDeferred(Result.failure(LuoliException(LuoliException.Reason.FAILED, "数据库忙")))
        press("清空")
        ui.onNodeWithText("清空失败").assertIsDisplayed()

        clear.performClick()
        ui.waitForIdle()
        reports.cleared = CompletableDeferred(Result.success(Unit))
        press("清空")
        ui.onNodeWithText("已清空").assertIsDisplayed()
        ui.mainClock.advanceTimeBy(3_100)
        ui.waitForIdle()
        assertTrue(texts("已清空").isEmpty())
    }
}
