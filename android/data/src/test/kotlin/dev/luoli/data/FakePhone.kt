package dev.luoli.data

import java.io.File
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger
import kotlin.time.Duration
import kotlin.time.Duration.Companion.hours
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.minutes
import kotlin.time.Duration.Companion.seconds
import kotlin.time.Instant

/** 假的手机：钟自己拨，闹钟只记着约在什么时候。坐标是编的 */
class FakePhone(override val folder: File = tempFolder()) : Phone {
    override val diary = File(folder, "diary")
    override val minute = 1.minutes

    @Volatile var boot = 3
    @Volatile var up = 5.hours
    @Volatile var wall: Instant = Instant.parse("2027-01-15T02:00:00Z")
    /** 上一次问几点的是哪个线程 */
    @Volatile var asker: java.lang.Thread? = null
    override fun now() = Stamp(boot, up.inWholeMilliseconds, wall.toEpochMilliseconds()).also { asker = java.lang.Thread.currentThread() }
    @Volatile var asleep = Duration.ZERO
    override fun awake() = up - asleep

    fun pass(time: Duration) {
        up += time
        wall += time
    }

    /** 关机这么久以后重新开机 */
    fun reboot(off: Duration) {
        boot++
        wall += off
        up = 40.seconds
        asleep = Duration.ZERO
        alarm = null
        serving = false
    }

    @Volatile var allowed = true
    override fun allowed() = allowed
    @Volatile var located = true
    override fun locatable() = located

    /** 要过几次位置，true 是她要的 */
    val fixes = CopyOnWriteArrayList<Boolean>()
    @Volatile var fix: suspend (quick: Boolean) -> Fix? = { place(fixes.size) }
    override suspend fun locate(quick: Boolean): Fix? {
        fixes += quick
        return fix(quick)
    }

    /** 约在离现在多久以后 */
    val next: Duration? get() = alarm?.let { it - up }
    @Volatile private var alarm: Duration? = null
    @Volatile var serving = false
    override fun keep(at: Duration) {
        alarm = at
        serving = true
    }
    override fun rest() {
        alarm = null
        serving = false
    }

    val held = AtomicInteger()
    override fun hold(): AutoCloseable {
        held.incrementAndGet()
        return AutoCloseable { held.decrementAndGet() }
    }

    companion object {
        fun tempFolder(): File = File.createTempFile("luoli", null).apply { delete(); mkdirs(); deleteOnExit() }
        /** 第几个点，靠纬度认 */
        fun place(n: Int, age: Duration = 200.milliseconds) = Fix(10.0 + n, 20.0, 12.5, age)
    }
}
