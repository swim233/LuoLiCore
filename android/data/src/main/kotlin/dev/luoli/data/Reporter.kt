package dev.luoli.data

import java.io.File
import java.util.UUID
import java.util.concurrent.ConcurrentLinkedQueue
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
import kotlinx.coroutines.flow.first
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

    /**
     * 连着的 Wi-Fi 的名称，后连上的在后，还没读到名称的为空。整个为空：没在看，或刚开始看、还不知道。
     * 变了就调 [Reporter.look]
     */
    val wifi: StateFlow<List<String?>?>
    /** 看着、不看 Wi-Fi 了。每次都会再调一遍；[again]：没读到名称的再读一次 */
    fun watch(on: Boolean, again: Boolean)
    /** 没在看的时候，读一次此刻连着的 Wi-Fi 的名称 */
    suspend fun joined(): String?

    /** 登记这些围栏，换掉原来的全部。没登记上返回 false。进出了调 [Reporter.crossed]，作废了调 [Reporter.unfenced] */
    suspend fun fence(fences: List<Fence>): Boolean
    fun unfence()
}

/** 一道围栏，[id] 是地点的编号。不是 data class，同下 */
class Fence(val id: String, val latitude: Double, val longitude: Double, val radius: Double)

/** 取到的位置。[age] 是取得以后过了多久。不是 data class：坐标不能经 toString 跑进日志 */
class Fix(val latitude: Double, val longitude: Double, val accuracy: Double, val age: Duration) {
    internal val sound get() = latitude in -90.0..90.0 && longitude in -180.0..180.0 && accuracy in 0.0..1e7
}

/** 被什么叫醒的。LOCATION 是系统的定位开关变了，BEAT 是服务每隔几分钟来看一次，WIFI、FENCE 是连的 Wi-Fi、围栏有动静 */
enum class Wake { ALARM, BOOT, SERVICE, NETWORK, LOCATION, OPEN, SWITCH, LOGIN, INTERVAL, BEAT, WIFI, FENCE, PLACES }

/** 一批最多几个点 */
private const val batchSize = 500
/** 取得的时间比现在晚这么多的，核心服务整批都不收：手机的钟快过 */
private val AHEAD = 5.minutes
/** 停了这么多分钟又起来的，那一阵里的进出当没看着 */
private const val DEAD = 10
/** 围栏没登记上，这么多分钟以内不再试。比 [Wake.BEAT] 的间隔短一点 */
private const val REFUSED = 4

/**
 * 上报位置：定时的，和进出标记的地点。什么时候报、存着的怎么发都在这里，和界面用同一个 [server]。进出怎么判断见 [Moves]。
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
) : Reports, Places {
    // ---- 下面这些只在 lock 里读写 ----

    private val lock = Any()
    private val ledger = Ledger(phone.folder)
    private val diary = Diary(phone.diary, File(phone.folder, "pulse"))
    private var works = newWorks()
    /** 正在取的：定时的、看进出的共用一次，她要的另外取 */
    private var fixing: Fixing? = null
    private var answering: Job? = null
    /** 有一个 [flush] 正等着前一个完 */
    private var queued = false
    /** 正在登记围栏；上一次没登记上是什么时候 */
    private var fencing = false
    private var refused: Stamp? = null
    /** 这个进程见过连着哪些地点的 Wi-Fi */
    private val known = mutableSetOf<String>()
    /** 这个进程看过一眼了、认过一次断过 */
    private var started = false
    private var resumed = false
    /** 退出过几次。标记的地点是上一次登录时要的，不收 */
    private var era = 0

    private class Fixing(val by: Wake, val from: Stamp) {
        /** 定时的也在等它。[late] 是比该报的时候晚了多久 */
        var timed: Wake? = null
        var late: Long? = null
    }
    private class Crossing(val leave: Boolean, val ids: List<String>, val where: Where?)

    // ---- 这些自己管并发 ----

    /** 围栏说的，还没看过的，照先后。来的多半是主线程，不能让它等 [lock]：锁里会写文件 */
    private val crossings = ConcurrentLinkedQueue<Crossing>()
    @Volatile private var lost = false
    /** 同一时刻只发一批 */
    private val sending = Mutex()
    private val asking = Mutex()

    private val _on = MutableStateFlow(ledger.plan.on)
    override val on: StateFlow<Boolean> = _on.asStateFlow()
    private val _places = MutableStateFlow(shown())
    override val places: StateFlow<List<Place>?> = _places.asStateFlow()

    private fun shown() = ledger.places?.map { Place(it.id, it.name, it.wifi) }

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
        fencing = false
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
            still()
            ledger.save(plan = Plan(on, interval = ledger.plan.interval), track = Track())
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

    /** 该报、该看的就开始取，约好下一次。在锁里调 */
    private fun step(by: Wake) {
        // 退出的那一刻被关掉，没来得及丢的
        if (server.cookie == null) forget()
        if (!runs) return still()
        val now = phone.now()
        val minute = phone.minute.inWholeMilliseconds
        val moves = catchUp(by, now)
        diary.beat(now, phone.awake().inWholeMilliseconds)
        write(moves, now)
        // 又丢了一次的，马上登记
        if (moves.track.fences == Fences.LOST) refused = null
        val fence = moves.fence(phone.locatable()) && refused?.let { (since(it, now) ?: 0) < REFUSED * minute } != true
        val before = ledger.plan.rebased(now)
        val late = -before.wait(now, minute)
        val timed = late >= 0 && fixing?.timed == null
        val looks = moves.begin(busy = fixing != null)
        // 先存、先约好再取：取到一半被关掉，也有下一次
        ledger.save(plan = if (timed) before.started(now) else before, track = moves.track)
        phone.watch(!ledger.places.isNullOrEmpty(), again = by == Wake.BEAT || by == Wake.LOCATION)
        appoint(now, moves)
        if (timed || looks) {
            val one = fixing ?: Fixing(by, now).also {
                fixing = it
                work { fix(it) }
            }
            if (timed) {
                one.timed = by
                one.late = late.takeIf { before.last != null }
            }
        }
        if (fence) fence()
    }

    /** 调数的记录 */
    private fun write(moves: Moves, now: Stamp) =
        moves.notes.forEach { note -> diary.add(now, note.first().second.toString(), *note.drop(1).toTypedArray()) }

    private fun point(draft: Draft) = draft.where.let {
        val at = Instant.fromEpochMilliseconds(draft.at).toString()
        Point(UUID.randomUUID().toString(), at, it.latitude, it.longitude, it.accuracy, draft.reason, draft.place)
    }

    /** 约好下一次：定时的、看进出的里早的那个。在锁里调 */
    private fun appoint(now: Stamp, moves: Moves) {
        val next = minOf(ledger.plan.wait(now, phone.minute.inWholeMilliseconds), moves.wait() ?: Long.MAX_VALUE)
        phone.keep((now.up + next.coerceAtLeast(1_000)).milliseconds)
    }

    /** 从上一次看完到现在的动静都记上：是不是断过、Wi-Fi、围栏。在锁里调，存不存由外面定 */
    private fun catchUp(by: Wake, now: Stamp): Moves {
        val places = ledger.places.orEmpty()
        val minute = phone.minute.inWholeMilliseconds
        val moves = Moves(ledger.track, places, now, minute)
        val quiet = moves.track.seen?.let { since(it, now) }
        if (moves.track.boot != now.boot || by == Wake.BOOT && !resumed || !started && (quiet == null || quiet > DEAD * minute)) {
            moves.gap()
            resumed = true
        }
        started = true
        if (places.isNotEmpty()) {
            moves.seen()
            phone.wifi.value?.let {
                moves.wifi(it, known)
                known += moves.linked(it)
            }
        }
        if (lost) moves.unfenced()
        lost = false
        while (true) crossings.poll()?.let { moves.crossed(it.leave, it.ids, it.where) } ?: return moves
    }

    /** 不上报了：服务、闹钟、围栏、看 Wi-Fi 都停。再开始时当断过。在锁里调 */
    private fun still() {
        diary.stop()
        phone.rest()
        phone.watch(false, again = false)
        known.clear()
        // 没有在看的也停一次：可能是上次没停掉的围栏把进程叫起来的
        if (ledger.track.boot != -1 || crossings.isNotEmpty()) phone.unfence()
        crossings.clear()
        lost = false
        if (ledger.track.boot != -1) ledger.save(track = ledger.track.copy(boot = -1))
    }

    private suspend fun CoroutineScope.fix(one: Fixing) {
        val fix = locate(quick = false)
        // 进程刚起来时，连着什么 Wi-Fi 可能比位置还晚知道
        if (synchronized(lock) { !ledger.places.isNullOrEmpty() }) withTimeoutOrNull(timing.wifi) { phone.wifi.first { it != null } }
        synchronized(lock) {
            ensureActive()
            fixing = null
            val now = phone.now()
            val by = one.timed?.name?.lowercase() ?: "look"
            diary.add(now, "fix", "by" to by, "late" to one.late, "took" to since(one.from, now), "ok" to (fix != null))
            settle(fix, now, timed = one.timed != null)
            step(one.timed ?: one.by)
        }
        flush()
    }

    /** 取完一次，该报的存下。在锁里调 */
    private fun settle(fix: Fix?, now: Stamp, timed: Boolean = false, quick: Boolean = false) {
        val moves = catchUp(Wake.FENCE, now)
        moves.settle(fix, timed, quick)
        write(moves, now)
        val points = moves.points.map(::point)
        val plan = if (timed && fix != null) ledger.plan.copy(missed = 0) else ledger.plan
        ledger.save(plan, if (points.isEmpty()) ledger.points else ledger.points + points, track = moves.track)
    }

    /** 到了时限就不要了，之后才到的也不要 */
    private suspend fun locate(quick: Boolean): Fix? = withTimeoutOrNull(timing.fix) { phone.locate(quick) }?.takeIf { it.sound }

    /** 间隔变了，或者可能变了：重新取。改短以后已经过了的，马上报 */
    internal fun intervalChanged() {
        synchronized(lock) { if (runs) work { askInterval() } }
    }

    private suspend fun CoroutineScope.askInterval() {
        asking.withLock {
            val told = try {
                server.location()
            } catch (_: LuoliException) {
                return
            }
            synchronized(lock) {
                ensureActive()
                take(told)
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
                if (fix != null) {
                    settle(fix, now, quick = true)
                    // 可能多了、少了要看的
                    appoint(now, Moves(ledger.track, ledger.places.orEmpty(), now, phone.minute.inWholeMilliseconds))
                }
            }
            // 刚在这条连接上收到她要，它是通的
            if (fix != null) flush(renew = false)
        }
    }

    /** 没有登录了：停下，丢掉待发的、标记的地点，开关留着。重新登录以后马上报一次 */
    internal fun signedOut() = synchronized(lock) { forget() }

    private fun forget() {
        drop()
        era++
        still()
        ledger.save(plan = ledger.plan.copy(last = null, missed = 0), places = null, track = Track())
        _places.value = null
    }

    // ---- 标记的地点 ----

    /** 围栏说离开、进入了这些地点，[fix] 是那时的位置。先记下，接着要调 [look] */
    fun crossed(leave: Boolean, ids: List<String>, fix: Fix?) {
        crossings += Crossing(leave, ids, fix?.takeIf { it.sound }?.let { Where(it.latitude, it.longitude, it.accuracy) })
    }

    /** 围栏作废了。接着要调 [look] */
    fun unfenced() {
        lost = true
    }

    /** 在锁里调 */
    private fun fence() {
        if (fencing) return
        fencing = true
        val places = ledger.places.orEmpty()
        work {
            val done = withTimeoutOrNull(timing.fence) { phone.fence(places.map { Fence(it.id, it.latitude, it.longitude, it.radius) }) } == true
            synchronized(lock) {
                ensureActive()
                fencing = false
                // 登记的途中又丢了的，等着就要来的那一下；地点又变了的，重新来
                if (lost || ledger.track.fences != Fences.OWED) return@synchronized
                val now = ledger.places.orEmpty()
                if (now.size != places.size || !now.zip(places).all { (a, b) -> a.id == b.id && a.sameSpot(b) }) fence()
                else if (done) ledger.save(track = ledger.track.copy(fences = Fences.SET))
                else refused = phone.now()
            }
        }
    }

    /** 核心服务说的存下。在锁里调 */
    private fun take(told: Told) {
        ledger.save(plan = ledger.plan.copy(interval = Interval(told.minutes.coerceIn(5, 720), phone.now(), told.lasts)))
        told.places?.let(::replace)
    }

    /** 标记的地点换成 [places]，[marked] 是刚标的。在锁里调 */
    private fun replace(places: List<PlaceDto>, marked: String? = null) {
        val before = ledger.places.orEmpty()
        val watching = ledger.track.boot != -1
        val now = phone.now()
        // 换之前先照原来的看完
        val track = if (watching) catchUp(Wake.PLACES, now).also { write(it, now) }.track else ledger.track
        val moves = Moves(track, places, now, phone.minute.inWholeMilliseconds)
        moves.placed(before, phone.wifi.value, marked)
        ledger.save(places = places, track = moves.track)
        _places.value = shown()
        if (watching && places.isEmpty()) phone.unfence()
    }

    override suspend fun refresh(): Trouble? = change {
        val told = server.location();
        { take(told) }
    }

    private class Seen(override val accuracy: Double, val where: Where, val at: Stamp) : Here

    override suspend fun here(): Here? {
        ready()
        val held = phone.hold()
        return try {
            val fix = if (phone.allowed()) locate(quick = false) else null
            fix?.let {
                val now = phone.now()
                val age = it.age.inWholeMilliseconds
                Seen(it.accuracy, Where(it.latitude, it.longitude, it.accuracy), Stamp(now.boot, now.up - age, now.wall - age))
            }
        } finally {
            held.close()
        }
    }

    override suspend fun wifi(): String? {
        val seen = phone.wifi.value
        return if (seen == null || null in seen) phone.joined() else seen.lastOrNull()
    }

    override suspend fun add(here: Here, name: String, wifi: List<String>): Trouble? {
        here as Seen
        val then = synchronized(lock) { works }
        return change {
            val place = server.addPlace(name, here.where, wifi);
            {
                replace(ledger.places.orEmpty().filter { it.id != place.id } + place, marked = place.id)
                if (runs && works === then) {
                    val now = phone.now()
                    ledger.save(points = ledger.points + point(Draft("scheduled", now.wall - (since(here.at, now) ?: 0), here.where)))
                }
            }
        }
    }

    /** 接口是整个换掉，所以先取一遍最新的，没动的照它带回去 */
    override suspend fun edit(id: String, name: String, wifi: List<String>): Trouble? = change {
        val old = server.location().places?.find { it.id == id } ?: throw LuoliException(LuoliException.Reason.FAILED, badReply)
        val place = server.changePlace(PlaceDto(id, name, old.latitude, old.longitude, old.radius, wifi, old.resident));
        { replace(ledger.places.orEmpty().map { if (it.id == id) place else it }) }
    }

    override suspend fun remove(id: String): Trouble? = change {
        server.removePlace(id);
        { replace(ledger.places.orEmpty().filter { it.id != id }) }
    }

    /**
     * [ask] 问核心服务，返回在锁里怎么存下。和 [askInterval] 排着来，免得取回来的旧的盖掉刚改的；其间退出了登录就不存。
     * 界面关掉了也做完
     */
    private suspend fun change(ask: suspend () -> () -> Unit): Trouble? = scope.async {
        ready()
        try {
            asking.withLock {
                val then = synchronized(lock) { era }
                val keep = ask()
                synchronized(lock) { if (era == then) keep() }
            }
        } catch (e: LuoliException) {
            return@async when {
                e.unreached -> Trouble.OFFLINE
                e.code == "duplicate" -> Trouble.DUPLICATE
                e.code == "full" -> Trouble.FULL
                else -> Trouble.OTHER
            }
        }
        look(Wake.PLACES)
        null
    }.await()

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
