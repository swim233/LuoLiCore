package dev.luoli.app

import android.view.WindowInsets
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToIndex
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipe
import kotlin.math.abs
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/** 滚到哪、看到哪、哪些算已读。来消息的时机都是真的会碰上的 */
class ReadingTest : OnFakes() {
    @Before fun start() = show()

    /** 一帧一帧走，看哪几帧里有「到底部」的钮 */
    private fun jumpsDuring(frames: Int, start: () -> Unit): List<Int> {
        ui.mainClock.autoAdvance = false
        start()
        val on = (1..frames).filter { ui.mainClock.advanceTimeByFrame(); jump }
        ui.mainClock.autoAdvance = true
        ui.waitForIdle()
        return on
    }

    @Test fun 打开到一半掉头_不算看过() {
        val before = unread("ride")
        ui.mainClock.autoAdvance = false
        row("ride").performClick()
        // 走到快到头、消息都露出来了的时候再掉头。
        repeat(14) { ui.mainClock.advanceTimeByFrame() }
        assertTrue("消息已经露出来了", texts("谁叫我起床").isNotEmpty() || texts("以下是新消息").isNotEmpty())
        assertEquals(before, unread("ride"))
        back()
        ui.mainClock.autoAdvance = true
        ui.waitForIdle()
        assertTrue(!shown("chat"))
        assertEquals(before, unread("ride"))
    }

    @Test fun 看着时手上的历史整个换掉_停到第一条没看过的() {
        open("market")
        calm()
        ui.onNodeWithTag("messages").performTouchInput { swipe(center, Offset(center.x, center.y + dp(120f)), 200) }
        calm()
        val left = unread("market")
        repo.arrive("market", 60, fresh = true)
        calm()
        ui.waitUntil(5_000) { texts("以下是新消息").isNotEmpty() }
        line.assertIsDisplayed()
        assertTrue("中间没看过的没有跳过去：原来剩 $left，现在剩 ${unread("market")}", unread("market") in left + 60 - 20..left + 60)
    }

    @Test fun 看完以后来得超过一批_再打开停在新消息的线上() {
        readAll("market")
        leave()
        repo.arrive("market", 60, fresh = true)
        ui.waitForIdle()
        open("market")
        calm()
        line.assertIsDisplayed()
        assertTrue("剩 ${unread("market")}", unread("market") in 40..59)
    }

    @Test fun 看完以后又来了一些_再打开停在新消息的线上() {
        readAll("market")
        leave()
        repo.arrive("market", 30)
        ui.waitForIdle()
        open("market")
        calm()
        line.assertIsDisplayed()
        ui.onNodeWithText("新来的第 1 条").assertIsDisplayed()
        assertTrue("剩 ${unread("market")}", unread("market") in 10..29)
    }

    @Test fun 停在底下去了后台_回来还在原处_没露出来的不算已读() {
        readAll("market")
        away { repo.arrive("market", 40) }
        ui.onNodeWithText("所以摊位费是交现金还是转账").assertIsDisplayed()
        assertTrue("剩 ${unread("market")}", unread("market") >= 38)
        ui.onNodeWithContentDescription("到底部").performClick()
        ui.waitUntil(5_000) { unread("market") == 0 }
    }

    @Test fun 从后台回来以后才连上_漏掉的也不算已读() {
        readAll("market")
        away { repo.connect(false) }
        repo.arrive("market", 40)
        repo.connect(true)
        calm()
        ui.onNodeWithText("所以摊位费是交现金还是转账").assertIsDisplayed()
        assertTrue("剩 ${unread("market")}", unread("market") >= 38)
    }

    @Test fun 从后台回来没有漏掉的_之后来的照旧追到底() {
        readAll("market")
        away { repo.connect(false) }
        repo.connect(true)
        calm()
        repo.arrive("market", 5)
        calm()
        ui.onNodeWithText("新来的第 5 条").assertIsDisplayed()
        assertEquals(0, unread("market"))
    }

    @Test fun 最后一条是灰字_看到它就标到它() {
        readAll("market")
        val seq = repo.note("market", "提醒触发 · 收摊")
        calm()
        ui.onNodeWithText("提醒触发 · 收摊").assertIsDisplayed()
        assertEquals(seq, repo.conversations.value!!.first { it.id == "market" }.readSeq)
    }

    @Test fun 新消息的线在标题栏下缘时去了后台_来了新的_回来眼前的不动() {
        readAll("market")
        leave()
        repo.arrive("market", 30)
        ui.waitForIdle()
        open("market")
        calm()
        // 线压在标题栏的下边上：列表这时拿它当最上面的一项
        val edge = ui.activity.window.decorView.rootWindowInsets.getInsets(WindowInsets.Type.statusBars()).top + dp(72f)
        val far = texts("以下是新消息").first().positionInRoot.y - edge + dp(4f)
        ui.onNodeWithTag("messages").performSemanticsAction(SemanticsActions.ScrollBy) { it(0f, far) }
        calm()
        assertEquals("线压在下缘上", edge - dp(4f), texts("以下是新消息").first().positionInRoot.y, dp(2f))
        val before = texts("新来的第 5 条").first().positionInRoot.y
        away { repo.arrive("market", 30) }
        assertEquals(before, texts("新来的第 5 条").first().positionInRoot.y, dp(1f))
    }

    @Test fun 读屏软件往上翻了_来了新的不拉回底下() {
        readAll("market")
        ui.onNodeWithTag("messages").performSemanticsAction(SemanticsActions.ScrollBy) { it(0f, -dp(300f)) }
        calm()
        val at = arrivedOr("所以摊位费是交现金还是转账")
        repo.arrive("market", 3)
        calm()
        assertEquals(at, arrivedOr("所以摊位费是交现金还是转账"))
        assertEquals(3, unread("market"))
        assertTrue(jump)
    }

    /** 这一句在屏幕哪里；不在屏幕上时为空 */
    private fun arrivedOr(text: String) = texts(text).firstOrNull()?.positionInRoot?.y

    @Test fun 开着大图时来的不算已读_也不追底() {
        open("cat")
        calm()
        ui.onNodeWithContentDescription("查看大图").performClick()
        ui.waitForIdle()
        assertTrue(shown("viewer"))
        repo.arrive("cat", 40)
        calm()
        assertEquals(40, unread("cat"))
        ui.onNodeWithTag("viewer").performClick()
        calm()
        assertTrue(!shown("viewer"))
        ui.onNodeWithText("这个月第几个了").assertIsDisplayed()
        assertTrue("剩 ${unread("cat")}", unread("cat") >= 25)
    }

    @Test fun 开着大图时来的_下面露得下就不出钮() {
        open("cat")
        calm()
        ui.onNodeWithContentDescription("查看大图").performClick()
        ui.waitForIdle()
        assertEquals(emptyList<Int>(), jumpsDuring(40) { repo.arrive("cat", 1) })
        assertEquals("大图盖着，还没算", 1, unread("cat"))
        assertEquals(emptyList<Int>(), jumpsDuring(60) { ui.onNodeWithTag("viewer").performClick() })
        calm()
        assertEquals(0, unread("cat"))
    }

    @Test fun 藏在输入框后面的不算已读() {
        repo.arrive("retry", 30)
        ui.waitForIdle()
        open("retry")
        type("一\n二\n三\n四\n五")
        val before = 30 - unread("retry")
        // 键盘升起、输入框长高以前露着的已经算过了，滚到后面的才试得出。
        ui.onNodeWithTag("messages").performTouchInput { repeat(2) { swipe(center, Offset(center.x, center.y - dp(200f)), 400) } }
        calm()
        val seen = 30 - unread("retry")
        assertTrue("滚到了后面的：$before → $seen", seen > before)
        val edge = top("draft")
        val at = arrived().associate { (node, n) -> n to node.positionInRoot.y }
        assertTrue("算看过的最后一条是第 $seen 条，它在输入框上面", at.getValue(seen) < edge)
        assertTrue("下一条已经被盖住了，没有漏算", at.getValue(seen + 1) > edge - dp(44f))
    }

    @Test fun 往上翻到头_取到更早的_眼前的留在原地_接着还能取() {
        repo.arrive("market", 300, fresh = true)
        runBlocking { repo.markRead("market", Int.MAX_VALUE) }
        ui.waitForIdle()
        open("market")
        calm()
        ui.onNodeWithTag("messages").performTouchInput { swipe(center, Offset(center.x, center.y + dp(120f)), 200) }
        for (first in listOf(251, 201, 151)) {
            val node = "新来的第 $first 条"
            ui.mainClock.autoAdvance = false
            ui.onNodeWithTag("messages").performScrollToIndex(0)
            ui.mainClock.advanceTimeByFrame()
            assertTrue("翻到了手上最早的 $first", texts(node).isNotEmpty())
            val next = { texts("新来的第 ${first + 1} 条").first().positionInRoot.y }
            val place = next()
            ui.mainClock.autoAdvance = true
            calm()
            ui.onNodeWithText(node).assertIsDisplayed()
            // 「加载中…」那一行（36dp）出来时推下去一次，取到以后就不再动。
            val moved = next() - place
            assertTrue("下面的一动不动，差了 $moved", abs(moved) < 1f || abs(moved - dp(36f)) < 1f)
        }
    }

    @Test fun 发过的一句_历史换过以后再打开不会冒到最底下() {
        open("retry")
        write("在哪里改等待的时间")
        ui.waitUntil(5_000) { repo.live.value.containsKey("retry") }
        answered("retry")
        ui.waitForIdle()
        leave()
        repo.arrive("retry", 60, fresh = true)
        ui.waitForIdle()
        open("retry")
        calm()
        ui.onNodeWithContentDescription("到底部").performClick()
        calm()
        ui.onNodeWithText("新来的第 60 条").assertIsDisplayed()
        assertTrue(texts("在哪里改等待的时间").isEmpty())
    }

    @Test fun 换屏途中不出到底部的钮_停稳以后真有没露出来的才出() {
        // 两三条、一条未读，一屏放得下。
        assertEquals("小满", emptyList<Int>(), jumpsDuring(110) { row("xiaoman").performClick() })
        assertEquals(0, unread("xiaoman"))
        leave()
        // 十二条未读，一屏放不下。
        val on = jumpsDuring(110) { row("ride").performClick() }
        assertTrue("停稳以后出来 $on", on.isNotEmpty() && on.last() == 110)
        assertTrue("途中没有 $on", on.first() > 25)
        assertTrue("$on 出来以后不再闪", on == (on.first()..110).toList())
    }

    @Test fun 贴着底时一下来很多_追底途中不出钮() {
        readAll("market")
        assertEquals(emptyList<Int>(), jumpsDuring(60) { repo.arrive("market", 20) })
        calm()
        assertEquals(0, unread("market"))
    }

    @Test fun 一屏放得下的_后台来的都看见了_之后来的照旧追底() {
        open("ball")
        calm()
        away { repo.arrive("ball", 2) }
        assertEquals("两条都露着", 0, unread("ball"))
        repo.arrive("ball", 20)
        calm()
        assertTrue(onScreen("新来的第 20 条"))
        assertEquals(0, unread("ball"))
    }

    @Test fun 从一屏放得下到放不下_后台来的露着才算_没露出来的不追() {
        repo.arrive("ball", 8)
        open("ball")
        calm()
        ui.onAllNodesWithContentDescription("到底部").fetchSemanticsNodes().let { if (it.isNotEmpty()) ui.onNodeWithContentDescription("到底部").performClick() }
        calm()
        var fitted = 0
        var hidden = 0
        // 一条一条地加，中间一定会经过刚好一屏。
        repeat(9) { i ->
            away { repo.arrive("ball", 1) }
            if (unread("ball") == 0) {
                fitted++
                assertTrue("第 $i 次：都露着，不出钮", !jump)
            } else {
                hidden++
                assertTrue("第 $i 次：没露出来的有钮", jump)
                ui.onNodeWithContentDescription("到底部").performClick()
            }
            calm()
            assertEquals("第 $i 次", 0, unread("ball"))
            // 前台再来的，两种都追。
            repo.arrive("ball", 1)
            calm()
            assertEquals("第 $i 次之后前台来的", 0, unread("ball"))
            assertTrue(!jump)
        }
        assertTrue("两种都经过了：放得下 $fitted 次，放不下 $hidden 次", fitted > 0 && hidden > 0)
    }
}
