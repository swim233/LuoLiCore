package dev.luoli.app

import android.graphics.Color
import android.os.ParcelFileDescriptor
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.unit.dp
import androidx.test.core.app.ActivityScenario
import androidx.test.platform.app.InstrumentationRegistry
import dev.luoli.app.markdown.MarkdownView
import dev.luoli.app.ui.Ink
import dev.luoli.app.ui.LuoliTheme
import kotlin.math.abs
import org.junit.After
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/**
 * 手机关了动画时，逐字的字一到就全露出来。不用 Compose 的测试框架：它让协程赶在画之前跑完，
 * 「画过以后没有重画」这种毛病在它那里出不来。这里真的关掉系统的动画，截屏来比。
 */
class FadeTest {
    private val tools = InstrumentationRegistry.getInstrumentation()
    private var before = "1"

    private fun shell(command: String) =
        ParcelFileDescriptor.AutoCloseInputStream(tools.uiAutomation.executeShellCommand(command)).use { it.readBytes().decodeToString().trim() }

    @Before fun still() {
        before = shell("settings get global animator_duration_scale").takeIf { it != "null" } ?: "1"
        shell("settings put global animator_duration_scale 0")
    }

    @After fun restore() {
        shell("settings put global animator_duration_scale $before")
    }

    @Test fun 逐字的字一到就全露出来() {
        var text by mutableStateOf("先这")
        val places = HashMap<Boolean, Rect>()
        ActivityScenario.launch(ComponentActivity::class.java).use { screen ->
            screen.onActivity { activity ->
                activity.setContent {
                    LuoliTheme {
                        Column(Modifier.fillMaxSize().background(Ink.page).padding(top = 120.dp)) {
                            for (live in listOf(true, false)) Box(Modifier.onGloballyPositioned { places[live] = it.boundsInWindow() }) { MarkdownView(text, live) }
                        }
                    }
                }
            }
            for (next in listOf("先这样", "先这样，里面", "先这样，里面一共三张票")) {
                Thread.sleep(500)
                screen.onActivity { text = next }
                Thread.sleep(500)
                val shot = tools.uiAutomation.takeScreenshot()
                val live = places.getValue(true)
                val whole = places.getValue(false)
                var off = 0
                var ink = 0
                for (x in 0 until live.width.toInt()) for (y in 0 until live.height.toInt()) {
                    val a = Color.green(shot.getPixel(live.left.toInt() + x, live.top.toInt() + y))
                    val b = Color.green(shot.getPixel(whole.left.toInt() + x, whole.top.toInt() + y))
                    if (abs(a - b) > 25) off++
                    if (b > 128) ink++
                }
                assertTrue("截到了字", ink > 100)
                assertTrue("$next：差了 $off 个像素", off == 0)
            }
        }
    }
}
