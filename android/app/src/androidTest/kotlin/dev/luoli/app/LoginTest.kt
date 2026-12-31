package dev.luoli.app

import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.click
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.semantics.SemanticsProperties
import dev.luoli.data.Link
import dev.luoli.data.LoginResult
import dev.luoli.data.Refusal
import kotlin.time.Duration.Companion.seconds
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** 登录、退出、登录失效 */
class LoginTest : OnFakes() {
    private val field get() = ui.onNodeWithTag("password")
    private fun written() = field.fetchSemanticsNode().config[SemanticsProperties.EditableText].text

    private fun login(password: String) {
        field.performTextInput(password)
        ui.onNodeWithContentDescription("登录").performClick()
        ui.waitForIdle()
    }

    @Test fun 密码错了写明_清空重填_对了就进列表() {
        repo.link.value = Link.SignedOut()
        show()
        login("错的")
        ui.waitUntil(5_000) { texts("密码错误").isNotEmpty() }
        assertEquals("", written())
        login(repo.password)
        arrives()
    }

    @Test fun 错太多次_写还要等多久_跟着走_到点才能再登录() {
        repo.link.value = Link.SignedOut()
        repo.refusal = LoginResult.Rejected(Refusal.LOCKED, "尝试次数过多，请稍后再试", 270.seconds)
        show()
        login("错的")
        ui.waitUntil(5_000) { texts("尝试次数过多，请在 5 分钟后再试").isNotEmpty() }
        assertEquals("无障碍服务读不到密码", "••", written())
        ui.onNodeWithContentDescription("登录").assertIsNotEnabled()
        up += 60.seconds
        ui.mainClock.advanceTimeBy(1_100)
        ui.waitForIdle()
        ui.onNodeWithText("尝试次数过多，请在 4 分钟后再试").assertIsDisplayed()
        away { up += 170.seconds }
        ui.onNodeWithText("尝试次数过多，请在 40 秒后再试").assertIsDisplayed()
        away { up += 40.seconds }
        assertTrue(texts("尝试次数过多", substring = true).isEmpty())
        repo.password = "错的"
        ui.onNodeWithContentDescription("登录").assertIsEnabled().performClick()
        arrives()
    }

    @Test fun 整个密码登录停下时_也写还要等多久_到点消失() {
        repo.link.value = Link.SignedOut()
        repo.refusal = LoginResult.Rejected(Refusal.PAUSED, "密码登录已暂停，请稍后再试", 3600.seconds)
        show()
        login("错的")
        ui.waitUntil(5_000) { texts("密码登录已暂停，请在 60 分钟后再试").isNotEmpty() }
        ui.onNodeWithContentDescription("登录").assertIsNotEnabled()
        away { up += 3570.seconds }
        ui.onNodeWithText("密码登录已暂停，请在 30 秒后再试").assertIsDisplayed()
        away { up += 30.seconds }
        assertTrue(texts("密码登录已暂停", substring = true).isEmpty())
        ui.onNodeWithContentDescription("登录").assertIsEnabled()
    }

    @Test fun 还没设过密码_不画密码框_设好了回到前台就能填() {
        repo.link.value = Link.SignedOut()
        repo.set = false
        show()
        ui.onNodeWithText("尚未设置密码，请在服务器上运行 pnpm passwd").assertIsDisplayed()
        assertTrue(!shown("password"))
        away { repo.set = true }
        login(repo.password)
        arrives()
    }

    @Test fun 登录成功_月牙和名字正好落在标题栏的位置() {
        repo.link.value = Link.SignedOut()
        show()
        field.performTextInput(repo.password)
        ui.mainClock.autoAdvance = false
        ui.onNodeWithContentDescription("登录").performClick()
        fun names() = ui.onAllNodesWithText("洛璃", useUnmergedTree = true).fetchSemanticsNodes().map { it.boundsInRoot }
        val steps = ArrayList<List<Rect>>()
        ui.waitUntil(10_000) {
            ui.mainClock.advanceTimeByFrame()
            names().also { if (it.size == 2) steps += it }.size == 1 && steps.isNotEmpty()
        }
        ui.mainClock.autoAdvance = true
        val (header, landed) = steps.last()
        assertTrue("途中在动：${steps.size} 帧", steps.size > 10 && steps.first()[1].top > header.top + dp(80f))
        assertEquals(header.left, landed.left, dp(.5f))
        assertEquals(header.top, landed.top, dp(.5f))
        ui.waitForIdle()
        assertEquals(header, names().single())
    }

    private fun arrives() {
        ui.waitUntil(5_000) { shown("row:ride") && !shown("login") }
    }

    @Test fun 登录失效_回到登录页说明原因_重新登录后草稿和开着的会话都没了() {
        show()
        open("retry")
        type("写了一半")
        ui.runOnUiThread { repo.link.value = Link.SignedOut(expired = true) }
        ui.waitForIdle()
        ui.onNodeWithText("登录已失效，请重新登录").assertIsDisplayed()
        login(repo.password)
        arrives()
        assertTrue(!shown("chat"))
        open("retry")
        assertTrue(texts("写了一半").isEmpty())
    }

    @Test fun 设置里写着地址_能退出登录() {
        show()
        ui.onNodeWithContentDescription("设置").performClick()
        ui.waitForIdle()
        ui.onNodeWithText("core.example").assertIsDisplayed()
        // 盖住的列表读不到，也点不到
        assertTrue(ui.onAllNodesWithTag("row:ride").fetchSemanticsNodes().isEmpty())
        ui.onNodeWithTag("settings").performTouchInput { click(percentOffset(.5f, .7f)) } // 几行下面的空白
        ui.waitForIdle()
        assertTrue(!shown("chat"))
        ui.onNodeWithText("退出登录").performClick()
        ui.onNodeWithText("尚未发送的内容会被清除，再次使用时须输入密码。").assertIsDisplayed()
        ui.onNodeWithText("取消").performClick()
        ui.waitForIdle()
        assertTrue("取消了，还登录着", !shown("ask") && !shown("login"))
        back()
        ui.waitForIdle()
        assertTrue("返回关掉设置", !shown("settings"))
        ui.onNodeWithContentDescription("设置").performClick()
        ui.waitForIdle()
        ui.onNodeWithText("退出登录").performClick()
        ui.onNode(hasText("退出登录") and hasAnyAncestor(hasTestTag("ask"))).performClick()
        ui.waitUntil(5_000) { shown("login") }
        assertTrue("自己退出的，不说失效", texts("登录已失效，请重新登录").isEmpty())
    }

    @Test fun 没有配置地址_写明_不崩() {
        show(null)
        ui.onNodeWithText("尚未配置核心服务的地址").assertIsDisplayed()
    }

    @Test fun 还没读出登录时_不闪登录页() {
        repo.link.value = Link.Starting
        show()
        assertTrue(!shown("login"))
        ui.runOnUiThread { repo.link.value = Link.Connecting }
        ui.waitForIdle()
        row("ride").assertIsDisplayed()
    }
}
