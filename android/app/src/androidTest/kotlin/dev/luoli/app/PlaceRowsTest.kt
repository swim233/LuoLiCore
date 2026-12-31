package dev.luoli.app

import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsOff
import androidx.compose.ui.test.assertIsOn
import androidx.compose.ui.test.click
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeRight
import androidx.compose.ui.unit.dp
import dev.luoli.data.Place
import dev.luoli.data.Trouble
import kotlinx.coroutines.CompletableDeferred
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** 设置里「标记的地点」那一页 */
class PlaceRowsTest : OnFakes() {
    private val home = Place("1", "家", listOf("Tree-5G"))
    private val work = Place("2", "公司", emptyList())
    private val save get() = ui.onNode(hasText("保存") and hasAnyAncestor(hasTestTag("place")))
    private fun wifi(name: String) = ui.onNodeWithContentDescription("使用 Wi-Fi「$name」判断进出")
    private fun name(text: String) = ui.onNodeWithTag("name").performTextReplacement(text)

    private fun press(text: String, within: String? = null) {
        ui.onNode(if (within == null) hasText(text) else hasText(text) and hasAnyAncestor(hasTestTag(within))).performClick()
        ui.waitForIdle()
    }

    /** 框里写着这句。键盘还在升，这时在测试线程上读位置会读错，assertIsDisplayed 偶尔就不过，所以只看在不在 */
    private fun says(text: String) = assertEquals(text, 1, texts(text).size)

    /** 打开了那一页 */
    private fun page(on: Boolean = true, vararg all: Place) {
        reports.on.value = on
        places.places.value = all.toList()
        show()
        ui.onNodeWithContentDescription("设置").performClick()
        ui.waitForIdle()
        press("标记的地点")
    }

    @Test fun 从右边滑进来_返回和右滑都只回到设置_半路点一下往回走() {
        page()
        ui.onNodeWithText("尚未标记地点").assertIsDisplayed()
        leave()
        assertTrue("还在设置里", !shown("places") && shown("settings"))
        press("标记的地点")
        ui.onNodeWithTag("places").performTouchInput { swipeRight(durationMillis = 200) }
        ui.waitForIdle()
        assertTrue(!shown("places") && shown("settings"))
        assertEquals("每次打开都重新取", 2, places.refreshed)

        fun left() = ui.onNodeWithTag("places").fetchSemanticsNode().positionInRoot.x
        ui.mainClock.autoAdvance = false
        ui.onNodeWithText("标记的地点").performClick()
        repeat(2) { ui.mainClock.advanceTimeByFrame() }
        val going = List(7) { ui.mainClock.advanceTimeByFrame(); left() }
        assertTrue("正往左走 $going", going.last() < going.first() - 20 && going.last() > 20)
        ui.onNodeWithTag("places").performTouchInput { click(center) }
        val turned = ArrayList<Float>()
        while (shown("places") && turned.size < 90) {
            turned += left()
            ui.mainClock.advanceTimeByFrame()
        }
        val speed = going[5] - going[6]
        assertTrue("没有一下跳开 $speed $turned", (listOf(going.last()) + turned).zipWithNext { a, b -> b - a }.all { kotlin.math.abs(it) < 1.5f * speed + 1 })
        ui.mainClock.autoAdvance = true
        ui.waitForIdle()
        assertTrue("回到设置", !shown("places") && shown("settings"))
        leave()
        assertTrue(!shown("settings"))
    }

    @Test fun 边取位置边起名字_都有了才能保存_保存的途中不能再点() {
        places.joined = "Tree-5G"
        places.found = CompletableDeferred()
        page()
        press("标记当前位置")
        says("正在获取位置…")
        name("  学校 ")
        save.assertIsNotEnabled()
        places.found.complete(12.0)
        ui.waitForIdle()
        assertTrue(texts("正在获取位置…").isEmpty())
        name("   ")
        save.assertIsNotEnabled()
        name("  学校 ")
        wifi("Tree-5G").assertIsOn().assertHeightIsAtLeast(48.dp)
        places.gate = CompletableDeferred()
        press("保存")
        ui.onNodeWithContentDescription("保存").assertIsNotEnabled()
        places.gate.complete(Unit)
        ui.waitForIdle()
        assertTrue("框关掉", !shown("place"))
        assertEquals(listOf("学校" to listOf("Tree-5G")), places.places.value!!.map { it.name to it.wifi })
        ui.onNodeWithText("学校").assertIsDisplayed()
    }

    @Test fun 取的途中关掉框就停掉_没取到_不够准的可以重新取() {
        places.found = CompletableDeferred()
        page()
        press("标记当前位置")
        press("取消")
        assertEquals("停掉了", 1, places.stopped)

        places.found = CompletableDeferred(null as Double?)
        press("标记当前位置")
        name("学校")
        says("无法获取当前位置")
        save.assertIsNotEnabled()
        assertTrue("没连 Wi-Fi 就没有那一行", texts("多处同名", substring = true).isEmpty())
        places.found = CompletableDeferred(80.0)
        press("重新获取")
        says("位置精度较低，建议到窗边重新获取")
        save.assertIsEnabled()
        places.found = CompletableDeferred(null as Double?)
        press("重新获取")
        says("位置精度较低，建议到窗边重新获取")
        save.assertIsEnabled()
        places.found = CompletableDeferred(20.0)
        press("重新获取")
        assertTrue(texts("重新获取").isEmpty())
    }

    @Test fun 没保存成的写明为什么_改了名称就去掉() {
        page(true, home)
        press("标记当前位置")
        name("家")
        for ((trouble, said) in listOf(
            Trouble.DUPLICATE to "已有同名的地点", Trouble.FULL to "标记的地点已达上限（100 个）", Trouble.OFFLINE to "无法连接核心服务", Trouble.OTHER to "保存失败",
        )) {
            places.trouble = trouble
            press("保存")
            says(said)
        }
        name("学校")
        assertTrue(texts("保存失败").isEmpty())
        save.assertIsEnabled()
    }

    @Test fun 编辑_正连着的另一个_WiFi_列出来由人打开_没改动的不去问核心服务() {
        places.joined = "Tree"
        page(true, home, work)
        press("家")
        wifi("Tree-5G").assertIsOn()
        wifi("Tree").assertIsOff().performClick()
        ui.waitForIdle()
        name("老家")
        press("保存")
        assertEquals(listOf("老家" to listOf("Tree-5G", "Tree"), "公司" to emptyList()), places.places.value!!.map { it.name to it.wifi })
        places.trouble = Trouble.OFFLINE
        press("公司")
        press("保存")
        assertTrue("没改就直接关掉", !shown("place"))
    }

    @Test fun 删除先问_取消回到编辑_没删成写明() {
        page(true, home, work)
        press("家")
        press("删除此地点")
        ui.onNodeWithText("删除「家」？").assertIsDisplayed()
        press("取消", within = "ask")
        assertTrue(shown("place"))
        press("删除此地点")
        places.trouble = Trouble.OTHER
        press("删除", within = "ask")
        ui.onNodeWithText("删除失败").assertIsDisplayed()
        places.trouble = null
        press("删除", within = "ask")
        assertTrue(!shown("ask") && !shown("place"))
        assertEquals(listOf("公司"), places.places.value!!.map { it.name })
    }

    @Test fun 位置上报关着时不能标记_已有的照样能改() {
        page(false, home)
        ui.onNodeWithText("须先开启位置上报").assertIsDisplayed()
        ui.onNodeWithText("标记当前位置").performClick()
        ui.waitForIdle()
        assertTrue(!shown("place") && places.asked == 0)
        press("家")
        assertTrue(shown("place"))
    }

    @Test fun 连不上时照手机上存着的显示_一个都没存过的写明_很多时能滚到底() {
        places.trouble = Trouble.OFFLINE
        page(true, *Array(100) { Place("$it", "地点 $it", emptyList()) })
        ui.onNodeWithText("地点 99").performScrollTo().assertIsDisplayed()
        ui.runOnUiThread { places.places.value = null }
        ui.waitForIdle()
        ui.onNodeWithText("无法连接核心服务").assertIsDisplayed()
    }
}
