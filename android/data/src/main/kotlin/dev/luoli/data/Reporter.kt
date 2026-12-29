package dev.luoli.data

import java.io.File
import java.util.UUID
import kotlin.time.Duration
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.minutes
import kotlin.time.Instant
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withTimeoutOrNull

/** 上报位置要用到手机的地方，由 app 来做。都可能在任何线程上被调到，都不抛错 */
interface Phone {
    /** 存开关、待发的点。不进备份 */
    val folder: File
    /** 调数的记录写在哪，没有就不记 */
    val diary: File?
    /** 一分钟多长。只有调试版能调短，好在模拟器上试 */
    val minute: Duration

    fun now(): Stamp
    /** 开机以来处理器醒着多久 */
    fun awake(): Duration
    /** 位置权限够不够在后台取：始终允许，而且是精确的 */
    fun allowed(): Boolean
    /** 系统的定位开着没有 */
    fun locatable(): Boolean

    /** 取一次新的位置，不要缓存的；取不到为空。[quick]：她正等着，不为精度多等。取消了就不再取 */
    suspend fun locate(quick: Boolean): Fix?

    /** 让后台的服务跑着，开机以来的时钟走到 [at] 时调 [Reporter.look]。每次都会再调一遍 */
    fun keep(at: Duration)
    /** 服务和闹钟都停掉 */
    fun rest()
    /** 关掉它以前不让手机睡着 */
    fun hold(): AutoCloseable
}

/** 取到的位置。[age] 是取得以后过了多久。不是 data class：坐标不能经 toString 跑进日志 */
class Fix(val latitude: Double, val longitude: Double, val accuracy: Double, val age: Duration) {
    internal val sound get() = latitude in -90.0..90.0 && longitude in -180.0..180.0 && accuracy in 0.0..1e7
}

/** 被什么叫醒的。LOCATION 是系统的定位开关变了，BEAT 是服务每隔几分钟来看一次 */
enum class Wake { ALARM, BOOT, SERVICE, NETWORK, LOCATION, OPEN, SWITCH, LOGIN, INTERVAL, BEAT }

/** 一批最多几个点 */
private const val batchSize = 500
/** 取得的时间比现在晚这么多的，核心服务整批都不收：手机的钟快过 */
private val AHEAD = 5.minutes

/**
 * 定时上报位置。什么时候报、存着的怎么发都在这里，和界面用同一个 [server]。
 *
 * - 被什么叫醒都调一次 [look]：该报就报，约好下一次。
 * - 正在做的（取位置、发送、问间隔）都在 [works] 里。关掉、清空、没有登录了时在 [lock] 里连它一起停掉；它们要存什么，
 *   也在锁里先看自己停了没有。所以停掉以后，正在取、正在发的不会再存回来。
 */
class Reporter internal constructor(
    private val server: Server,
    private val phone: Phone,
    private val scope: CoroutineScope,
    private val timing: Timing,
    /** 等登录读出来：进程可能是闹钟、开机叫起来的 */
    private val ready: suspend () -> Unit,
    /** [able] 可能变了 */
    private val onChange: () -> Unit,
) : Reports {
    // ---- 下面这些只在 lock 里读写 ----

    private val lock = Any()
    private val ledger = Ledger(phone.folder)
    private val diary = Diary(phone.diary, File(phone.folder, "pulse"))
    private var works = newWorks()
    /** 正在取的：定时的，和她要的 */
    private var fixing: Job? = null
    private var answering: Job? = null
    /** 有一个 [flush] 正等着前一个完 */
    private var queued = false

    // ---- 这些自己管并发 ----

    /** 同一时刻只发一批 */
    private val sending = Mutex()
    private val asking = Mutex()

    private val _on = MutableStateFlow(ledger.plan.on)
    override val on: StateFlow<Boolean> = _on.asStateFlow()

    /** 她要的时候取得到位置：连实时事件时照它说 */
    internal val able: Boolean get() = _on.value && phone.allowed() && phone.locatable()

    private fun newWorks() = CoroutineScope(scope.coroutineContext + SupervisorJob(scope.coroutineContext[Job]))

    /** 做完、停掉以前不让手机睡着。在锁里调 */
    private fun work(run: suspend CoroutineScope.() -> Unit): Job {
        val held = phone.hold()
        return works.launch(block = run).also { it.invokeOnCompletion { held.close() } }
    }

    /** 停掉正在做的，丢掉待发的。在锁里调。返回停掉的那些 */
    private fun drop(): Job {
        val old = works.coroutineContext.job
        works = newWorks()
        old.cancel()
        fixing = null
        answering = null
        queued = false
        if (ledger.points.isNotEmpty()) ledger.save(points = emptyList())
        return old
    }

    // ---- 给界面 ----
    // 要写文件、等它落盘，不在调用的线程上做：那多半是主线程。界面关掉了也做完

    override suspend fun turn(on: Boolean) = scope.async {
        ready()
        synchronized(lock) {
            if (ledger.plan.on == on) return@async
            drop()
            // 刚打开的马上报一次
            ledger.save(plan = Plan(on, interval = ledger.plan.interval))
            _on.value = on
        }
        look(Wake.SWITCH)
    }.await()

    override suspend fun clear(): Result<Unit> = scope.async {
        ready()
        synchronized(lock) { drop() }.join()
        try {
            Result.success(server.clearPoints())
        } catch (e: LuoliException) {
            Result.failure(e)
        }
    }.await()

    // ---- 定时 ----

    /** 被什么叫醒都来看一眼。返回时该做的已经开始了，不等它做完 */
    suspend fun look(by: Wake) {
        ready()
        synchronized(lock) {
            step(by)
            // 每隔几分钟看一次的那个不算，不然发不出去时就成了反复试
            if (runs && by != Wake.BEAT && fixing == null && ledger.points.isNotEmpty()) work { flush() }
        }
        onChange()
    }

    /** 开着、登录着、有权限，三样都有才跑 */
    private val runs get() = ledger.plan.on && server.cookie != null && phone.allowed()

    /** 该报就开始报，约好下一次。在锁里调 */
    private fun step(by: Wake) {
        // 退出的那一刻被关掉，没来得及丢的
        if (server.cookie == null) forget()
        if (!runs) {
            diary.stop()
            return phone.rest()
        }
        val now = phone.now()
        val minute = phone.minute.inWholeMilliseconds
        diary.beat(now, phone.awake().inWholeMilliseconds)
        val before = ledger.plan.rebased(now)
        val late = -before.wait(now, minute)
        val due = late >= 0 && fixing == null
        val plan = if (due) before.started(now) else before
        ledger.save(plan = plan)
        // 先约好再取：取到一半被关掉，也有下一次
        phone.keep((now.up + plan.wait(now, minute).coerceAtLeast(1_000)).milliseconds)
        if (due) fixing = work { report(by, now, late.takeIf { before.last != null }) }
    }

    private suspend fun CoroutineScope.report(by: Wake, from: Stamp, late: Long?) {
        val fix = locate(quick = false)
        synchronized(lock) {
            ensureActive()
            fixing = null
            val now = phone.now()
            diary.add(now, "fix", "by" to by.name.lowercase(), "late" to late, "took" to since(from, now), "ok" to (fix != null))
            if (fix != null) put(fix, now, "scheduled", ledger.plan.copy(missed = 0))
            step(by)
        }
        flush()
    }

    /** 到了时限就不要了，之后才到的也不要 */
    private suspend fun locate(quick: Boolean): Fix? = withTimeoutOrNull(timing.fix) { phone.locate(quick) }?.takeIf { it.sound }

    /** 在锁里调 */
    private fun put(fix: Fix, now: Stamp, reason: String, plan: Plan = ledger.plan) {
        val at = Instant.fromEpochMilliseconds(now.wall - fix.age.inWholeMilliseconds).toString()
        val point = Point(UUID.randomUUID().toString(), at, fix.latitude, fix.longitude, fix.accuracy, reason)
        ledger.save(plan, ledger.points + point)
    }

    /** 间隔变了，或者可能变了：重新取。改短以后已经过了的，马上报 */
    internal fun intervalChanged() {
        synchronized(lock) { if (runs) work { askInterval() } }
    }

    private suspend fun CoroutineScope.askInterval() {
        asking.withLock {
            val (minutes, lasts) = try {
                server.interval()
            } catch (_: LuoliException) {
                return
            }
            synchronized(lock) {
                ensureActive()
                ledger.save(plan = ledger.plan.copy(interval = Interval(minutes.coerceIn(5, 720), phone.now(), lasts)))
            }
        }
        look(Wake.INTERVAL)
    }

    /** 她正等着用户此刻的位置 */
    internal fun asked(): Unit = synchronized(lock) {
        if (!runs || answering != null) return
        val from = phone.now()
        answering = work {
            val fix = locate(quick = true)
            synchronized(lock) {
                ensureActive()
                answering = null
                val now = phone.now()
                diary.add(now, "fix", "by" to "asked", "took" to since(from, now), "ok" to (fix != null))
                if (fix != null) put(fix, now, "requested")
            }
            // 刚在这条连接上收到她要，它是通的
            if (fix != null) flush(renew = false)
        }
    }

    /** 没有登录了：停下，丢掉待发的，开关留着。重新登录以后马上报一次 */
    internal fun signedOut() = synchronized(lock) {
        forget()
        diary.stop()
        phone.rest()
    }

    private fun forget() {
        drop()
        if (ledger.plan.last != null) ledger.save(plan = ledger.plan.copy(last = null, missed = 0))
    }

    // ---- 发送 ----

    /**
     * 存着的都发出去，收下一批去掉一批。没发成就算了，点都还在，等下一次被叫醒。前一个还没完时排在它后面，最多排一个：
     * 前一个多半卡在旧的网络上，叫醒的人是来说有新网络的。
     * 隔了很久才发，旧的连接多半已经不通，自己却不知道，所以先换一套新的
     */
    private suspend fun CoroutineScope.flush(renew: Boolean = true) {
        synchronized(lock) {
            ensureActive()
            if (queued) return
            queued = true
        }
        val sent = sending.withLock {
            synchronized(lock) {
                ensureActive()
                queued = false
                if (ledger.points.isEmpty()) return
            }
            if (renew) server.renewConnections(gently = true)
            sendAll()
        }
        if (sent) askInterval()
    }

    /** 全发完了返回 true */
    private suspend fun CoroutineScope.sendAll(): Boolean {
        var refused = false
        while (true) {
            val batch = synchronized(lock) {
                ensureActive()
                keep { now, at -> at >= now - KEPT }
                // 新的先发：攒了很多时，她先知道现在在哪
                ledger.points.takeLast(batchSize)
            }
            if (batch.isEmpty()) return true
            try {
                server.report(batch)
            } catch (e: LuoliException) {
                if (e.status != 400 || refused) return false
                // 多半是手机的钟快过。那时取的去掉，再试一次
                refused = true
                synchronized(lock) {
                    ensureActive()
                    keep { now, at -> at <= now + AHEAD }
                }
                continue
            }
            synchronized(lock) {
                ensureActive()
                val done = batch.mapTo(mutableSetOf()) { it.id }
                ledger.save(points = ledger.points.filter { it.id !in done })
                val now = phone.now()
                val waits = batch.mapNotNull { point -> time(point.at)?.let { now.wall - it.toEpochMilliseconds() } }
                diary.add(now, "sent", "count" to batch.size, "newest" to waits.minOrNull(), "oldest" to waits.maxOrNull())
            }
        }
    }

    /** 只留下取得的时间合适的。在锁里调 */
    private fun keep(fits: (now: Instant, at: Instant) -> Boolean) {
        val now = Instant.fromEpochMilliseconds(phone.now().wall)
        val kept = ledger.points.filter { point -> time(point.at)?.let { fits(now, it) } == true }
        if (kept.size < ledger.points.size) ledger.save(points = kept)
    }
}
