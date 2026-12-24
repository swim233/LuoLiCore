package dev.luoli.app

import android.app.Application
import android.content.Intent
import android.graphics.Color
import android.os.Bundle
import android.view.WindowInsets
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import dev.luoli.app.dev.nudge
import dev.luoli.app.dev.stageOf
import dev.luoli.app.fake.FakeClock
import dev.luoli.app.fake.FakeRepository
import dev.luoli.app.fake.POCKET
import dev.luoli.data.Link
import dev.luoli.data.LocalImage
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob

/** 数据比界面活得长，放在这里。现在接的是假的 */
class App : Application() {
    var quiet = false
    var offline = false
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    val deps by lazy {
        val clock = FakeClock()
        AppDeps(
            FakeRepository(scope, clock, cacheDir, quiet = quiet).also { if (offline) it.link.value = Link.Offline(clock.now()) }, pinned = setOf(POCKET), clock,
            pickImage = { LocalImage(assets.open("fake/pic_cat.webp").use { it.readBytes() }, "image/webp") },
        )
    }

    fun nudge(intent: Intent) = (deps.repo as FakeRepository).nudge(intent, scope)
}

class MainActivity : ComponentActivity() {
    private var stage by mutableStateOf(Stage())

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge(SystemBarStyle.dark(Color.TRANSPARENT), SystemBarStyle.dark(Color.TRANSPARENT))
        val app = application as App
        if (BuildConfig.DEBUG) {
            app.quiet = intent.getBooleanExtra("quiet", false)
            app.offline = intent.getBooleanExtra("offline", false)
        }
        read(intent, again = savedInstanceState != null)
        setContent { LuoliApp(app.deps, stage) }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        read(intent)
    }

    private fun read(intent: Intent, again: Boolean = false) {
        if (!BuildConfig.DEBUG) return
        stage = stageOf(intent)
        if (!again) (application as App).nudge(intent)
        // 窗口接上以后才藏得掉。
        if (stage.statusBar != null) window.decorView.post { window.insetsController?.hide(WindowInsets.Type.systemBars()) }
    }
}
