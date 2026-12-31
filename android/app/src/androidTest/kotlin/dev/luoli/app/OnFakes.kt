package dev.luoli.app

import android.view.WindowInsets
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.enableEdgeToEdge
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isSelectable
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.lifecycle.Lifecycle
import dev.luoli.app.core.Pictures
import dev.luoli.app.fake.FakeClock
import dev.luoli.app.fake.FakePermits
import dev.luoli.app.fake.FakePlaces
import dev.luoli.app.fake.FakeReports
import dev.luoli.app.fake.FakeRepository
import dev.luoli.data.LuoliRepository
import dev.luoli.data.Phase
import kotlin.time.Duration.Companion.hours
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import org.junit.After
import org.junit.Before
import org.junit.Rule

/** 假数据、走得比平时快的核心服务，和几样常用的动作 */
abstract class OnFakes {
    @get:Rule val ui = createAndroidComposeRule<ComponentActivity>()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    lateinit var repo: FakeRepository
    private val clock = FakeClock()
    lateinit var pictures: Pictures
    val reports = FakeReports()
    val places = FakePlaces()
    val permits = FakePermits()
    /** 开机到现在过了多久 */
    var up = 1.hours

    @Before fun prepare() {
        // 和真的 app 一样：键盘不推整个窗口。
        ui.runOnUiThread {
            ui.activity.enableEdgeToEdge()
            ui.activity.window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
        }
        prepare(pace = .1)
    }

    /** 走得慢一点，好赶在她说完以前做点什么 */
    fun prepare(pace: Double) {
        repo = FakeRepository(scope, clock, ui.activity.cacheDir, pace, quiet = true)
    }

    @After fun stop() = scope.cancel()

    fun deps(from: LuoliRepository? = repo) = AppDeps(from, Pictures(ui.activity, from).also { pictures = it }, "core.example", reports, places, permits, setOf("pocket"), clock) { up }
    fun show(from: LuoliRepository? = repo) {
        ui.setContent { LuoliApp(deps(from)) }
        ui.waitForIdle()
    }

    fun row(id: String) = ui.onNodeWithTag("row:$id")
    fun open(id: String) {
        row(id).performClick()
        ui.waitForIdle()
    }

    fun back() = ui.runOnUiThread { ui.activity.onBackPressedDispatcher.onBackPressed() }
    fun leave() {
        back()
        ui.waitForIdle()
    }

    fun shown(tag: String) = ui.onAllNodes(hasTestTag(tag), useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty()
    fun top(tag: String) = ui.onNodeWithTag(tag, useUnmergedTree = true).fetchSemanticsNode().positionInRoot.y
    fun unread(id: String) = repo.conversations.value!!.first { it.id == id }.unread
    fun texts(text: String, substring: Boolean = false) = ui.onAllNodesWithText(text, substring).fetchSemanticsNodes()
    /** 顶上的一个分类。对话里、行里也有写着同样字的 */
    fun tab(name: String) = ui.onNode(hasText(name) and isSelectable())
    fun chosen(name: String) = tab(name).fetchSemanticsNode().config.getOrNull(SemanticsProperties.Selected) == true
    fun dp(value: Float) = value * ui.density.density

    fun type(text: String) {
        ui.onNodeWithTag("draft").performTextInput(text)
        // 键盘是系统在动，Compose 不等它：等它出来、输入框停稳了再点，否则发送钮从手指底下移走，点击不算。
        ui.waitUntil(10_000) { ui.activity.window.decorView.rootWindowInsets.isVisible(WindowInsets.Type.ime()) }
        var last = -1f
        var still = 0
        ui.waitUntil(10_000) {
            Thread.sleep(50)
            val now = top("draft")
            still = if (now == last) still + 1 else 0
            last = now
            still >= 10
        }
    }

    fun write(text: String) {
        type(text)
        ui.onNodeWithContentDescription("发送").performClick()
    }

    fun answered(id: String) = ui.waitUntil(20_000) { repo.live.value[id].let { it == null || it.phase == Phase.FAILED } }

    // ---- 对话里 ----

    val line get() = ui.onNodeWithText("以下是新消息")

    /** 屏幕上「新来的第 N 条」里最大、最小的 N */
    fun arrived() = texts("新来的第", substring = true).map { it to Regex("第 (\\d+) 条").find(it.config.toString())!!.groupValues[1].toInt() }

    /** 等到不再动：键盘、滚动、取消息都停了 */
    fun calm() {
        repeat(2) {
            Thread.sleep(300)
            ui.waitForIdle()
            // 测试里协程的 delay 不跟着真的时间走，要自己拨。
            ui.mainClock.advanceTimeBy(300)
            ui.waitForIdle()
        }
    }

    val jump get() = ui.onAllNodesWithContentDescription("到底部").fetchSemanticsNodes().isNotEmpty()

    fun onScreen(text: String) = texts(text).any { it.positionInRoot.y + it.size.height <= ui.onNodeWithTag("chat").fetchSemanticsNode().size.height - dp(68f) && it.positionInRoot.y > 0 }

    fun readAll(id: String) {
        open(id)
        calm()
        if (jump) ui.onNodeWithContentDescription("到底部").performClick()
        ui.waitUntil(5_000) { unread(id) == 0 }
        calm()
    }

    fun away(meanwhile: () -> Unit) {
        val screen = ui.activityRule.scenario
        screen.moveToState(Lifecycle.State.CREATED)
        ui.runOnUiThread(meanwhile)
        // 停着的时候协程照样在跑，测试里要自己推一下。
        repeat(3) {
            Thread.sleep(100)
            ui.mainClock.advanceTimeByFrame()
        }
        screen.moveToState(Lifecycle.State.RESUMED)
        calm()
    }
}
