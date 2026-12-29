package dev.luoli.app.core

import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Handler
import android.os.Looper
import dev.luoli.data.ConnectedRepository
import dev.luoli.data.Link
import kotlin.time.Duration
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** 界面背后的事：只在看得见时连着核心服务，换了网络马上重连，没有登录了就把手机上的图清掉 */
class Backstage(private val repo: ConnectedRepository, pictures: Pictures, manager: ConnectivityManager, private val uptime: () -> Duration) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val network = NetworkWatch(manager, repo::reconnect)
    private var leaving: Job? = null
    private var leftAt = Duration.ZERO

    init {
        scope.launch { repo.link.collect { if (it is Link.SignedOut) pictures.forget() } }
    }

    /** 界面看得见、看不见了。短暂切走几秒不断开 */
    fun front(on: Boolean) {
        leaving?.cancel()
        if (on) {
            // 在后台时进程会被系统冻住，下面等着断开的那几秒可能没走完。离开久了，旧的连接多半已经不通，自己却不知道
            if (uptime() - leftAt > STAY) repo.disconnect()
            repo.connect()
            network.watch()
        } else {
            leftAt = uptime()
            leaving = scope.launch {
                delay(STAY)
                network.stop()
                repo.disconnect()
            }
        }
    }

    private companion object {
        val STAY = 5.seconds
    }
}

/** 换了网络、断了网又有了，都叫一声 [onMoved]：旧的连接还像活着，要等心跳超时才知道不通；断着的也不必等到下一次重试 */
internal class NetworkWatch(private val manager: ConnectivityManager, private val onMoved: () -> Unit) : ConnectivityManager.NetworkCallback() {
    private var watching = false
    /** 此刻走的是哪个网络。刚开始看、系统还没报时为空 */
    private var now: Any? = null

    fun watch() {
        if (watching) return
        watching = true
        manager.registerDefaultNetworkCallback(this, Handler(Looper.getMainLooper()))
        // 有网时系统马上来报一次，没有网时什么也不报，要自己问。先登记再问，这中间才来的网不会漏掉
        now = NONE.takeIf { manager.activeNetwork == null }
    }

    fun stop() {
        if (!watching) return
        watching = false
        manager.unregisterNetworkCallback(this)
    }

    // 开着 VPN（Tailscale）时，底下从 Wi-Fi 换成流量，network 还是同一个，要看它走的是哪几种
    override fun onCapabilitiesChanged(network: Network, capabilities: NetworkCapabilities) = moved(network to KINDS.filter(capabilities::hasTransport))

    override fun onLost(network: Network) = moved(NONE)

    private fun moved(to: Any) {
        val before = now
        now = to
        if (before != null && before != to) onMoved()
    }

    private companion object {
        const val NONE = "没有网络"
        val KINDS = listOf(NetworkCapabilities.TRANSPORT_WIFI, NetworkCapabilities.TRANSPORT_CELLULAR, NetworkCapabilities.TRANSPORT_ETHERNET)
    }
}
