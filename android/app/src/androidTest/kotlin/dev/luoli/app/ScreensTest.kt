package dev.luoli.app

import android.view.WindowInsets
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.assertContentDescriptionContains
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.click
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.StateRestorationTester
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipe
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.test.espresso.Espresso
import dev.luoli.data.Conversation
import dev.luoli.data.LuoliRepository
import dev.luoli.data.Phase
import kotlin.math.abs
import kotlinx.coroutines.flow.MutableStateFlow
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** 两屏之间来回、发一句 */
class ScreensTest : OnFakes() {
    @Test fun 点一行进对话_返回回到列表() {
        show()
        open("ride")
        ui.onNodeWithText("以下是新消息").assertIsDisplayed()
        ui.onNodeWithText("此会话仅可在 Telegram 中发言").assertIsDisplayed()
        leave()
        assertTrue(!shown("chat"))
        row("ride").assertIsDisplayed()
    }

    @Test fun 走到一半再点就从原地往回_位置不跳() {
        show()
        ui.mainClock.autoAdvance = false
        row("ride").performClick()
        ui.mainClock.advanceTimeByFrame()
        ui.mainClock.advanceTimeByFrame()
        val start = top("face")
        val going = List(8) { ui.mainClock.advanceTimeByFrame(); top("face") }
        assertTrue("头像在往标题栏走 $start $going", going.last() < start - 20)
        assertTrue("已经走得有速度了 $going", going[6] - going[7] > 4)

        ui.onNodeWithTag("chat").performTouchInput { click(center) }
        val turned = (listOf(top("face")) + List(60) { ui.mainClock.advanceTimeByFrame(); if (shown("face")) top("face") else Float.NaN }).takeWhile { !it.isNaN() }
        val steps = turned.zipWithNext { a, b -> b - a }
        val speed = going[6] - going[7]
        // 掉头后的第一帧还顺着原来的方向走一点，才说明速度接上了；从零起步的话第一帧就往回。
        assertTrue("没有一下跳开 $steps", steps.all { abs(it) < 1.5f * speed })
        assertTrue("带着原来的速度 $speed $steps", steps[0] < 0)
        assertTrue("回到行里 ${turned.last()}", abs(turned.last() - start) < 6)

        ui.mainClock.autoAdvance = true
        ui.waitForIdle()
        assertTrue(!shown("chat"))
    }

    @Test fun 发一句_输入框清空_她回完() {
        show()
        open("retry")
        write("在哪里改等待的时间")
        ui.onNodeWithText("在哪里改等待的时间").assertIsDisplayed()
        assertEquals("", ui.onNodeWithTag("draft").fetchSemanticsNode().config[SemanticsProperties.EditableText].text)
        ui.waitUntil(5_000) { repo.live.value.containsKey("retry") }
        answered("retry")
        ui.waitForIdle()
        ui.onNodeWithText("下午的两班遇上大风可能停航", substring = true).assertIsDisplayed()
        leave()
        row("retry").assertContentDescriptionContains("明天上午多云", substring = true)
    }

    @Test fun 新对话发出第一句后_名字换成标题_列表里多一行() {
        show()
        ui.onNodeWithContentDescription("新对话").performClick()
        ui.waitForIdle()
        ui.onNodeWithText("尚无消息").assertIsDisplayed()
        write("明天坐船要注意什么")
        ui.waitUntil(5_000) { repo.live.value.containsKey("new-1") }
        answered("new-1")
        ui.waitForIdle()
        ui.onNodeWithTag("name", useUnmergedTree = true).assertIsDisplayed()
        assertTrue(ui.onAllNodesWithText("明天的天气和船票").fetchSemanticsNodes().isNotEmpty())
        leave()
        row("new-1").assertIsDisplayed()
    }

    @Test fun 系统字号大时_列表里的字不被裁掉一截() {
        ui.setContent { CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, fontScale = 1.3f)) { LuoliApp(deps()) } }
        ui.waitForIdle()
        for (text in listOf("周末骑行", "那就定八点")) {
            val node = ui.onNode(hasAnyAncestor(hasTestTag("row:ride")) and hasText(text, substring = true), useUnmergedTree = true).fetchSemanticsNode()
            val laid = ArrayList<TextLayoutResult>().also { node.config[SemanticsActions.GetTextLayoutResult].action!!(it) }.single()
            assertTrue(text, !laid.didOverflowHeight)
        }
    }

    @Test fun 空的新对话_月牙停在标题栏和输入框的正中_键盘升起来也是() {
        show()
        ui.onNodeWithContentDescription("新对话").performClick()
        ui.waitForIdle()
        val status = ui.activity.window.decorView.rootWindowInsets.getInsets(WindowInsets.Type.statusBars()).top
        fun centered(whenever: String) {
            val text = ui.onNodeWithText("尚无消息").fetchSemanticsNode().boundsInRoot
            val from = status + dp(68f)
            val to = top("draft") - dp(4f)
            val top = text.top - dp(66f) // 月牙 52，和字隔 14
            assertTrue("$whenever：$top 在标题栏 $from 下面", top > from)
            assertEquals(whenever, (from + to) / 2, (top + text.bottom) / 2, dp(2f))
            assertTrue("$whenever：下面不碰输入框", text.bottom < to)
        }
        val low = top("draft")
        centered("键盘没有升起来")
        type("在")
        assertTrue("键盘升起来了，否则试不出东西", top("draft") < low - dp(100f))
        centered("键盘升起来")
    }

    @Test fun 空的新对话_剩下的地方太矮时_月牙也不压到标题栏下面() {
        // 分屏时就这么矮
        ui.setContent { Box(Modifier.fillMaxSize(), Alignment.BottomCenter) { Box(Modifier.height(520.dp)) { LuoliApp(deps()) } } }
        ui.waitForIdle()
        ui.onNodeWithContentDescription("新对话").performClick()
        type("在")
        val status = ui.activity.window.decorView.rootWindowInsets.getInsets(WindowInsets.Type.statusBars()).top
        val from = top("chat") + status + dp(68f)
        assertTrue("放不下，否则试不出东西", top("draft") - dp(4f) - from < dp(80f))
        val moon = ui.onNodeWithText("尚无消息").fetchSemanticsNode().positionInRoot.y - dp(66f)
        assertEquals("月牙贴着标题栏", from, moon, dp(2f))
    }

    @Test fun 出错写明原因_重试接着回() {
        show()
        open("retry")
        write("这一句会出错")
        ui.waitUntil(5_000) { repo.live.value["retry"]?.phase == Phase.FAILED }
        ui.waitForIdle()
        ui.onNodeWithText("模型服务响应超时", substring = true).assertIsDisplayed()
        ui.onNodeWithText("重试").performClick()
        ui.waitUntil(5_000) { repo.live.value["retry"]?.phase != Phase.FAILED }
        answered("retry")
        ui.waitForIdle()
        assertTrue(ui.onAllNodesWithText("重试").fetchSemanticsNodes().isEmpty())
    }

    @Test fun 长群停在第一条未读_往下看过的才算已读() {
        show()
        open("market")
        ui.waitUntil(5_000) { ui.onAllNodesWithText("以下是新消息").fetchSemanticsNodes().isNotEmpty() }
        ui.waitForIdle()
        ui.onNodeWithText("以下是新消息").assertIsDisplayed()
        val left = unread("market")
        assertTrue("只看过一屏，还剩 $left", left in 115..127)
        ui.onNodeWithContentDescription("到底部").performClick()
        ui.waitUntil(5_000) { unread("market") == 0 }
        ui.onNode(hasText("所以摊位费是交现金还是转账")).assertIsDisplayed()
    }

    @Test fun 展开思考_再点收起() {
        show()
        open("pocket")
        val step = ui.onNodeWithText("思考了 2 秒 · 在线搜索 · 创建任务")
        val place = step.fetchSemanticsNode().positionInRoot.y
        step.performClick()
        ui.mainClock.advanceTimeBy(1000)
        ui.waitForIdle()
        ui.onNodeWithText("先找附近的面馆，再建一个到民宿时触发的任务。").assertIsDisplayed()
        assertEquals("往下展开，点的这一行不动", place, step.fetchSemanticsNode().positionInRoot.y, 1f)
        step.performClick()
        ui.waitForIdle()
        assertTrue(ui.onAllNodesWithText("先找附近的面馆，再建一个到民宿时触发的任务。").fetchSemanticsNodes().isEmpty())
    }

    @Test fun 列表晚一点才到_也从点的那一行长出来() {
        val late = MutableStateFlow<List<Conversation>?>(null)
        show(object : LuoliRepository by repo { override val conversations = late })
        late.value = repo.conversations.value
        ui.waitForIdle()
        growsFrom("ride")
    }

    @Test fun 收回去还没停稳_点别的行就开那一个() {
        show()
        open("ride")
        ui.mainClock.autoAdvance = false
        back()
        ui.mainClock.advanceTimeBy(350)
        assertTrue("还没走完", shown("chat"))
        row("xiaoman").performClick()
        ui.mainClock.autoAdvance = true
        ui.waitForIdle()
        assertTrue(shown("chat"))
        ui.onNodeWithText("谢啦，帮大忙了").assertIsDisplayed()
    }

    @Test fun 收回去的途中滚列表_窗跟着那一行_收完正好接上() {
        show()
        swipeList(from = 700f, by = -50f, times = 5) // 先滚下去一截，两头都有得滚
        ui.waitForIdle()
        for ((from, by) in listOf(350f to -40f, 200f to 40f)) {
            leaving("bill")
            val start = place("bill")
            val off = ArrayList<Float>()
            swipeList(from, by, times = 4) { off += astray("bill") }
            val released = place("bill")
            assertTrue("手指拖动了 $start → $released", abs(released - start) > dp(80f))
            var last = Float.NaN
            while (shown("chat")) {
                off += astray("bill")
                last = top("face") - top("row:bill") - dp(11f)
                ui.mainClock.advanceTimeByFrame()
            }
            assertTrue("松手以后还在滚 $released → ${place("bill", 0f)}", abs(place("bill", 0f) - released) > dp(40f))
            assertTrue("往 $by 滚：一直跟着 $off", off.all { abs(it) < 2 })
            assertEquals("往 $by 滚：接上了", 0f, last, 1f)
            ui.mainClock.autoAdvance = true
            ui.waitForIdle()
        }
    }

    @Test fun 收回去的途中那一行滚到标题栏后面_窗不盖住标题栏_分类照样点得到() {
        show()
        val status = ui.activity.window.decorView.rootWindowInsets.getInsets(WindowInsets.Type.statusBars()).top
        fun header() = ui.onRoot().captureToImage().toPixelMap().let { all ->
            List((dp(94f) / 3).toInt() * (all.width / 3)) { i -> all[i % (all.width / 3) * 3, status + i / (all.width / 3) * 3].green }
        }
        val whole = header()
        leaving("ride")
        swipeList(from = 750f, by = -320f, times = 2) // 一帧就滚出屏幕，来不及一步步跟
        while (progress() > .04f) ui.mainClock.advanceTimeByFrame()
        assertTrue("还没收完", shown("chat"))
        val off = header().zip(whole).count { (a, b) -> abs(a - b) > .15f }
        assertTrue("标题栏差了 $off 个点，一共 ${whole.size}", off < whole.size / 200)
        assertTrue("头像藏在标题栏后面 ${top("face")}", top("face") + dp(48f) < status + dp(94f))
        tab("私聊").performClick()
        ui.mainClock.autoAdvance = true
        ui.waitForIdle()
        assertTrue(!shown("chat"))
        assertTrue(chosen("私聊"))
    }

    @Test fun 收回去的途中那一行挪到最上面_窗跟着挪_收完正好接上() {
        show()
        leaving("report")
        val start = place("report")
        ui.runOnUiThread { repo.arrive("report", 1) }
        val off = ArrayList<Float>()
        val faces = ArrayList<Float>()
        var last = Float.NaN
        while (shown("chat")) {
            ui.mainClock.advanceTimeByFrame()
            if (!shown("chat")) break
            off += astray("report")
            faces += top("face")
            last = top("face") - top("row:report") - dp(11f)
        }
        assertTrue("挪到上面去了 $start → ${place("report", 0f)}", place("report", 0f) < start - dp(300f))
        assertTrue("一直跟着 $off", off.all { abs(it) < 2 })
        assertTrue("没有一下跳开 $faces", faces.zipWithNext().all { (a, b) -> abs(b - a) < dp(60f) })
        assertEquals("接上了", 0f, last, 1f)
    }

    @Test fun 收回去的途中横着滑_窗快收好才换分类_都不点开手指下面的会话() {
        show()
        fun sideways(from: Float) {
            open("ride")
            ui.mainClock.autoAdvance = false
            back()
            do ui.mainClock.advanceTimeByFrame() while (progress() > from)
            assertTrue("还没收完", shown("chat"))
            ui.onRoot().performTouchInput { // 按在窗下面的一行上
                down(Offset(width * .8f, dp(700f)))
                repeat(5) { moveBy(Offset(-width * .12f, 0f)) }
                up()
            }
            ui.mainClock.autoAdvance = true
            ui.waitForIdle()
            assertTrue("从 $from 开始滑，没有点开会话", !shown("chat"))
        }
        sideways(from = .4f)
        assertTrue("窗还大，不换", chosen("全部"))
        sideways(from = .06f)
        assertTrue("快收好了，一下就换", chosen("群聊"))
        row("ride").assertIsDisplayed()
    }

    @Test fun 收回去的途中点了分类_等窗接上那一行再换() {
        show()
        tab("群聊").performClick()
        leaving("cat")
        tab("网页").performClick()
        val off = ArrayList<Float>()
        while (shown("chat")) {
            assertTrue("窗还没收回去就换了", chosen("群聊"))
            off += astray("cat")
            ui.mainClock.advanceTimeByFrame()
        }
        assertTrue("收回那一行 $off", off.all { abs(it) < 2 })
        ui.mainClock.autoAdvance = true
        ui.waitForIdle()
        assertTrue("换过去了", chosen("网页"))
        row("retry").assertIsDisplayed()
    }

    @Test fun 收回去的途中那一行没了_窗停在它最后的地方() {
        show()
        leaving("cat")
        ui.runOnUiThread { repo.drop("cat") }
        val last = place("cat") + dp(11f)
        var face = Float.NaN
        while (shown("chat")) {
            face = top("face")
            ui.mainClock.advanceTimeByFrame()
        }
        assertTrue("那一行没了", !shown("row:cat"))
        assertEquals(last, face, dp(4f))
    }

    @Test fun 很快地往右一甩就回列表() {
        show()
        open("ride")
        // 六十毫秒甩 88dp：手指一共没停几下，走得也不远，全靠速度。
        ui.onNodeWithTag("chat").performTouchInput {
            down(Offset(width * .4f, height * .4f))
            repeat(3) { moveBy(Offset(dp(88f) / 3, 0f), delayMillis = 20) }
            up()
        }
        ui.waitForIdle()
        assertTrue(!shown("chat"))
    }

    @Test fun 浮在列表上面的钮_边上一点也按得到() {
        show()
        // 点在正中往上 [up]dp 的地方。分类看得到的一半高 18dp，返回 22dp，都要多出去一点。
        fun touch(at: Offset, up: Float) {
            ui.onRoot().performTouchInput { click(Offset(at.x, at.y - dp(up))) }
            ui.waitForIdle()
        }
        touch(tab("私聊").fetchSemanticsNode().boundsInRoot.center, 22f)
        assertTrue(chosen("私聊"))
        open("xiaoman")
        touch(ui.onNodeWithContentDescription("返回").fetchSemanticsNode().boundsInRoot.center, 23.5f)
        assertTrue(!shown("chat"))
    }

    @Test fun 进程被收走再打开_还在那个会话和分类_草稿也在() {
        val tester = StateRestorationTester(ui)
        tester.setContent { LuoliApp(deps()) }
        ui.waitForIdle()
        tab("网页").performClick()
        open("retry")
        type("写了一半")
        // 在后台时又来了两条：没看过，回来要标在它们上面。
        ui.activityRule.scenario.moveToState(Lifecycle.State.STARTED)
        repo.arrive("retry", 2)
        tester.emulateSavedInstanceStateRestore()
        ui.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
        ui.waitForIdle()
        assertTrue(shown("chat"))
        ui.onNodeWithText("写了一半").assertIsDisplayed()
        assertTrue(ui.onAllNodesWithText("以下是新消息").fetchSemanticsNodes().isNotEmpty())
        leave()
        assertTrue(!shown("chat"))
        row("retry").assertIsDisplayed()
        assertTrue("还在原来的分类", chosen("网页"))
    }

    @Test fun 往上翻着时_她接着说也不往下带() {
        prepare(pace = 1.0)
        show()
        open("retry")
        write("在哪里改等待的时间")
        ui.waitUntil(20_000) { repo.live.value["retry"]?.text.orEmpty().length in 1..60 }
        // 电脑忙的时候滑一下要好几秒，先让她说得很慢，滑完再放快
        repo.pace = 20.0
        val place = { texts("在哪里改等待的时间").first().positionInRoot.y }
        val bottom = place()
        ui.onNodeWithTag("messages").performTouchInput { swipe(center, Offset(center.x, center.y + dp(100f)), 200) }
        ui.waitForIdle()
        val held = place()
        assertTrue("还在说", repo.live.value.containsKey("retry"))
        repo.pace = 1.0
        answered("retry")
        ui.waitForIdle()
        assertTrue("往下拉开了一截，没有又追回去：$bottom → ${place()}", place() > bottom + dp(30f))
        assertEquals(held, place(), 1f)
    }

    @Test fun 一屏放得下时往下拖一下_她的回复长出一屏照样跟着() {
        prepare(pace = 1.0)
        show()
        tab("网页").performClick()
        open("menu")
        write("再加一天")
        ui.waitUntil(20_000) { repo.live.value.containsKey("menu") }
        // 键盘升着时放不下，拖一下是真的翻动。收起来才是一屏放得下。
        Espresso.closeSoftKeyboard()
        var last = -1f
        ui.waitUntil(5_000) { Thread.sleep(150); top("draft").let { now -> (now == last && now > dp(600f)).also { last = now } } }
        val first = { texts("发我一份文件").last().positionInRoot.y }
        val still = first()
        ui.onNodeWithTag("messages").performTouchInput { swipe(center, Offset(center.x, center.y + dp(100f)), 200) }
        assertTrue("还没开口", repo.live.value.getValue("menu").text.isEmpty())
        assertEquals("拖了一下，内容不动", still, first(), 1f)
        answered("menu")
        ui.mainClock.advanceTimeBy(1000)
        ui.waitForIdle()
        assertTrue("长出了一屏", ui.onNodeWithTag("messages").fetchSemanticsNode().config[SemanticsProperties.VerticalScrollAxisRange].let { it.value() > 0f || it.maxValue() > it.value() })
        val end = texts("下午的两班遇上大风可能停航", substring = true).last()
        assertTrue("最后一行在输入框上面", end.positionInRoot.y + end.size.height <= top("draft"))
    }

    /** 打开一行再返回，走到窗让出了上下的列表、手指按得到的时候 */
    private fun leaving(id: String) {
        open(id)
        ui.mainClock.autoAdvance = false
        back()
        ui.mainClock.advanceTimeBy(250)
        assertTrue("还在收", shown("chat"))
    }

    /** 按在列表的 [from]（dp）上，每一帧拖 [by]，松手时还带着速度 */
    private fun swipeList(from: Float, by: Float, times: Int, each: () -> Unit = {}) {
        val list = ui.onNodeWithTag("list")
        list.performTouchInput { down(Offset(center.x, dp(from))) }
        repeat(times) {
            list.performTouchInput { moveBy(Offset(0f, dp(by))) }
            ui.mainClock.advanceTimeByFrame()
            each()
        }
        list.performTouchInput { up() }
    }

    /** 换屏走到几成：名字从行里的 80dp 走到标题栏的 102dp */
    private fun progress() = (ui.onNodeWithTag("name", useUnmergedTree = true).fetchSemanticsNode().positionInRoot.x / dp(1f) - 80f) / 22f

    /** 那一行此刻在哪。换屏时整个列表缩小了一点，还原成没有缩小时的 */
    private fun place(id: String, p: Float = progress()): Float {
        val middle = ui.onRoot().fetchSemanticsNode().size.height / 2f
        return middle + (top("row:$id") - middle) / (1f - .06f * p)
    }

    /** 窗里的头像离该在的地方多远。它在那一行和标题栏之间，走到几成就在几成的地方 */
    private fun astray(id: String): Float {
        val p = progress()
        val status = ui.activity.window.decorView.rootWindowInsets.getInsets(WindowInsets.Type.statusBars()).top
        val row = place(id, p) + dp(11f)
        return top("face") - (row + (status + dp(10f) - row) * p)
    }

    /** 点一行，头像的起点就在那一行里 */
    private fun growsFrom(id: String) {
        val from = row(id).fetchSemanticsNode().positionInRoot.y
        ui.mainClock.autoAdvance = false
        row(id).performClick()
        ui.mainClock.advanceTimeByFrame()
        ui.mainClock.advanceTimeByFrame()
        assertEquals("头像从那一行里出发", from + dp(11f), top("face"), dp(6f))
        ui.mainClock.autoAdvance = true
        ui.waitForIdle()
    }
}
