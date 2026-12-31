package dev.luoli.app.fake

import android.app.Application
import android.content.Context
import android.os.SystemClock
import androidx.test.runner.AndroidJUnitRunner
import dev.luoli.app.AppDeps
import dev.luoli.app.core.App
import dev.luoli.app.core.Pictures
import kotlin.time.Duration
import kotlin.time.Duration.Companion.milliseconds
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob

/** 界面的用例都装着它跑：只有数据是假的，前后台、换网络、退出时清图照真的来 */
class FakeRunner : AndroidJUnitRunner() {
    override fun newApplication(loader: ClassLoader?, name: String?, context: Context?): Application =
        super.newApplication(loader, FakeApp::class.java.name, context)
}

class FakeApp : App() {
    override val deps by lazy {
        val clock = FakeClock()
        val repo = FakeRepository(CoroutineScope(SupervisorJob() + Dispatchers.Main), clock, cacheDir, quiet = true)
        AppDeps(repo, Pictures(this, repo), "core.example", FakeReports(), FakePlaces(), FakePermits(), setOf(POCKET), clock) { SystemClock.elapsedRealtime().milliseconds + skipped }
    }

    /** 当作又过了这么久 */
    var skipped = Duration.ZERO
}
