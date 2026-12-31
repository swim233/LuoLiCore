package dev.luoli.app.core

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.location.LocationManager
import android.net.ConnectivityManager
import android.os.Handler
import android.os.Looper
import android.os.PatternMatcher
import dev.luoli.app.MainActivity
import dev.luoli.app.R
import dev.luoli.data.Wake
import java.util.EnumSet
import kotlin.time.Duration.Companion.minutes

/** 为什么要一直跑着。[type] 是系统要求说明的类型，清单里也要写 */
enum class Why(val type: Int) { LOCATION(ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION) }

/**
 * 管着后台的服务：有一样要它就跑着，都不要了就停。
 *
 * 服务此刻在不在前台每次都问系统，不自己记：系统会把它降到后台（用户在系统里限制了后台运行），不来通知；
 * 限制着的时候起它也不报错，只是不生效
 */
class Keeper(private val context: Context) {
    private val wanted = EnumSet.noneOf(Why::class.java)
    private val service = Intent(context, RunningService::class.java)
    private val notices = context.getSystemService(NotificationManager::class.java)
    /** 活着的服务，和它最后办到的是第几次「起」 */
    private var current: Service? = null
    private var last = 0
    /** 挂通知的时候不许发通知，挂了也看不见 */
    private var hidden = false

    @Synchronized
    fun want(why: Why, on: Boolean) {
        if (on) {
            // 只有刚要的时候起。一直要着、服务却不在前台的，由 [wake] 管
            if (wanted.add(why) && missing()) start()
        } else {
            wanted.remove(why)
            if (wanted.isEmpty()) stop()
        }
    }

    /**
     * 外面有动静时看一眼，每次最多起一次：该在前台却不在的，重新起；后来才许发通知的，系统不会补上，重新挂。
     * 好好地在前台的不动，用户自己划掉的通知就不会又冒出来。
     * 服务起来时自己叫的那一声不能走到这里：起了也不让在前台的时候，会来回起个不停
     */
    @Synchronized
    fun wake() {
        if (missing() || wanted.isNotEmpty() && hidden && notices.areNotificationsEnabled()) start()
    }

    private fun missing(): Boolean {
        val now = current?.foregroundServiceType ?: 0
        return wanted.any { now and it.type == 0 }
    }

    private fun start() {
        try {
            context.startForegroundService(service)
        } catch (_: RuntimeException) {
            // 系统这时不让起，等下一次被叫醒
        }
    }

    /** 说明是第几次「起」：后面又有人起了、服务还没办到的，系统就不停。那时停掉，整个 app 会崩。等办到时再停，见 [up] */
    private fun stop() {
        current?.stopSelf(last)
    }

    /** 系统自己把服务拉起来时，还不知道是为了什么，先照清单里的全算上 */
    @get:Synchronized
    val types: Int get() = if (wanted.isEmpty()) ServiceInfo.FOREGROUND_SERVICE_TYPE_MANIFEST else wanted.fold(0) { all, why -> all or why.type }

    /** 服务办到了第 [id] 次「起」，[again] 是系统自己拉起来的。返回 false：不要它了，已经叫它停 */
    @Synchronized
    fun up(service: Service, id: Int, again: Boolean): Boolean {
        current = service
        last = id
        hidden = !notices.areNotificationsEnabled()
        val stay = again || wanted.isNotEmpty()
        if (!stay) stop()
        return stay
    }

    @Synchronized
    fun down(service: Service) {
        if (current === service) current = null
    }
}

/** 让进程在后台一直活着的前台服务，挂着那条通知。要做的事不在这里，它只在有动静时叫一声 */
class RunningService : Service() {
    private val app get() = application as App
    private val handler = Handler(Looper.getMainLooper())
    private val manager by lazy { getSystemService(ConnectivityManager::class.java) }
    private val network by lazy { NetworkWatch(manager) { if (manager.activeNetwork != null) app.woken(Wake.NETWORK) } }
    private val location = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) = app.woken(Wake.LOCATION)
    }
    /** Google 服务的数据被清掉了，登记在它那里的围栏也就没了，它不会说 */
    private val google = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            app.reporter?.unfenced()
            app.woken(Wake.FENCE)
        }
    }

    override fun onCreate() {
        super.onCreate()
        registerReceiver(location, IntentFilter(LocationManager.MODE_CHANGED_ACTION), RECEIVER_NOT_EXPORTED)
        val cleared = IntentFilter(Intent.ACTION_PACKAGE_DATA_CLEARED).apply {
            addDataScheme("package")
            addDataSchemeSpecificPart("com.google.android.gms", PatternMatcher.PATTERN_LITERAL)
        }
        registerReceiver(google, cleared, RECEIVER_NOT_EXPORTED)
        network.watch()
        beat()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        try {
            startForeground(1, notification(), app.keeper.types)
        } catch (_: RuntimeException) {
            // 权限刚被收回，或者系统这时不让。留着，下一次被叫醒再试
        }
        val stay = app.keeper.up(this, startId, again = intent == null)
        app.woken(Wake.SERVICE)
        return if (stay) START_STICKY else START_NOT_STICKY
    }

    /** 手机睡着时它也停着，不会为它醒 */
    private fun beat() {
        handler.postDelayed({
            app.woken(Wake.BEAT)
            beat()
        }, BEAT.inWholeMilliseconds)
    }

    override fun onDestroy() {
        app.keeper.down(this)
        handler.removeCallbacksAndMessages(null)
        network.stop()
        unregisterReceiver(location)
        unregisterReceiver(google)
        super.onDestroy()
    }

    override fun onBind(intent: Intent?) = null

    private fun notification(): Notification {
        val channel = NotificationChannel(CHANNEL, "后台运行", NotificationManager.IMPORTANCE_LOW).apply { setShowBadge(false) }
        getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
        return Notification.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_running)
            .setContentTitle("洛璃正在后台运行")
            .setContentIntent(PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE))
            .setOngoing(true)
            .setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
            .build()
    }

    private companion object {
        const val CHANNEL = "running"
        val BEAT = 5.minutes
    }
}

/** 闹钟响了、开机、更新了 app。进程可能就是被它叫起来的 */
class WakeReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val pending = goAsync()
        (context.applicationContext as App).woken(if (intent.action == null) Wake.ALARM else Wake.BOOT, pending::finish)
    }
}
