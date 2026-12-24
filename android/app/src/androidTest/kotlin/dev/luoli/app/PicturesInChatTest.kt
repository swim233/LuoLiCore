package dev.luoli.app

import android.net.Uri
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.activity.result.ActivityResultRegistry
import androidx.activity.result.ActivityResultRegistryOwner
import androidx.activity.result.contract.ActivityResultContract
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.click
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onLast
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipe
import androidx.core.app.ActivityOptionsCompat
import androidx.test.platform.app.InstrumentationRegistry
import coil3.request.ImageRequest
import coil3.request.SuccessResult
import dev.luoli.app.core.CoreImage
import dev.luoli.data.ThreadItem
import java.io.File
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/** 选图、发图、没发成放回来；带着登录取图。系统的选图界面换成假的，直接给出选了哪几张 */
class PicturesInChatTest : OnFakes() {
    private var chosen = emptyList<Uri>()
    private val album = object : ActivityResultRegistryOwner {
        override val activityResultRegistry = object : ActivityResultRegistry() {
            override fun <I, O> onLaunch(requestCode: Int, contract: ActivityResultContract<I, O>, input: I, options: ActivityOptionsCompat?) {
                @Suppress("UNCHECKED_CAST")
                dispatchResult(requestCode, chosen as O)
            }
        }
    }

    @Before fun start() {
        ui.setContent { CompositionLocalProvider(LocalActivityResultRegistryOwner provides album) { LuoliApp(deps()) } }
        ui.waitForIdle()
        open("retry")
    }

    private fun file(name: String, bytes: ByteArray): Uri = Uri.fromFile(File(ui.activity.cacheDir, name).apply { writeBytes(bytes) })
    private val cat by lazy { file("cat", InstrumentationRegistry.getInstrumentation().context.assets.open("fake/pic_cat.webp").use { it.readBytes() }) }

    private fun pick(vararg uris: Uri) {
        chosen = uris.toList()
        ui.onNodeWithContentDescription("添加图片").performClick()
        ui.waitForIdle()
    }

    private fun waiting() = ui.onAllNodesWithContentDescription("移除图片").fetchSemanticsNodes().size
    private fun send() = ui.onNodeWithContentDescription("发送").performClick()
    private fun sent() = runBlocking { repo.thread("retry").first() }.messages.filterIsInstance<ThreadItem.Person>().last()

    @Test fun 选了先放着_能移除_只有图也能发() {
        pick(cat, cat, cat)
        ui.waitUntil(5_000) { waiting() == 3 }
        ui.onAllNodesWithContentDescription("移除图片").onFirst().performClick()
        ui.waitForIdle()
        assertEquals(2, waiting())
        ui.waitUntil(5_000) { ui.onAllNodesWithContentDescription("发送").fetchSemanticsNodes().isNotEmpty() }
        send()
        ui.waitUntil(5_000) { sent().images.size == 2 }
        assertEquals(0, waiting())
    }

    @Test fun 叉的四周都点得到_点图的别处不删_也不碰旁边那张() {
        pick(cat, cat)
        ui.waitUntil(5_000) { ui.onAllNodesWithContentDescription("发送").fetchSemanticsNodes().isNotEmpty() && waiting() == 2 }
        // 照第一张图的左上角算。托盘左边、上边各空 12dp，图 64dp，中间隔 8dp
        fun touch(x: Float, y: Float) {
            ui.onNodeWithTag("tray").performTouchInput { click(Offset(dp(12f + x), dp(12f + y))) }
            ui.waitForIdle()
        }
        for ((x, y) in listOf(32f to 32f, 10f to 10f, 20f to 50f, 54f to 50f, 74f to 16f)) {
            touch(x, y)
            assertEquals("点在 $x, $y", 2, waiting())
        }
        for ((x, y) in listOf(66f to 2f, 34f to 4f)) {
            touch(x, y)
            assertEquals("点在 $x, $y", 1, waiting())
            pick(cat)
            ui.waitUntil(5_000) { waiting() == 2 }
        }
    }

    @Test fun 图多了能横着滑_滑的时候不误删_新加的露出来() {
        pick(*Array(8) { cat })
        ui.waitUntil(5_000) { waiting() == 8 }
        ui.waitForIdle()
        fun crosses() = ui.onAllNodesWithContentDescription("移除图片").fetchSemanticsNodes().map { it.positionInRoot.x }
        val width = ui.onNodeWithTag("chat").fetchSemanticsNode().size.width
        assertTrue("新加的露着 ${crosses()}", crosses().last() + dp(40f) <= width)
        val before = crosses().first()
        // 从一个「×」上按下去往右滑
        ui.onAllNodesWithContentDescription("移除图片")[5].performTouchInput { swipe(center, Offset(center.x + dp(200f), center.y), 300) }
        ui.waitForIdle()
        assertEquals("没有误删", 8, waiting())
        assertTrue("滑动了 $before → ${crosses().first()}", crosses().first() > before + dp(100f))
        pick(cat)
        ui.waitUntil(5_000) { waiting() == 9 }
        ui.waitForIdle()
        assertTrue("新加的露着 ${crosses()}", crosses().last() + dp(40f) <= width)
    }

    @Test fun 没发成时字和图都放回来_直接再发就成() {
        pick(cat)
        repo.refuses = "图片上传失败"
        write("看这个")
        ui.waitUntil(5_000) { texts("发送失败：图片上传失败").isNotEmpty() }
        assertEquals(1, waiting())
        ui.onNodeWithText("看这个").assertIsDisplayed()
        repo.refuses = null
        send()
        ui.waitUntil(5_000) { sent().text == "看这个" }
        assertEquals(1, sent().images.size)
        assertEquals(0, waiting())
    }

    @Test fun 不能发的写明原因_别的照样留着_最多十张() {
        pick(file("bad", "不是图片".toByteArray()), cat)
        ui.waitUntil(5_000) { texts("图片无法读取").isNotEmpty() }
        assertEquals(1, waiting())
        pick(*Array(10) { cat })
        ui.waitUntil(5_000) { texts("一条消息最多 10 张图片").isNotEmpty() }
        assertEquals(10, waiting())
    }

    /** 待发的临时文件 */
    private fun files() = File(ui.activity.noBackupFilesDir, "picked").list()!!.size

    @Test fun 临时文件_移除就删_没发成时留着_发成就删() {
        pick(cat, cat, cat)
        ui.waitUntil(5_000) { ui.onAllNodesWithContentDescription("发送").fetchSemanticsNodes().isNotEmpty() }
        assertEquals(3, files())
        ui.onAllNodesWithContentDescription("移除图片").onFirst().performClick()
        ui.waitUntil(5_000) { files() == 2 }
        repo.refuses = "图片上传失败"
        send()
        ui.waitUntil(5_000) { waiting() == 2 }
        assertEquals(2, files())
        repo.refuses = null
        send()
        ui.waitUntil(5_000) { sent().images.size == 2 && files() == 0 }
        // 手上只剩小图了，大图去核心服务取
        val before = repo.fetched
        ui.onAllNodesWithContentDescription("查看大图").onLast().performClick()
        ui.waitUntil(5_000) { repo.fetched > before }
        val whole = ui.onNodeWithTag("whole", useUnmergedTree = true).fetchSemanticsNode().boundsInRoot
        assertTrue("长大到 $whole", whole.width > dp(300f))
    }

    @Test fun 新对话关掉_里面待发的图也删() {
        leave()
        ui.onNodeWithContentDescription("新对话").performClick()
        ui.waitForIdle()
        pick(cat, file("bad", "不是图片".toByteArray()))
        ui.waitUntil(5_000) { texts("图片无法读取").isNotEmpty() }
        assertEquals(1, files())
        leave()
        ui.waitUntil(5_000) { files() == 0 }
    }

    @Test fun 取过的图不再取_清掉以后重新取() = runBlocking {
        val images = pictures.loader
        pictures.forget()
        val image = ImageRequest.Builder(ui.activity).data(CoreImage("file:///android_asset/fake/pic_sea.webp")).build()
        val before = repo.fetched
        assertTrue(images.execute(image) is SuccessResult)
        images.memoryCache?.clear()
        assertTrue(images.execute(image) is SuccessResult)
        assertEquals("第二次从手机上读的", before + 1, repo.fetched)
        pictures.forget()
        assertTrue(images.execute(image) is SuccessResult)
        assertEquals(before + 2, repo.fetched)
    }
}
