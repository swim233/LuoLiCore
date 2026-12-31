package dev.luoli.data

import java.io.File
import kotlin.math.roundToInt
import kotlin.time.Duration
import kotlin.time.Duration.Companion.hours
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.minutes
import kotlin.time.Duration.Companion.seconds
import kotlin.time.Instant
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.delay
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.double
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private const val POINTS = "POST /api/location/points"

/** 进出标记的地点。甲、乙在一条线上，位置都说成离甲多少米。坐标是编的 */
class PlacesTest {
    private fun spot(meters: Int, accuracy: Int = 20, age: Duration = 200.milliseconds) = Fix(12 + meters / 111_195.0, 34.0, accuracy.toDouble(), age)

    private fun FakeCore.mark(id: String, meters: Int, vararg wifi: String) {
        places[id] = obj(
            "id" to id, "name" to "$id 的名字", "latitude" to 12 + meters / 111_195.0, "longitude" to 34.0, "radius" to 150,
            "wifi" to wifi.toList(), "resident" to true,
        )
    }

    /** 收到的一个点，如「离开甲 200」：做什么、离甲多少米 */
    private fun said(point: JsonObject): String {
        val meters = ((point.getValue("latitude") as JsonPrimitive).double - 12) * 111_195
        val what = when (point.text("reason")) { "enter" -> "进入" "leave" -> "离开" "requested" -> "要的" else -> "平常" }
        return "$what${point.text("placeId").orEmpty()} ${meters.roundToInt()}"
    }

    /** 一台手机的场面 */
    private inner class Scene(val stage: Stage, val phone: FakePhone) {
        val core get() = stage.core
        var reporter = stage.repo.reporter!!
        /** 用过的点不再算 */
        private var read = 0
        fun got() = core.points.toList().drop(read).map(::said).also { read = core.points.size }

        suspend fun idle() {
            delay(10)
            eventually("都做完") { phone.held.get() == 0 }
        }
        suspend fun look(by: Wake) {
            reporter.look(by)
            idle()
        }

        fun at(meters: Int, accuracy: Int = 20) {
            phone.fix = { spot(meters, accuracy) }
        }
        fun lost() {
            phone.fix = { null }
        }

        suspend fun wifi(vararg names: String?) {
            phone.wifi.value = names.toList()
            look(Wake.WIFI)
        }
        suspend fun fence(leave: Boolean, id: String, meters: Int = 200) {
            reporter.crossed(leave, listOf(id), spot(meters))
            look(Wake.FENCE)
        }

        /** 过这么久，其间闹钟照响 */
        suspend fun pass(time: Duration) {
            val end = phone.up + time
            while (phone.next!! <= end - phone.up) {
                phone.pass(phone.next!!)
                look(Wake.ALARM)
            }
            phone.pass(end - phone.up)
        }

        /** 再过这么久里，在第几分钟取过位置 */
        suspend fun times(time: Duration): List<Double> {
            val from = phone.up
            val seen = mutableListOf<Double>()
            while (phone.next!! <= time - (phone.up - from)) {
                phone.pass(phone.next!!)
                val before = phone.fixes.size
                look(Wake.ALARM)
                if (phone.fixes.size > before) seen += (phone.up - from).inWholeSeconds / 60.0
            }
            phone.pass(time - (phone.up - from))
            return seen
        }

        /** 进程被关掉，过一阵又起来 */
        suspend fun restart(after: Duration = 1.minutes, by: Wake = Wake.SERVICE) {
            phone.pass(after)
            reporter = HttpLuoliRepository(core.url, stage.cookies, stage.scope, Timing(wifi = .1.seconds), phone).reporter!!
            look(by)
        }
        suspend fun reboot(off: Duration) {
            phone.reboot(off)
            restart(0.seconds, Wake.BOOT)
        }
    }

    /**
     * 开关已经打开，标了甲（Wi-Fi 叫「甲网」）和 [second] 米处的乙（「乙网」）。人在离甲 [from] 米的地方，头一次已经看过。
     * 默认很远，[from] 为 0 就是在甲里面、没连 Wi-Fi。离下一次定时还有 60 分钟
     */
    private fun scene(from: Int = 50_000, second: Int = 5000, run: suspend Scene.() -> Unit) = stage {
        core.mark("甲", 0, "甲网")
        core.mark("乙", second, "乙网")
        val phone = FakePhone()
        this.phone = phone
        Scene(this, phone).run {
            at(from)
            reporter.turn(true)
            idle()
            // 头一次发完才知道有哪些地点，知道了自己又取一次
            assertEquals(listOf("平常 $from", "平常 $from"), got())
            assertEquals(60.minutes, phone.next)
            run()
        }
    }

    // ---- 连上、断了 Wi-Fi ----

    @Test
    fun `连上那里的 Wi-Fi 就报进入，不管位置说不说得清；已经在里面的不报`() = scene {
        at(140, accuracy = 90)
        wifi("甲网")
        assertEquals(listOf("进入甲 140"), got())
        assertEquals("不影响定时的", 60.minutes, phone.next)
        wifi()
        wifi("甲网")
        wifi("甲网", "别处的")
        assertEquals(emptyList<String>(), got())
    }

    @Test
    fun `连上了却没取到位置，也报进入，坐标用地点的，误差写半径，时刻是连上的时候`() = scene {
        val slow = CompletableDeferred<Fix?>()
        phone.fix = { slow.await() }
        val from = phone.wall
        phone.wifi.value = listOf("甲网")
        reporter.look(Wake.WIFI)
        phone.pass(40.seconds)
        slow.complete(null)
        idle()
        val point = core.points.last()
        assertEquals(listOf("进入甲 0"), got())
        assertEquals(150.0, (point.getValue("accuracy") as JsonPrimitive).double, 0.0)
        assertEquals(from, Instant.parse(point.text("at")!!))
    }

    @Test
    fun `在甲里，后来又进过乙：再连上甲时再报一次，核心服务才知道现在在哪`() = scene(from = 0, second = 200) {
        wifi("甲网")
        assertEquals("头一次看就在里面，没进过别处", emptyList<String>(), got())
        at(200)
        // 先连新的，再断旧的
        wifi("甲网", "乙网")
        wifi("乙网")
        assertEquals(listOf("进入乙 200"), got())
        at(100)
        wifi("乙网", "甲网")
        wifi("甲网")
        assertEquals(listOf("进入甲 100"), got())
    }

    @Test
    fun `断了 Wi-Fi，在第 1、2、4、6、10、15 分钟看，还没出去就算了；没下结论的位置不报`() = scene(from = 0) {
        wifi("甲网")
        wifi()
        assertEquals(listOf(1.0, 2.0, 4.0, 6.0, 10.0, 15.0), times(59.minutes))
        assertEquals(emptyList<String>(), got())
        // 还算在里面
        wifi("甲网")
        assertEquals(emptyList<String>(), got())
    }

    @Test
    fun `断了以后确实在外面就报离开，再不看了；中途连回来就取消`() = scene(from = 0) {
        wifi("甲网")
        wifi()
        pass(1.minutes)
        wifi("甲网")
        assertEquals(emptyList<Double>(), times(20.minutes))
        wifi()
        at(160, accuracy = 30) // 说不清
        pass(1.minutes)
        lost()
        pass(1.minutes)
        assertEquals(emptyList<String>(), got())
        at(200)
        pass(2.minutes)
        assertEquals(listOf("离开甲 200"), got())
        assertEquals("只剩离开以后再取的那一次", listOf(1.5), times(20.minutes))
    }

    @Test
    fun `手机睡过了几步，醒来只看一次，接着照后面的来`() = scene(from = 0) {
        wifi("甲网")
        wifi()
        phone.pass(9.minutes)
        look(Wake.ALARM)
        assertEquals(2 + 1 + 0, phone.fixes.size)
        assertEquals(1.minutes, phone.next)
        at(300)
        pass(1.minutes)
        assertEquals(listOf("离开甲 300"), got())
    }

    @Test
    fun `刚连上还没取到位置就又断了：照样报进入，再照断了的看`() = scene {
        val slow = CompletableDeferred<Fix?>()
        phone.fix = { slow.await() }
        phone.wifi.value = listOf("甲网")
        reporter.look(Wake.WIFI)
        phone.wifi.value = emptyList()
        reporter.look(Wake.WIFI)
        eventually { phone.fixes.size == 3 }
        at(400)
        slow.complete(spot(100))
        idle()
        assertEquals(listOf("进入甲 100"), got())
        pass(1.minutes)
        assertEquals(listOf("离开甲 400"), got())
    }

    // ---- 围栏 ----

    @Test
    fun `只有围栏说离开：马上看一次，确实在外面才报，不然接着看`() = scene(from = 0) {
        fence(leave = true, "甲")
        assertEquals(emptyList<String>(), got())
        assertEquals(listOf(1.0, 2.0, 4.0, 6.0, 10.0, 15.0), times(30.minutes))
        at(200)
        fence(leave = true, "甲")
        assertEquals(listOf("离开甲 200"), got())
        // 已经在外面的，围栏再说也不理
        val before = phone.fixes.size
        fence(leave = true, "甲")
        assertEquals(before, phone.fixes.size)
    }

    @Test
    fun `围栏说离开，却还连着那里的 Wi-Fi：不理`() = scene(from = 0) {
        wifi("甲网")
        val before = phone.fixes.size
        fence(leave = true, "甲")
        assertEquals(before, phone.fixes.size)
        assertEquals(emptyList<Double>(), times(30.minutes))
    }

    @Test
    fun `Wi-Fi 断了，围栏也说离开：说不清、没取到都报；确实在里面的接着看`() {
        fun both(at: Scene.() -> Unit, then: suspend Scene.() -> Unit) = scene(from = 0) {
            wifi("甲网")
            wifi()
            at()
            fence(leave = true, "甲", meters = 180)
            then()
        }
        both({ at(160, accuracy = 80) }) { assertEquals(listOf("离开甲 160"), got()) }
        both({ lost() }) { assertEquals("用围栏带来的位置", listOf("离开甲 180"), got()) }
        both({ at(100) }) {
            assertEquals(emptyList<String>(), got())
            at(160, accuracy = 80)
            pass(1.minutes)
            assertEquals("之后要确实在外面", emptyList<String>(), got())
            at(300)
            pass(1.minutes)
            assertEquals(listOf("离开甲 300"), got())
        }
    }

    @Test
    fun `围栏提前响，人还在路上：接着看，真到了才报；围栏又说离开的是路过，不报也不再看`() {
        scene {
            at(700)
            fence(leave = false, "甲", meters = 700)
            pass(3.minutes)
            at(60)
            val from = phone.wall
            pass(1.minutes)
            val point = core.points.last()
            assertEquals(listOf("进入甲 60"), got())
            assertEquals(from + 1.minutes - 200.milliseconds, Instant.parse(point.text("at")!!))
        }
        scene {
            at(700)
            fence(leave = false, "甲", meters = 700)
            assertEquals("一直没到，走完最后一步就算了", listOf(1.0, 2.0, 4.0, 6.0, 10.0, 15.0), times(30.minutes))
            fence(leave = false, "甲", meters = 700)
            pass(1.minutes)
            fence(leave = true, "甲", meters = 700)
            assertEquals(emptyList<Double>(), times(20.minutes))
            assertEquals(emptyList<String>(), got())
        }
    }

    // ---- 看甲时，别处也变了 ----

    @Test
    fun `为甲再看时已经离开了乙：位置没报出去就不算知道，乙自己的围栏来了照样报离开`() = scene(from = 5000) {
        at(9000)
        fence(leave = false, "甲", meters = 700)
        pass(2.minutes)
        assertEquals(emptyList<String>(), got())
        fence(leave = true, "乙", meters = 9000)
        assertEquals(listOf("离开乙 9000"), got())
    }

    @Test
    fun `为甲再看时已经到了乙：位置没报出去就不算知道，乙的 Wi-Fi、围栏来了照样报进入`() {
        for (come in listOf<suspend Scene.() -> Unit>({ wifi("乙网") }, { fence(leave = false, "乙", meters = 5000) })) scene {
            at(5000)
            fence(leave = false, "甲", meters = 700)
            assertEquals(emptyList<String>(), got())
            come()
            assertEquals(listOf("进入乙 5000"), got())
        }
    }

    @Test
    fun `围栏先说进入甲、又说离开，正取着的那次落在乙里：不报，也不算知道到了乙`() = scene {
        val slow = CompletableDeferred<Fix?>()
        phone.fix = { slow.await() }
        reporter.crossed(leave = false, listOf("甲"), null)
        reporter.look(Wake.FENCE)
        eventually { phone.fixes.size == 3 }
        reporter.crossed(leave = true, listOf("甲"), null)
        reporter.look(Wake.FENCE)
        at(5000)
        slow.complete(spot(5000))
        idle()
        assertEquals(emptyList<String>(), got())
        wifi("乙网")
        assertEquals(listOf("进入乙 5000"), got())
    }

    @Test
    fun `记着在甲里，围栏又说进入甲，看到的却确实在外面：报离开，那个进入接着看，真到了再报`() = scene(from = 0, second = 200) {
        at(140)
        wifi("乙网")
        wifi()
        assertEquals("甲乙都算在里面，最近进的是乙", listOf("进入乙 140"), got())
        at(2000)
        fence(leave = false, "甲", meters = 2000)
        assertEquals(listOf("离开甲 2000"), got().filter { "甲" in it })
        pass(3.minutes)
        got()
        at(30)
        pass(1.minutes)
        assertEquals(listOf("进入甲 30"), got())
    }

    @Test
    fun `围栏说进入：确实在里面才报，说不清的接着看`() = scene {
        at(100, accuracy = 200)
        fence(leave = false, "甲")
        assertEquals(emptyList<String>(), got())
        at(100)
        pass(1.minutes)
        assertEquals(listOf("进入甲 100"), got())
        // 已经在里面的不再报
        fence(leave = false, "甲")
        assertEquals(emptyList<Double>(), times(30.minutes))
        assertEquals(emptyList<String>(), got())
    }

    @Test
    fun `挨着的两处来回：连着乙的 Wi-Fi 时，围栏说进入甲、位置落在甲里，都不算`() = scene(from = 0, second = 100) {
        wifi("甲网")
        assertEquals("头一次看两处都在里面，连上才知道是甲", listOf("进入甲 0"), got())
        at(100)
        wifi("乙网")
        assertEquals("说不出离开了甲，只报进入乙", listOf("进入乙 100"), got())
        at(190)
        pass(1.minutes)
        assertEquals(listOf("离开甲 190"), got())
        at(60)
        val before = phone.fixes.size
        fence(leave = false, "甲", meters = 60)
        assertEquals("不用取", before, phone.fixes.size)
        pass(90.seconds)
        assertEquals("离开以后再取的那一次落在甲里，也只照平常的报", listOf("平常 60"), got())
        assertEquals(emptyList<Double>(), times(20.minutes))
        at(100)
        wifi("甲网")
        assertEquals(listOf("进入甲 100"), got())
    }

    // ---- 报过离开以后 ----

    @Test
    fun `报过离开约一分半以后再取一次：还在外面照平常的报，回到里面的补报进入`() {
        scene(from = 0) {
            at(300)
            fence(leave = true, "甲")
            at(900)
            assertEquals(listOf(1.5), times(20.minutes))
            assertEquals(listOf("离开甲 300", "平常 900"), got())
        }
        scene(from = 0) {
            at(300)
            fence(leave = true, "甲")
            at(50)
            assertEquals(listOf(1.5), times(20.minutes))
            assertEquals(listOf("离开甲 300", "进入甲 50"), got())
        }
    }

    @Test
    fun `离开以后再取没取到、说不清的隔一分半再试，一共四次；最后一次取到了就照平常的报`() {
        scene(from = 0) {
            at(300)
            fence(leave = true, "甲")
            lost()
            assertEquals(listOf(1.5, 3.0, 4.5, 6.0), times(20.minutes))
            assertEquals(listOf("离开甲 300"), got())
        }
        scene(from = 0) {
            at(300)
            fence(leave = true, "甲")
            at(200, accuracy = 100)
            assertEquals(listOf(1.5, 3.0, 4.5, 6.0), times(20.minutes))
            assertEquals(listOf("离开甲 300", "平常 200"), got())
        }
    }

    // ---- 平常的点 ----

    @Test
    fun `没有动静时只悄悄记，不报进出；定时的、她要的都一样`() = scene {
        at(0)
        pass(60.minutes)
        assertEquals(listOf("平常 0"), got())
        // 记下了在里面：连上不再报，离开看得出来
        wifi("甲网")
        wifi()
        at(500)
        pass(1.minutes)
        assertEquals(listOf("离开甲 500"), got())
    }

    @Test
    fun `正等着再看时，定时的那次也拿来下结论，当场报离开，不另报一个`() = scene(from = 0) {
        wifi("甲网")
        phone.pass(57.minutes)
        wifi()
        pass(2.minutes)
        at(400)
        pass(1.minutes)
        assertEquals(listOf("离开甲 400"), got())
        assertEquals("定时的从这次算起", listOf(1.5, 60.0), times(60.minutes))
    }

    @Test
    fun `正等着再看时，她要的那次也拿来下结论，她要的另外照报`() = stage {
        core.mark("甲", 0, "甲网")
        val phone = FakePhone()
        this.phone = phone
        online()
        Scene(this, phone).run {
            at(0)
            reporter.turn(true)
            idle()
            repo.link.until { it == Link.Online }
            eventually { core.last("GET /api/events").url.queryParameter("location") == "1" }
            wifi("甲网")
            wifi()
            got()
            at(400)
            core.push("location-request", obj("id" to "r-1"))
            eventually { core.points.size == 4 }
            idle()
            assertEquals(listOf("离开甲 400", "要的 400"), got())
            assertEquals("约好了离开以后再取", 90.seconds, phone.next)
            // 离开不到一分钟的不算
            at(500)
            phone.pass(30.seconds)
            core.push("location-request", obj("id" to "r-2"))
            eventually { core.points.size == 5 }
            idle()
            assertEquals(60.seconds, phone.next)
        }
    }

    @Test
    fun `一次位置说明几处进出的，坐标相同，先离开后进入，时刻各差 1 毫秒`() = scene(from = 0) {
        val slow = CompletableDeferred<Fix?>()
        phone.fix = { slow.await() }
        reporter.crossed(leave = true, listOf("甲"), null)
        reporter.look(Wake.FENCE)
        phone.wifi.value = listOf("乙网")
        reporter.look(Wake.WIFI)
        slow.complete(spot(5000))
        idle()
        val (left, came) = core.points.takeLast(2).map { Instant.parse(it.text("at")!!) }
        assertEquals(listOf("离开甲 5000", "进入乙 5000"), got())
        assertEquals(1.milliseconds, came - left)
        assertEquals("只取了一次", 3, phone.fixes.size)
    }

    @Test
    fun `连着那里的 Wi-Fi，定位却偏到外面：坐标用地点的；偏出一公里以上的 Wi-Fi 不作数`() = scene(from = 0) {
        wifi("甲网")
        at(700)
        pass(60.minutes)
        val point = core.points.last()
        assertEquals(listOf("平常 0"), got())
        assertEquals(150.0, (point.getValue("accuracy") as JsonPrimitive).double, 0.0)
        at(3000)
        pass(60.minutes)
        assertEquals(listOf("平常 3000"), got())
        // 已经悄悄记成在外面，断了也没什么可看的
        wifi()
        assertEquals(emptyList<Double>(), times(30.minutes))
        // 随身带着的热点
        wifi("甲网")
        assertEquals(emptyList<String>(), got())
        wifi()
        at(0)
        pass(60.minutes)
        got()
        // 那次不算在这里连过，围栏说离开还要看位置
        at(160, accuracy = 80)
        fence(leave = true, "甲")
        assertEquals(emptyList<String>(), got())
    }

    @Test
    fun `同一个名称标在两处的不算；没读到名称的不下结论，读到了再算`() = scene {
        core.mark("乙", 5000, "甲网")
        look(Wake.OPEN)
        reporter.refresh()
        idle()
        got()
        at(0)
        wifi("甲网")
        assertEquals(emptyList<String>(), got())
        core.mark("乙", 5000, "乙网")
        reporter.refresh()
        wifi()
        wifi(null)
        assertEquals(emptyList<String>(), got())
        wifi("甲网")
        assertEquals(listOf("进入甲 0"), got())
    }

    // ---- 断过：开机、被关掉 ----

    @Test
    fun `开机头一次看到的只悄悄记：关机时出去了、回来了，都不报进出`() {
        scene(from = 0) {
            wifi("甲网")
            wifi() // 关机时 Wi-Fi 先断，正等着看
            at(100_000)
            reboot(off = 10.hours)
            assertEquals(listOf("平常 100000"), got())
            assertEquals(emptyList<Double>(), times(30.minutes))
        }
        scene {
            val slow = CompletableDeferred<Fix?>()
            phone.fix = { slow.await() }
            phone.reboot(off = 10.hours)
            reporter = HttpLuoliRepository(core.url, stage.cookies, stage.scope, Timing(), phone).reporter!!
            reporter.look(Wake.BOOT)
            // Wi-Fi 过几秒才连上，那时位置还没取到
            phone.pass(8.seconds)
            phone.wifi.value = listOf("甲网")
            reporter.look(Wake.WIFI)
            slow.complete(spot(0))
            idle()
            assertEquals(listOf("平常 0"), got())
        }
        scene(from = 0, second = 200) {
            at(140)
            wifi("乙网")
            wifi()
            got()
            val slow = CompletableDeferred<Fix?>()
            phone.fix = { slow.await() }
            phone.reboot(off = 10.hours)
            reporter = HttpLuoliRepository(core.url, stage.cookies, stage.scope, Timing(), phone).reporter!!
            reporter.look(Wake.BOOT)
            // 记着在甲里，围栏又说进入甲，看到的却在外面：是关机时出去的
            reporter.crossed(leave = false, listOf("甲"), null)
            reporter.look(Wake.FENCE)
            slow.complete(spot(2000))
            idle()
            assertEquals(listOf("平常 2000"), got())
        }
    }

    @Test
    fun `开机时连着那里的 Wi-Fi、取不到位置：用地点的坐标照平常的报`() = scene {
        lost()
        phone.wifi.value = listOf("甲网")
        reboot(off = 10.hours)
        assertEquals(listOf("平常 0"), got())
    }

    @Test
    fun `开机时还在里面、Wi-Fi 却没连上：接着看，之后出去了才报离开；还没取到过位置时不算`() = scene(from = 0) {
        wifi("甲网")
        phone.wifi.value = emptyList()
        lost()
        reboot(off = 10.minutes)
        assertEquals("没取到的过一会儿再试", 10.minutes, phone.next)
        at(100)
        pass(10.minutes)
        assertEquals(listOf("平常 100"), got())
        at(300)
        pass(1.minutes)
        assertEquals(listOf("离开甲 300"), got())
    }

    @Test
    fun `进程被关掉不到 10 分钟又起来：照平常的规则；更久的同开机`() {
        scene {
            phone.wifi.value = listOf("甲网")
            at(0)
            restart(after = 5.minutes)
            assertEquals(listOf("进入甲 0"), got())
            phone.wifi.value = emptyList()
            restart(after = 5.minutes)
            at(300)
            pass(1.minutes)
            assertEquals(listOf("离开甲 300"), got())
        }
        scene(from = 0) {
            wifi("甲网")
            // 连着一个，名称还没读到：多半就是它
            phone.wifi.value = listOf(null)
            restart(after = 5.minutes)
            assertEquals(emptyList<Double>(), times(20.minutes))
        }
        scene(from = 0) {
            wifi("甲网")
            val times = phone.fenced.get()
            phone.wifi.value = emptyList()
            at(300)
            restart(after = 11.minutes)
            assertEquals(listOf("平常 300"), got())
            assertEquals("围栏重新登记", times + 1, phone.fenced.get())
        }
    }

    @Test
    fun `再看到一半进程被关掉，起来以后接着看；最后一次被关掉的再看一次`() = scene(from = 0) {
        wifi("甲网")
        wifi()
        pass(1.minutes)
        restart(after = 30.seconds)
        assertEquals(30.seconds, phone.next)
        assertEquals(listOf(0.5, 2.5, 4.5, 8.5), times(9.minutes))
        phone.fix = { awaitCancellation() }
        phone.pass(phone.next!!)
        val last = phone.fixes.size
        reporter.look(Wake.ALARM)
        eventually { phone.fixes.size == last + 1 }
        at(300)
        phone.held.set(0) // 那个进程没了，它拿着的也没了
        restart()
        assertEquals(listOf("离开甲 300"), got())
    }

    @Test
    fun `连上以后正取着就被关掉，起来以后补报进入，只报一次`() = scene {
        phone.fix = { awaitCancellation() }
        phone.wifi.value = listOf("甲网")
        reporter.look(Wake.WIFI)
        eventually { phone.fixes.size == 3 }
        phone.held.set(0)
        at(20)
        restart()
        assertEquals(listOf("进入甲 20"), got())
        restart()
        assertEquals(emptyList<String>(), got())
    }

    // ---- 断网、停下 ----

    @Test
    fun `断网时进出，连上以后一个不少、不重，先后对`() = scene(from = 0) {
        core.override = { call, _ -> if (call == POINTS) FakeCore.answer(obj("error" to "不收"), 503) else null }
        wifi("甲网")
        wifi()
        at(300)
        pass(1.minutes)
        at(5000)
        wifi("乙网")
        pass(2.minutes)
        restart()
        core.override = { _, _ -> null }
        look(Wake.NETWORK)
        val points = core.points.sortedBy { Instant.parse(it.text("at")!!) }
        assertEquals(listOf("平常 0", "平常 0", "离开甲 300", "进入乙 5000", "平常 5000"), points.map(::said))
        assertEquals(points.size, points.map { it.text("id") }.toSet().size)
    }

    private class Way(val name: String, val stop: suspend Scene.() -> Unit)

    @Test
    fun `关掉、退出、失效：正在取的不再存回来，围栏、Wi-Fi、闹钟都停；重新打开时头一次只悄悄记`() = listOf(
        Way("关掉") { reporter.turn(false) },
        Way("退出登录") { stage.repo.logout() },
        Way("登录失效") {
            core.token = "换掉了"
            stage.repo.abort("c")
        },
    ).forEach { way ->
        scene(from = 0) {
            wifi("甲网")
            val slow = CompletableDeferred<Fix?>()
            phone.fix = { slow.await() }
            phone.wifi.value = listOf("乙网")
            reporter.look(Wake.WIFI)
            eventually { phone.fixes.size == 3 }
            way.stop(this)
            slow.complete(spot(5000))
            idle()
            assertEquals(way.name, emptyList<String>(), got())
            assertEquals(way.name, 0, Ledger(phone.folder).points.size)
            assertEquals(way.name, 0, phone.fences.size)
            assertFalse(way.name, phone.watching)
            assertNull(way.name, phone.next)
            assertEquals("${way.name}：${if (way.name == "关掉") "地点留着给界面" else "地点也清掉"}", if (way.name == "关掉") 2 else null, reporter.places.value?.size)
            assertEquals(way.name, if (way.name == "关掉") 2 else null, Ledger(phone.folder).places?.size)
            // 停下以后围栏还说话，不理
            fence(leave = true, "甲")
            assertNull(way.name, phone.next)
            if (way.name != "关掉") return@scene
            at(5000)
            reporter.turn(true)
            idle()
            assertEquals(listOf("平常 5000"), got().distinct())
            assertEquals(2, phone.fences.size)
        }
    }

    @Test
    fun `清空：正在取的丢掉，地点、在里在外、围栏不动`() = scene(from = 0) {
        wifi("甲网")
        assertTrue(reporter.clear().isSuccess)
        got()
        assertEquals(2, phone.fences.size)
        wifi()
        at(300)
        pass(1.minutes)
        assertEquals("离开甲 300", said(core.points.single()))
    }

    // ---- 围栏的登记 ----

    @Test
    fun `没有标记的地点时，不登记围栏、不看 Wi-Fi；标了才开，删光了就停`() = stage {
        val phone = FakePhone()
        this.phone = phone
        Scene(this, phone).run {
            reporter.turn(true)
            idle()
            assertEquals(0, phone.fenced.get())
            assertFalse(phone.watching)
            core.mark("甲", 0, "甲网")
            assertNull(reporter.refresh())
            idle()
            assertEquals(listOf("甲"), phone.fences.map { it.id })
            assertTrue(phone.watching)
            assertNull(reporter.remove("甲"))
            idle()
            assertEquals(0, phone.fences.size)
            assertFalse(phone.watching)
        }
    }

    @Test
    fun `围栏丢了重新登记，自己取一次；没登记上的每隔几分钟再试，不再多取`() = scene {
        val times = phone.fenced.get()
        phone.fenceable = { false }
        reporter.unfenced()
        look(Wake.FENCE)
        assertEquals(listOf("平常 50000"), got())
        repeat(2) {
            phone.pass(5.minutes)
            look(Wake.BEAT)
        }
        assertEquals(times + 3, phone.fenced.get())
        phone.fenceable = { true }
        repeat(2) {
            phone.pass(5.minutes)
            look(Wake.BEAT)
        }
        assertEquals(times + 4, phone.fenced.get())
        assertEquals(emptyList<String>(), got())
        // 关了系统的定位就作废了，开回来再登记
        phone.located = false
        look(Wake.LOCATION)
        assertEquals(times + 4, phone.fenced.get())
        phone.located = true
        look(Wake.LOCATION)
        assertEquals(times + 5, phone.fenced.get())
        assertEquals(listOf("平常 50000"), got())
    }

    @Test
    fun `地点挪了、多了：重新登记，那一处重新认；只改名称的不动`() = scene(from = 0) {
        val times = phone.fenced.get()
        core.places["甲"] = JsonObject(core.places.getValue("甲") + obj("name" to "新名字"))
        reporter.refresh()
        idle()
        assertEquals("新名字", reporter.places.value!!.first { it.id == "甲" }.name)
        assertEquals(times, phone.fenced.get())
        core.mark("丙", 9000, "丙网")
        reporter.refresh()
        idle()
        assertEquals(times + 1, phone.fenced.get())
        assertEquals(3, phone.fences.size)
        assertEquals(listOf("平常 0"), got())
        // 甲还记着在里面
        at(400)
        fence(leave = true, "甲")
        assertEquals(listOf("离开甲 400"), got())
    }

    // ---- 给界面的 ----

    @Test
    fun `标记此刻的位置：直接算在里面，不报进入，那次的位置照平常的报`() = stage {
        val phone = FakePhone()
        this.phone = phone
        Scene(this, phone).run {
            at(30)
            reporter.turn(true)
            idle()
            got()
            phone.wifi.value = listOf("家里的")
            at(10, accuracy = 35)
            val here = reporter.here()!!
            assertEquals(35.0, here.accuracy, 0.0)
            assertEquals("家里的", reporter.wifi())
            val at = phone.wall
            phone.pass(2.minutes)
            assertNull(reporter.add(here, "家", listOf("家里的")))
            idle()
            assertEquals("家" to listOf("家里的"), reporter.places.value!!.single().let { it.name to it.wifi })
            assertEquals(listOf("平常 10"), got())
            assertEquals("写的是取得的时候", at - 200.milliseconds, Instant.parse(core.points.last().text("at")!!))
            look(Wake.WIFI)
            assertEquals("连着也不报进入", emptyList<String>(), got())
            wifi()
            at(300)
            pass(1.minutes)
            assertEquals(listOf("离开place-1 300"), got())
            lost()
            assertNull(reporter.here())
        }
    }

    @Test
    fun `改名称、Wi-Fi：坐标、半径、常住照原来的带回去；改掉的 Wi-Fi 不当成断了`() = scene(from = 0) {
        wifi("甲网")
        core.places["甲"] = JsonObject(core.places.getValue("甲") + obj("radius" to 180))
        assertNull(reporter.edit("甲", "公司", emptyList()))
        idle()
        val sent = core.last("PUT /api/location/places/%E7%94%B2").json()
        assertEquals(core.places.getValue("甲").filterKeys { it != "id" }.keys, sent.keys)
        assertEquals("公司", sent.text("name"))
        assertEquals("180.0", sent.getValue("radius").toString())
        assertEquals("true", sent.getValue("resident").toString())
        got()
        assertEquals(emptyList<Double>(), times(30.minutes))
    }

    @Test
    fun `出错分得清：同名、满了、连不上、别的；没有了的算删成了`() = scene {
        fun refuse(code: String?, status: Int) {
            core.override = { call, _ -> if ("places" in call) FakeCore.answer(obj("error" to "不行", "code" to code), status) else null }
        }
        val here = reporter.here()!!
        assertEquals(Trouble.DUPLICATE, reporter.add(here, "甲 的名字", emptyList()))
        refuse("full", 409)
        assertEquals(Trouble.FULL, reporter.add(here, "丙", emptyList()))
        refuse(null, 500)
        assertEquals(Trouble.OTHER, reporter.remove("甲"))
        assertEquals(2, reporter.places.value!!.size)
        core.override = { _, _ -> null }
        core.places -= "甲"
        assertNull(reporter.remove("甲"))
        assertEquals(listOf("乙"), reporter.places.value!!.map { it.id })
        core.web.close()
        assertEquals(Trouble.OFFLINE, reporter.edit("乙", "丁", emptyList()))
    }

    @Test
    fun `正在取地点列表时改了，取回来的旧的不会盖掉`() = scene {
        val gate = core.gate()
        val old = FakeCore.answer(obj("interval" to core.interval, "places" to core.places.values.toList()))
        var first = true
        core.override = { call, _ -> if (call == "GET /api/location" && first) old.also { first = false; gate.pass() } else null }
        val refreshing = stage.scope.async { reporter.refresh() }
        eventually { gate.waiting }
        val removing = stage.scope.async { reporter.remove("甲") }
        delay(50)
        gate.open()
        refreshing.await()
        removing.await()
        assertEquals(listOf("乙"), reporter.places.value!!.map { it.id })
    }

    // ---- 不留痕迹 ----

    @Test
    fun `记录里没有坐标、地点、名称；坐标不经 toString 出去`() = scene(from = 0) {
        wifi("甲网")
        wifi()
        pass(1.minutes)
        wifi("甲网")
        at(500)
        pass(59.minutes)
        wifi()
        at(300)
        fence(leave = true, "甲", meters = 200)
        pass(2.minutes)
        val lines = phone.diary.listFiles().orEmpty().flatMap { it.readLines() }.map { parse(it) as JsonObject }
        fun of(kind: String) = lines.filter { it.text("kind") == kind }
        assertEquals(1.minutes.inWholeMilliseconds, of("wifi").single().number("away"))
        assertEquals("in", of("look").first().text("side"))
        assertEquals("both", of("move").single().text("by"))
        assertEquals("false", of("drift").single().getValue("far").toString())
        val known = setOf(
            "kind", "by", "late", "took", "ok", "count", "newest", "oldest", "ms", "awake", "killed", "rebooted",
            "away", "step", "side", "leave", "wait", "far",
        )
        assertEquals(emptySet<String>(), lines.flatMap { it.keys }.toSet() - known)
        val text = lines.toString() + Ledger(phone.folder).run { "$track $places $points" } + reporter.places.value + reporter.here()
        assertFalse(text, "甲网" in text || "名字" in text || "12.0" in text || "34.0" in text)
    }

    @Test
    fun `读得了 0-4 存下的；存着的点还在`() {
        val folder = FakePhone.tempFolder()
        File(folder, "reports").writeText(
            """{"on":true,"last":{"boot":3,"up":17000000,"wall":1800000000000}}
            |{"id":"p1","at":"2027-01-15T01:00:00Z","latitude":10.0,"longitude":20.0,"accuracy":12.5,"reason":"scheduled"}
            |""".trimMargin(),
        )
        val old = Ledger(folder)
        assertTrue(old.plan.on)
        assertNotNull(old.plan.last)
        assertNull(old.places)
        assertEquals(listOf("p1"), old.points.map { it.id })
    }
}
