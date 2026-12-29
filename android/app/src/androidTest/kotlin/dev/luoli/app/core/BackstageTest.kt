package dev.luoli.app.core

import android.graphics.Bitmap
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Build
import android.os.ParcelFileDescriptor
import android.os.SystemClock
import androidx.lifecycle.Lifecycle
import androidx.test.core.app.ActivityScenario
import androidx.test.platform.app.InstrumentationRegistry
import coil3.request.ImageRequest
import dev.luoli.app.MainActivity
import dev.luoli.app.fake.FakeApp
import dev.luoli.app.fake.FakeRepository
import dev.luoli.data.Link
import java.io.ByteArrayOutputStream
import java.io.File
import kotlin.time.Duration
import kotlin.time.Duration.Companion.hours
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.BeforeClass
import org.junit.Test

/**
 * 从真的 MainActivity 走到假的核心服务：前后台、换网络时怎么连，退出时清掉什么。
 * 真的开关网络：「没有网时系统什么也不报」这类事，假的网络试不出来。所以不是模拟器就整组跳过，不去动人家的手机
 */
class BackstageTest {
    private val inst = InstrumentationRegistry.getInstrumentation()
    private val app = inst.targetContext.applicationContext as FakeApp
    private val repo = app.deps.repo as FakeRepository
    private val manager = app.getSystemService(ConnectivityManager::class.java)
    private var screen: ActivityScenario<MainActivity>? = null

    private fun shell(command: String) = ParcelFileDescriptor.AutoCloseInputStream(inst.uiAutomation.executeShellCommand(command)).use { it.readBytes() }

    /** 两个都关，回来时只开 Wi-Fi。用飞行模式的话，两个会先后起来：第二个来时总会重连，看不出第一个来时有没有 */
    private fun offline() {
        shell("svc data disable")
        shell("svc wifi disable")
        until("断网", 30) { manager.activeNetwork == null }
    }

    private fun wifiBack() {
        shell("svc wifi enable")
        until("Wi-Fi 起来", 30) { manager.activeNetwork != null }
    }

    /** 两个都开着，走的是 Wi-Fi */
    private fun online() {
        shell("svc wifi enable")
        shell("svc data enable")
        until("网络恢复", 30) { manager.getNetworkCapabilities(manager.activeNetwork)?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) == true }
    }

    private fun until(what: String, seconds: Int = 10, check: () -> Boolean) {
        val end = System.nanoTime() + seconds * 1_000_000_000L
        while (!check()) {
            if (System.nanoTime() > end) throw AssertionError("等不到：$what，叫过 ${repo.calls}")
            Thread.sleep(20)
        }
    }

    private fun open() {
        repo.calls.clear()
        screen = ActivityScenario.launch(MainActivity::class.java)
        until("连") { "连" in repo.calls }
        Thread.sleep(500) // 系统报现在走的是哪个网络
        repo.calls.clear()
    }

    @Before fun start() {
        online()
        repo.link.value = Link.Online
    }

    @After fun restore() {
        online() // 最先还原，用例没过也一样
        screen?.close()
        Thread.sleep(5_500) // 等它断开，下一条重新开始看网络
        app.skipped = Duration.ZERO
        repo.midway = {}
        repo.link.value = Link.Online
    }

    // ---- 前后台 ----

    @Test fun 切走几秒不断开_过了五秒才断_回来就连() {
        open()
        val screen = screen!!
        // 电脑忙时切一下界面就要几秒。真的走开了多久要量，太久的不算，重来
        val quick = (1..5).any {
            repo.calls.clear()
            val at = SystemClock.elapsedRealtime()
            screen.moveToState(Lifecycle.State.CREATED)
            Thread.sleep(2_000)
            val meanwhile = repo.calls.toList()
            screen.moveToState(Lifecycle.State.RESUMED)
            (SystemClock.elapsedRealtime() - at < 4_500).also { if (it) assertEquals("才走开两秒", emptyList<String>(), meanwhile) }
        }
        assertTrue("电脑太忙，试不出来", quick)
        Thread.sleep(4_000)
        assertEquals("回来以后也不会再断", listOf("连"), repo.calls.toList())
        screen.moveToState(Lifecycle.State.CREATED)
        until("断") { repo.calls.lastOrNull() == "断" }
        screen.moveToState(Lifecycle.State.RESUMED)
        until("连") { repo.calls.lastOrNull() == "连" }
    }

    /** 在后台时进程被冻住，等着断开的那几秒没有走完 */
    @Test fun 离开很久再回来_换新的连接() {
        open()
        screen!!.moveToState(Lifecycle.State.CREATED)
        app.skipped = 1.hours
        screen!!.moveToState(Lifecycle.State.RESUMED)
        assertEquals(listOf("断", "连"), repo.calls.takeLast(2))
    }

    // ---- 网络 ----

    @Test fun 没有网时打开_有了网马上重连() {
        offline()
        open()
        Thread.sleep(1_000)
        assertEquals(emptyList<String>(), repo.calls.toList())
        wifiBack()
        until("重连", 2) { "重连" in repo.calls }
    }

    @Test fun 后台时断了网_回来以后有了网马上重连() {
        open()
        screen!!.moveToState(Lifecycle.State.CREATED)
        until("断") { repo.calls.lastOrNull() == "断" }
        offline()
        screen!!.moveToState(Lifecycle.State.RESUMED)
        Thread.sleep(500)
        repo.calls.clear()
        wifiBack()
        until("重连", 2) { "重连" in repo.calls }
    }

    @Test fun 看着时换了网络马上重连_没换不多连_到后台就不看了() {
        open()
        Thread.sleep(1_000)
        assertEquals("一直是同一个网络", emptyList<String>(), repo.calls.toList())
        val wifi = manager.activeNetwork
        shell("svc wifi disable")
        until("从 Wi-Fi 换到流量", 30) { manager.activeNetwork.let { it != null && it != wifi } }
        until("重连", 2) { "重连" in repo.calls }
        screen!!.moveToState(Lifecycle.State.CREATED)
        until("断") { repo.calls.lastOrNull() == "断" }
        repo.calls.clear()
        val mobile = manager.activeNetwork
        shell("svc wifi enable")
        until("换回 Wi-Fi", 30) { manager.activeNetwork.let { it != null && it != mobile } }
        Thread.sleep(1_000)
        assertEquals(emptyList<String>(), repo.calls.toList())
    }

    // ---- 退出时清图 ----

    private val cached get() = File(app.cacheDir, "images").listFiles().orEmpty().filter { it.name != "journal" }.map { it.name }
    private val files get() = File(app.noBackupFilesDir, "picked").listFiles().orEmpty().toList()
    private val memory get() = app.deps.images.memoryCache!!.size
    private fun fetch(name: String) = ImageRequest.Builder(app).data(CoreImage("file:///android_asset/fake/$name")).build()
    private fun photo() = Uri.fromFile(File(app.cacheDir, "cat").apply { writeBytes(inst.context.assets.open("fake/pic_cat.webp").use { it.readBytes() }) })

    @Test fun 没有登录了_取过的图和待发的图都清掉() = runBlocking {
        open()
        app.deps.images.execute(fetch("pic_sea.webp"))
        assertTrue(app.deps.pictures.pick(photo()) is Picked.Ready)
        assertTrue("有东西可清：$cached $files $memory", cached.isNotEmpty() && files.size == 1 && memory > 0)
        repo.link.value = Link.SignedOut()
        until("清掉") { cached.isEmpty() && files.isEmpty() && memory == 0L }
    }

    /** 图到了一半时退出、清完了，剩下的一半才到 */
    @Test fun 正在取时退出_取完了也不留下() = runBlocking {
        open()
        app.deps.pictures.forget() // 前面的用例取过的还在硬盘上，那样不用去取，也就没有「取到一半」
        app.deps.images.execute(fetch("pic_sea.webp"))
        var halfway = false
        repo.midway = {
            halfway = true
            repo.link.value = Link.SignedOut()
            until("清掉以前的") { memory == 0L }
            delay(300)
        }
        app.deps.images.execute(fetch("pic_cat.webp"))
        assertTrue("取到过一半", halfway)
        assertEquals("内存里", 0L, memory)
        assertEquals("硬盘上", emptyList<String>(), cached)
    }

    @Test fun 正在收下选来的图时退出_临时文件不留下() = runBlocking {
        open()
        // 垫到 18 MB，找结尾要一会儿，趁这时候退出
        val small = ByteArrayOutputStream().also { Bitmap.createBitmap(400, 300, Bitmap.Config.ARGB_8888).compress(Bitmap.CompressFormat.JPEG, 90, it) }.toByteArray()
        val large = File(app.cacheDir, "large").apply { writeBytes(small.copyOf(small.size - 2) + ByteArray(18 * 1024 * 1024) + byteArrayOf(-1, 0xD9.toByte())) }
        var during = 0
        // 退出在哪一刻都要干净：刚抄完、解小图时、找结尾时、写的时候
        for (wait in 0L..400L step 40) {
            val picking = async(Dispatchers.Default) { app.deps.pictures.pick(Uri.fromFile(large)) }
            until("抄完") { files.any { it.length() == large.length() } || picking.isCompleted }
            delay(wait)
            if (picking.isActive) during++
            app.deps.pictures.forget()
            picking.await()
            assertEquals("抄完以后 $wait 毫秒退出", emptyList<String>(), files.map { it.name })
        }
        large.delete()
        assertTrue("有几次赶在做完以前，否则试不出东西：$during", during >= 3)
    }

    @Test fun 上次剩下的临时文件_打开时清掉() {
        val left = File(app.noBackupFilesDir, "picked/left").apply { writeText("上次的") }
        Pictures(app, null)
        assertTrue(!left.exists())
    }

    companion object {
        @BeforeClass @JvmStatic fun onlyOnEmulator() = assumeTrue("不是模拟器，不跑", Build.HARDWARE == "ranchu")
    }
}
