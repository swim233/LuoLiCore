package dev.luoli.app

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** 左右滑着换分类 */
class KindsTest : OnFakes() {
    @Test fun 左右滑换到旁边的分类_慢慢滑不到一半就弹回来() {
        show()
        slide(-.6f)
        on("群聊")
        row("ride").assertIsDisplayed()
        row("retry").assertDoesNotExist()
        slide(-.3f)
        on("群聊")
        flick(-.3f)
        on("私聊")
        row("xiaoman").assertIsDisplayed()
        flick(.3f)
        on("群聊")
    }

    @Test fun 滑到头不动_也不转回另一头() {
        show()
        flick(.6f)
        on("全部")
        tab("CLI").performClick()
        flick(-.6f)
        on("CLI")
        row("bill").assertIsDisplayed()
        flick(.6f)
        on("网页")
    }

    @Test fun 每一类记着自己滚到哪_点顶上的分类回到最上面() {
        show()
        val first = top("row:pocket")
        scroll(-250f)
        val place = top("row:cat")
        slide(-.6f)
        assertEquals("旁边那一类还在最上面", first, top("row:ride"), 1f)
        slide(.6f)
        assertEquals("滑回来还在原处", place, top("row:cat"), 1f)
        tab("全部").performClick()
        assertEquals("点当前这一类", first, top("row:pocket"), 1f)
        scroll(-250f)
        tab("网页").performClick()
        tab("全部").performClick()
        assertEquals("点回来", first, top("row:pocket"), 1f)
    }

    @Test fun 停在最上面滑走_来了新消息_滑回来还在最上面() {
        show()
        slide(-.6f)
        val first = top("row:ride")
        slide(.6f)
        repo.arrive("film", 1)
        slide(-.6f)
        assertEquals(first, top("row:film"), 1f)
    }

    @Test fun 滑过去还没停稳就点得到行_窗从那一行长出来() {
        show()
        ui.mainClock.autoAdvance = false
        slide(-.6f)
        val bounds = { row("regex").fetchSemanticsNode().boundsInRoot }
        var frames = 0
        while (bounds().left !in .5f..dp(5f)) {
            assertTrue("一直没滑到 ${bounds().left}", frames++ < 120)
            ui.mainClock.advanceTimeByFrame()
        }
        val face = bounds().top + dp(11f)
        ui.onRoot().performTouchInput { down(bounds().center); up() }
        repeat(2) { ui.mainClock.advanceTimeByFrame() }
        assertTrue("点到了", shown("chat"))
        assertEquals(face, top("face"), dp(6f))
        ui.mainClock.autoAdvance = true
        leave()
        on("群聊")
    }

    @Test fun 列表还在滚时横着滑_一下就换() {
        show()
        roll()
        ui.mainClock.advanceTimeBy(60)
        val before = top("row:cat")
        ui.mainClock.advanceTimeByFrame()
        assertTrue("还在滚 $before → ${top("row:cat")}", top("row:cat") < before - 1f)
        flick(-.3f)
        ui.mainClock.autoAdvance = true
        on("群聊")
    }

    @Test fun 列表快停下时点分类_照样换过去() {
        show()
        roll()
        var frames = 0
        var last = Float.NaN
        while (frames < 5 || top("row:cat") != last) { // 松手后头一两帧还没动
            last = top("row:cat")
            ui.mainClock.advanceTimeByFrame()
            frames++
        }
        // 列表停下的那一刻，页正滑到一小半
        for (early in 1..7 step 2) {
            ui.mainClock.autoAdvance = true
            tab("全部").performClick()
            ui.waitForIdle()
            roll()
            ui.mainClock.advanceTimeBy((frames - early) * 16L)
            tab("网页").performClick()
            ui.mainClock.autoAdvance = true
            on("网页")
        }
    }

    @Test fun 连着快甩_一下算一类_往回甩回得来() {
        show()
        // 前一下滑到半路，和只差一点停稳，都接着算
        fun twice(first: Float, wait: Long, second: Float) {
            ui.waitForIdle()
            ui.mainClock.autoAdvance = false
            flick(first)
            ui.mainClock.advanceTimeBy(wait)
            flick(second)
            ui.mainClock.autoAdvance = true
        }
        twice(-.3f, 60, -.3f)
        on("私聊")
        twice(.3f, 220, .3f)
        on("全部")
        twice(-.3f, 220, -.3f)
        on("私聊")
        twice(-.3f, 60, .3f)
        on("私聊")
    }

    private fun on(name: String) {
        ui.waitForIdle()
        assertEquals(listOf(name), listOf("全部", "群聊", "私聊", "网页", "CLI").filter(::chosen))
    }

    /** 列表往上甩出去，松手后还在滚，钟停着 */
    private fun roll() {
        ui.mainClock.autoAdvance = false
        ui.onRoot().performTouchInput {
            down(Offset(width * .5f, height * .6f))
            repeat(6) { moveBy(Offset(0f, dp(-16f))) }
            up()
        }
    }

    /** 横着拖屏幕宽的 [by]，停一下再松手，全看拖了多远 */
    private fun slide(by: Float) = drag(by, wait = 200)

    /** 拖到头就松手，带着速度 */
    private fun flick(by: Float) = drag(by, wait = 0)

    private fun drag(by: Float, wait: Long) {
        ui.onRoot().performTouchInput {
            down(Offset(width * (.5f - by / 2), height * .5f))
            repeat(6) { moveBy(Offset(width * by / 6, 0f)) }
            if (wait > 0) moveBy(Offset.Zero, delayMillis = wait)
            up()
        }
    }

    /** 竖着拖 [by]dp，不甩 */
    private fun scroll(by: Float) {
        ui.onRoot().performTouchInput {
            down(Offset(width * .5f, height * .6f))
            repeat(8) { moveBy(Offset(0f, dp(by) / 8)) }
            moveBy(Offset.Zero, delayMillis = 200)
            up()
        }
        ui.waitForIdle()
    }
}
