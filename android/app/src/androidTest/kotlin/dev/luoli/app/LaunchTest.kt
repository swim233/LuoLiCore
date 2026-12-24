package dev.luoli.app

import android.content.pm.ActivityInfo
import android.content.res.Configuration
import android.view.WindowInsets
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import dev.luoli.app.core.App
import dev.luoli.app.fake.FakeRepository
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

/** 照平常的样子启动：真的 MainActivity，不带开发版的开关，状态栏有多高就多高 */
class LaunchTest {
    @get:Rule val ui = createAndroidComposeRule<MainActivity>()
    private val repo get() = (ui.activity.application as App).deps.repo as FakeRepository
    private fun dp(value: Float) = value * ui.density.density

    @After fun upright() {
        ui.activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
    }

    private fun bounds(tag: String) = ui.onNodeWithTag(tag, useUnmergedTree = true).fetchSemanticsNode().boundsInRoot

    /** 头像、名字在状态栏下面，和「返回」在一条线上，名字和下面那句不叠 */
    private fun headerInPlace(whenever: String) {
        val status = ui.activity.window.decorView.rootWindowInsets.getInsets(WindowInsets.Type.statusBars()).top
        val name = bounds("name")
        assertTrue("$whenever：名字 ${name.top} 在状态栏 $status 下面", name.top >= status)
        val button = ui.onNodeWithContentDescription("返回").fetchSemanticsNode().boundsInRoot
        assertEquals("$whenever：头像和返回一样高", button.center.y, bounds("face").center.y, dp(1.5f))
        assertTrue("$whenever：不叠", bounds("state").top >= name.top + dp(20f))
    }

    private fun growsFrom(id: String) {
        val from = ui.onNodeWithTag("row:$id").fetchSemanticsNode().positionInRoot.y
        ui.mainClock.autoAdvance = false
        ui.onNodeWithTag("row:$id").performClick()
        repeat(2) { ui.mainClock.advanceTimeByFrame() }
        assertEquals("头像从那一行里出发", from + dp(11f), bounds("face").top, dp(6f))
        ui.mainClock.autoAdvance = true
        ui.waitForIdle()
    }

    private fun back() {
        ui.runOnUiThread { ui.activity.onBackPressedDispatcher.onBackPressed() }
        ui.waitForIdle()
        assertTrue(ui.onAllNodes(hasTestTag("chat")).fetchSemanticsNodes().isEmpty())
    }

    @Test fun 标题栏在状态栏下面() {
        ui.waitForIdle()
        val status = ui.activity.window.decorView.rootWindowInsets.getInsets(WindowInsets.Type.statusBars()).top
        assertTrue("状态栏 $status 比样图里的 8dp 高，否则这条试不出东西", status > dp(8f))
        growsFrom("ride")
        headerInPlace("竖着")
        back()
        ui.onNodeWithTag("row:ride").assertIsDisplayed()
    }

    @Test fun 列表变过以后_从现在的那一行长出来() {
        ui.waitForIdle()
        repo.arrive("ball", 1)
        ui.waitForIdle()
        growsFrom("ball")
        headerInPlace("列表变过")
        back()
        ui.onNodeWithText("网页").performClick()
        ui.waitForIdle()
        growsFrom("report")
        back()
        ui.onNodeWithText("全部").performClick()
        ui.waitForIdle()
    }

    @Test fun 看着大图转屏_关掉时缩回小图现在的位置() {
        ui.waitForIdle()
        ui.onNodeWithTag("row:cat").performClick()
        ui.waitForIdle()
        ui.onNodeWithContentDescription("查看大图").performClick()
        ui.waitForIdle()
        ui.activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE
        ui.waitUntil(10_000) { ui.activity.resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE }
        Thread.sleep(800)
        ui.waitForIdle()
        val small = ui.onAllNodes(hasContentDescription("查看大图")).fetchSemanticsNodes().firstOrNull()?.boundsInRoot
        ui.mainClock.autoAdvance = false
        ui.onNodeWithTag("viewer").performClick()
        var last = bounds("whole")
        repeat(120) {
            ui.mainClock.advanceTimeByFrame()
            if (ui.onAllNodes(hasTestTag("whole"), useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty()) last = bounds("whole")
        }
        ui.mainClock.autoAdvance = true
        ui.waitForIdle()
        assertTrue(ui.onAllNodes(hasTestTag("viewer")).fetchSemanticsNodes().isEmpty())
        checkNotNull(small) { "小图还在屏幕上，否则试不出东西" }
        assertEquals(small.center.x, last.center.x, dp(2f))
        assertEquals(small.center.y, last.center.y, dp(2f))
        back()
    }

    @Test fun 开着对话转屏_标题重新摆好() {
        ui.waitForIdle()
        growsFrom("ride")
        for ((turn, name) in listOf(ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE to "横着", ActivityInfo.SCREEN_ORIENTATION_PORTRAIT to "转回竖着")) {
            ui.activity.requestedOrientation = turn
            val want = if (turn == ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE) Configuration.ORIENTATION_LANDSCAPE else Configuration.ORIENTATION_PORTRAIT
            ui.waitUntil(10_000) { ui.activity.resources.configuration.orientation == want }
            Thread.sleep(800)
            ui.waitForIdle()
            headerInPlace(name)
        }
        back()
        ui.onNodeWithTag("row:ride").assertIsDisplayed()
    }
}
