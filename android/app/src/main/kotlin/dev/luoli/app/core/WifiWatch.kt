package dev.luoli.app.core

import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.wifi.WifiInfo
import android.net.wifi.WifiManager
import android.os.Handler
import android.os.Looper
import kotlin.coroutines.resume
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.suspendCancellableCoroutine

/**
 * 连着哪几个 Wi-Fi。变了就叫一声 [onMoved]，都在主线程上。
 *
 * 读名称在系统那里算一次「使用位置」，状态栏的定位图标会亮一会儿。所以平时只听连上、断开，连上时才读一次名称。
 * 也不听信号之类的变化：亮屏时每 3 秒就有一次，会一直叫醒 app。名称不进日志
 */
internal class WifiWatch(private val manager: ConnectivityManager, private val onMoved: () -> Unit) {
    private val handler = Handler(Looper.getMainLooper())
    private val joined = LinkedHashMap<Network, String?>()
    private val reading = mutableSetOf<Network>()
    private var callback: ConnectivityManager.NetworkCallback? = null

    private val _names = MutableStateFlow<List<String?>?>(null)
    /** 名称，后连上的在后；没读到的为空。整个为空：没在看，或刚开始看、还不知道 */
    val names: StateFlow<List<String?>?> = _names.asStateFlow()

    /** 可以在任何线程上调。[again]：没读到名称的再读一次 */
    fun watch(on: Boolean, again: Boolean) {
        handler.post {
            if (on) start() else stop()
            if (on && again) joined.filterValues { it == null }.keys.toList().forEach(::read)
        }
    }

    private fun start() {
        if (callback != null) return
        callback = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                joined[network] = null
                tell()
                read(network)
            }

            override fun onLost(network: Network) {
                joined -= network
                tell()
            }
        }.also { manager.registerNetworkCallback(WIFI, it, handler) }
        // 一个都没连时系统什么也不说，等一会儿仍没有动静就当没连
        handler.postDelayed({ if (_names.value == null) tell() }, this, QUIET)
    }

    private fun stop() {
        callback?.let(manager::unregisterNetworkCallback) ?: return
        callback = null
        handler.removeCallbacksAndMessages(this)
        joined.clear()
        _names.value = null
    }

    private fun tell() {
        val now = joined.values.toList()
        if (now == _names.value) return
        _names.value = now
        onMoved()
    }

    private fun read(network: Network) {
        if (!reading.add(network)) return
        ask(network) { name ->
            reading -= network
            // 读的途中断开了的不算
            if (name != null && network in joined) {
                joined[network] = name
                tell()
            }
        }
    }

    /** 读一次此刻连着的 Wi-Fi 的名称，没连、读不到时为空 */
    suspend fun name(): String? = suspendCancellableCoroutine { waiting ->
        handler.post {
            val stop = ask(null) { if (waiting.isActive) waiting.resume(it) }
            waiting.invokeOnCancellation { handler.post(stop) }
        }
    }

    /** 问系统一次，[only] 不为空时只问这一个。在主线程上调。返回的是不问了 */
    private fun ask(only: Network?, done: (String?) -> Unit): () -> Unit {
        var open = true
        lateinit var callback: ConnectivityManager.NetworkCallback
        fun close(): Boolean {
            if (!open) return false
            open = false
            manager.unregisterNetworkCallback(callback)
            return true
        }
        callback = object : ConnectivityManager.NetworkCallback(FLAG_INCLUDE_LOCATION_INFO) {
            override fun onCapabilitiesChanged(network: Network, capabilities: NetworkCapabilities) {
                if ((only == null || network == only) && close()) done(nameOf(capabilities))
            }
        }
        manager.registerNetworkCallback(WIFI, callback, handler)
        handler.postDelayed({ if (close()) done(null) }, SILENT)
        return { close() }
    }

    private companion object {
        val QUIET = 5.seconds.inWholeMilliseconds
        val SILENT = 3.seconds.inWholeMilliseconds
        val WIFI: NetworkRequest = NetworkRequest.Builder().addTransportType(NetworkCapabilities.TRANSPORT_WIFI).build()

        /** 系统给的名称带着引号；没有权限、关了定位时给的是「未知」 */
        fun nameOf(capabilities: NetworkCapabilities): String? =
            (capabilities.transportInfo as? WifiInfo)?.ssid?.takeUnless { it == WifiManager.UNKNOWN_SSID }?.removeSurrounding("\"")?.ifEmpty { null }
    }
}
