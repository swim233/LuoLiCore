package dev.luoli.app.core

import android.Manifest.permission.ACCESS_BACKGROUND_LOCATION
import android.Manifest.permission.ACCESS_COARSE_LOCATION
import android.Manifest.permission.ACCESS_FINE_LOCATION
import android.os.Build
import android.os.ParcelFileDescriptor
import androidx.test.core.app.ActivityScenario
import androidx.test.platform.app.InstrumentationRegistry
import dev.luoli.app.MainActivity
import dev.luoli.data.Wake
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.BeforeClass
import org.junit.Test

/** 用户在系统里限制了 app 的后台运行，再放开。真的去限制，假的系统试不出来，所以不是模拟器就整组跳过 */
class KeeperTest {
    private val inst = InstrumentationRegistry.getInstrumentation()
    private val app = inst.targetContext.applicationContext as App

    private fun shell(command: String) = ParcelFileDescriptor.AutoCloseInputStream(inst.uiAutomation.executeShellCommand(command)).use { it.readBytes().decodeToString() }
    private fun limit(on: Boolean) = shell("cmd appops set ${app.packageName} RUN_ANY_IN_BACKGROUND ${if (on) "ignore" else "allow"}")

    // 都问系统，不问 app 自己
    private val record get() = shell("dumpsys activity services ${app.packageName}")
    private val front get() = "isForeground=true" in record
    private val starts get() = Regex("lastStartId=(\\d+)").find(record)?.groupValues?.get(1)?.toInt() ?: 0

    private fun until(what: String, check: () -> Boolean) {
        val end = System.nanoTime() + 10_000_000_000
        while (!check()) {
            if (System.nanoTime() > end) throw AssertionError("等不到：$what\n$record")
            Thread.sleep(100)
        }
    }

    /** 从外面叫醒一次，等它安定下来，返回起了几次 */
    private fun wake(): Int {
        val before = starts
        app.woken(Wake.ALARM)
        Thread.sleep(2_000)
        return starts - before
    }

    @Before fun start() {
        listOf(ACCESS_FINE_LOCATION, ACCESS_COARSE_LOCATION, ACCESS_BACKGROUND_LOCATION).forEach { inst.uiAutomation.grantRuntimePermission(app.packageName, it) }
        limit(false)
        ActivityScenario.launch(MainActivity::class.java).use {
            app.keeper.want(Why.LOCATION, true)
            until("起来") { front }
        }
    }

    @After fun restore() {
        limit(false)
        app.keeper.want(Why.LOCATION, false)
        until("停下") { "RunningService" !in record }
    }

    @Test fun 限制以后再放开_下一次被叫醒就恢复_限制着时不来回起() {
        assertEquals("好好的，不用再起", 0, wake())
        limit(true)
        until("被系统降下来") { !front }
        assertTrue("叫醒一次最多起一次", wake() <= 1)
        assertFalse(front)
        limit(false)
        wake()
        assertTrue(front)
        assertEquals("恢复以后也不用再起", 0, wake())
    }

    @Test fun 限制着时才起的_放开以后也能恢复() {
        app.keeper.want(Why.LOCATION, false)
        until("停下") { "RunningService" !in record }
        limit(true)
        app.keeper.want(Why.LOCATION, true)
        Thread.sleep(2_000)
        assertFalse(front)
        limit(false)
        wake()
        assertTrue(front)
    }

    companion object {
        @BeforeClass @JvmStatic fun onlyOnEmulator() = assumeTrue("不是模拟器，不跑", Build.HARDWARE == "ranchu")
    }
}
