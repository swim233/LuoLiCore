package dev.luoli.app

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipe
import dev.luoli.data.Link
import kotlin.time.Duration
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/** 网慢、断过：列表上已经写着有没看过的，对话里还没有。补来的都是没看见的，除非人自己回到了最底下 */
class CatchUpTest : OnFakes() {
    @Before fun start() {
        prepare(pace = 1.0)
        show()
    }

    private val last = "所以摊位费是交现金还是转账"

    private fun wait(time: Duration) {
        ui.mainClock.advanceTimeBy(time.inWholeMilliseconds)
        ui.waitForIdle()
    }

    private fun drag(dy: Float) {
        ui.onNodeWithTag("messages").performTouchInput { swipe(center, Offset(center.x, center.y + dp(dy)), 200) }
        ui.waitForIdle()
    }

    /** 看完、关掉，又来了 30 条，这时打开。画着旧的，停在旧的最底下 */
    private fun openSlowly(slow: Duration, id: String = "market", old: String = last) {
        readAll(id)
        leave()
        repo.slow = slow
        repo.arrive(id, 30)
        ui.waitForIdle()
        open(id)
        wait(1.seconds)
        ui.onNodeWithText("加载中…").assertIsDisplayed()
        wait(3.seconds)
        ui.onNodeWithText(old).assertIsDisplayed()
        assertTrue("还没取到，不出钮", !jump)
        ui.onNodeWithText("加载中…").assertIsDisplayed()
    }

    /** 停在线上，露出来的才算看过 */
    private fun stopsAtLine(id: String = "market", of: Int = 30) {
        line.assertIsDisplayed()
        ui.onNodeWithText("新来的第 1 条").assertIsDisplayed()
        assertTrue("剩 ${unread(id)}", unread(id) in of - 18..of - 5)
        assertTrue(jump)
    }

    /** 留在原处，一条也没有算看过 */
    private fun staysPut(count: Int) {
        ui.onNodeWithText(last).assertIsDisplayed()
        assertEquals(count, unread("market"))
        assertTrue(jump)
    }

    @Test fun 取了五秒_停在新消息的线上() {
        openSlowly(5.seconds)
        assertEquals(30, unread("market"))
        wait(2.seconds)
        calm()
        stopsAtLine()
    }

    @Test fun 取了三十秒_停在新消息的线上() {
        openSlowly(30.seconds)
        wait(25.seconds)
        assertEquals(30, unread("market"))
        wait(5.seconds)
        calm()
        stopsAtLine()
    }

    @Test fun 网页会话也一样() {
        repo.arrive("retry", 1)
        ui.waitForIdle()
        openSlowly(5.seconds, "retry", old = "新来的第 1 条")
        wait(2.seconds)
        calm()
        line.assertIsDisplayed()
        assertTrue("剩 ${unread("retry")}", unread("retry") in 10..25)
    }

    @Test fun 一直取不到_一条也不算_关掉再打开取到了照样停在线上() {
        openSlowly(Duration.INFINITE)
        wait(60.seconds)
        ui.onNodeWithText(last).assertIsDisplayed()
        assertEquals(30, unread("market"))
        leave()
        repo.slow = 5.seconds
        open("market")
        wait(6.seconds)
        calm()
        stopsAtLine()
    }

    @Test fun 取不到_底下写原因_点了再取_取到了停在线上() {
        readAll("market")
        leave()
        repo.broken = "读取超时"
        repo.arrive("market", 30)
        ui.waitForIdle()
        open("market")
        wait(4.seconds)
        ui.onNodeWithText("最新的消息读取失败：读取超时").assertIsDisplayed()
        ui.onNodeWithText(last).assertIsDisplayed()
        repo.broken = null
        ui.onNodeWithContentDescription("重试").performClick()
        calm()
        stopsAtLine()
        assertTrue(texts("最新的消息读取失败", substring = true).isEmpty())
    }

    @Test fun 看着时断线_底下写连不上_一两秒就连上的不写() {
        readAll("market")
        repo.connect(false)
        repo.link.value = Link.Offline(kotlin.time.Clock.System.now())
        wait(1.seconds)
        assertTrue(texts("无法连接核心服务", substring = true).isEmpty())
        wait(1.seconds)
        ui.onNodeWithText("最新的消息读取失败：无法连接核心服务").assertIsDisplayed()
        repo.connect(true)
        calm()
        assertTrue(texts("无法连接核心服务", substring = true).isEmpty())
        repo.arrive("market", 1)
        calm()
        assertEquals("没有漏掉的，照旧追到底", 0, unread("market"))
    }

    @Test fun 取的途中自己滚回底下_又断过一次_不再跟着() {
        openSlowly(60.seconds)
        drag(150f)
        drag(-300f)
        wait(2.seconds)
        repo.slow = 5.seconds
        repo.connect(false)
        ui.waitForIdle()
        repo.connect(true)
        wait(6.seconds)
        calm()
        assertTrue("剩 ${unread("market")}", unread("market") >= 20)
        assertTrue(jump)
    }

    @Test fun 取的途中自己往上翻了_不挪走() {
        openSlowly(8.seconds)
        drag(60f)
        val place = texts(last).first().positionInRoot.y
        wait(6.seconds)
        calm()
        assertEquals(place, texts(last).first().positionInRoot.y, 1f)
        assertEquals(30, unread("market"))
        assertTrue(jump)
    }

    @Test fun 取的途中点了钮_到了就跟着() = follows {
        repeat(2) { drag(400f) }
        ui.onNodeWithContentDescription("到底部").performClick()
    }

    @Test fun 取的途中自己滚回底下_到了就跟着() = follows {
        drag(150f)
        drag(-300f)
    }

    private fun follows(back: () -> Unit) {
        openSlowly(12.seconds)
        back()
        wait(2.seconds)
        assertEquals("还没到，一条也不算", 30, unread("market"))
        wait(9.seconds)
        calm()
        assertTrue(onScreen("新来的第 30 条"))
        assertEquals(0, unread("market"))
    }

    @Test fun 取的途中她说起话来_不跟着走_取到了照样停在线上() {
        repo.arrive("retry", 1)
        ui.waitForIdle()
        openSlowly(60.seconds, "retry", old = "新来的第 1 条")
        fun place() = texts("新来的第 1 条").first().positionInRoot.y
        val before = place()
        ui.runOnUiThread { runBlocking { repo.retry("retry") } }
        ui.waitUntil(10_000) { repo.live.value["retry"]?.text.orEmpty().length > 60 }
        ui.waitForIdle()
        assertEquals(before, place(), 1f)
        assertTrue("她还在说", repo.live.value.containsKey("retry"))
        answered("retry")
        wait(60.seconds)
        calm()
        line.assertIsDisplayed()
    }

    @Test fun 取的途中去了后台_在那里取到的_回来停在线上() {
        openSlowly(5.seconds)
        away { ui.mainClock.advanceTimeBy(6_000) }
        stopsAtLine()
    }

    @Test fun 看着的时候断了又连上_补来的不追() {
        readAll("market")
        for (slow in listOf(Duration.ZERO, 5.seconds, 30.seconds)) {
            repo.slow = slow
            repo.connect(false)
            ui.waitForIdle()
            repo.arrive("market", 40)
            repo.connect(true)
            wait(slow + 1.seconds)
            calm()
            assertEquals("取了 $slow", 40, unread("market"))
            assertTrue(jump)
            ui.onNodeWithContentDescription("到底部").performClick()
            calm()
            assertEquals(0, unread("market"))
        }
    }

    @Test fun 断了又连上_没有漏掉的_之后来的照旧追() {
        readAll("market")
        repo.connect(false)
        ui.waitForIdle()
        repo.connect(true)
        calm()
        repo.arrive("market", 5)
        calm()
        assertEquals(0, unread("market"))
        assertTrue(onScreen("新来的第 5 条"))
    }

    @Test fun 从后台回来_过了很久才取到的_也不算() {
        readAll("market")
        away { repo.connect(false) }
        repo.slow = 30.seconds
        repo.arrive("market", 40)
        repo.connect(true)
        wait(31.seconds)
        calm()
        staysPut(40)
    }

    @Test fun 在后台就连上了_回来时还在取_到了也不算() {
        readAll("market")
        repo.connect(false)
        ui.waitForIdle()
        repo.slow = 10.seconds
        away {
            repo.arrive("market", 40)
            repo.connect(true)
        }
        wait(11.seconds)
        calm()
        staysPut(40)
    }

    @Test fun 断着时打开_列表还是旧的_连上以后补来的不算() {
        readAll("market")
        leave()
        repo.connect(false)
        repo.slow = 15.seconds
        repo.arrive("market", 40)
        ui.waitForIdle()
        open("market")
        calm()
        repo.connect(true)
        wait(16.seconds)
        calm()
        staysPut(40)
    }

    @Test fun 看着时断了又连上_没取到就关掉_再打开停在线上() {
        readAll("market")
        repo.connect(false)
        ui.waitForIdle()
        repo.slow = 5.seconds
        repo.arrive("market", 30)
        repo.connect(true)
        wait(1.seconds)
        leave()
        open("market")
        wait(6.seconds)
        calm()
        stopsAtLine()
    }

    @Test fun 断开期间漏掉的超过一批_往前取得也慢_停在线上() {
        readAll("market")
        repo.connect(false)
        ui.waitForIdle()
        repo.arrive("market", 60, fresh = true)
        repo.slow = 5.seconds
        repo.connect(true)
        // 新的一批到了，第一条没看过的不在里面，还要往前取。这期间画着的是旧的，停在旧的最底下。
        wait(8.seconds)
        ui.onNodeWithText(last).assertIsDisplayed()
        wait(10.seconds)
        calm()
        stopsAtLine(of = 60)
    }
}
