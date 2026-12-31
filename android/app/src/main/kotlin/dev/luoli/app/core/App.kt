package dev.luoli.app.core

import android.app.Application
import android.net.ConnectivityManager
import dev.luoli.app.AppDeps
import dev.luoli.app.BuildConfig
import dev.luoli.data.ConnectedRepository
import dev.luoli.data.HttpLuoliRepository
import dev.luoli.data.Reporter
import dev.luoli.data.Wake
import java.util.Base64
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

/** 数据比界面活得长，放在这里 */
open class App : Application() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    val keeper by lazy { Keeper(this) }

    /** 界面要的东西。用例里换成假的 */
    open val deps: AppDeps by lazy {
        // 地址和根证书构建时从 local.properties 拼进来，没有配时为空
        val root = BuildConfig.CORE_ROOT.takeIf { it.isNotEmpty() }?.let(Base64.getDecoder()::decode)
        val core = if (BuildConfig.CORE_URL.isEmpty()) null
        else HttpLuoliRepository(BuildConfig.CORE_URL, KeystoreCookies(this), scope, root, AndroidPhone(this, keeper) { done -> woken(Wake.WIFI, done) })
        AppDeps(core, Pictures(this, core), BuildConfig.CORE_URL.removePrefix("https://").removeSuffix("/"), core?.reporter, core?.reporter, SystemPermits(this))
    }

    private val backstage by lazy {
        (deps.repo as? ConnectedRepository)?.let { Backstage(it, deps.pictures, getSystemService(ConnectivityManager::class.java), deps.uptime) }
    }

    /** 位置上报。没有配置地址、用例里是假的数据时没有 */
    val reporter: Reporter? get() = (deps.repo as? HttpLuoliRepository)?.reporter

    /** 界面看得见、看不见了 */
    fun front(on: Boolean) {
        backstage?.front(on)
    }

    /** 被什么叫醒的，都看一眼服务还在不在前台、该不该上报。看完了调 [done]，这时该做的已经开始了 */
    fun woken(by: Wake, done: () -> Unit = {}) {
        if (by != Wake.SERVICE) keeper.wake()
        val reporter = reporter ?: return done()
        scope.launch {
            try {
                reporter.look(by)
            } finally {
                done()
            }
        }
    }
}
