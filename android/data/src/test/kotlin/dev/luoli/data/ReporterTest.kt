package dev.luoli.data

import java.io.File
import kotlin.time.Duration.Companion.days
import kotlin.time.Duration.Companion.hours
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.minutes
import kotlin.time.Duration.Companion.seconds
import kotlin.time.Instant
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.double
import mockwebserver3.MockResponse
import okhttp3.Protocol
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private const val POST = "POST /api/location/points"

/** 位置上报：什么时候报、存着的怎么发、停下以后留不留东西 */
class ReporterTest {
    private fun JsonObject.number() = (getValue("latitude") as JsonPrimitive).double.toInt() - 10
    private fun FakeCore.got() = points.map { it.number() }
    /** 各次发的是哪几个点 */
    private fun FakeCore.batches() = calls.filter { it.first == POST }
        .map { (_, request) -> (request.json()["points"] as JsonArray).map { (it as JsonObject).text("id")!! } }
    private val status = { code: Int -> FakeCore.answer(obj("error" to "不收"), code) }

    private fun FakePhone.stored() = File(folder, "reports").readLines().mapNotNull { parse(it) as? JsonObject }.filter { "id" in it }

    /** 没有在做的了 */
    private suspend fun Stage.idle() {
        delay(20)
        eventually("都做完") { phone!!.held.get() == 0 }
    }

    private suspend fun Stage.look(by: Wake = Wake.ALARM) {
        repo.reporter!!.look(by)
        idle()
    }

    /** 打开了开关、报过第一次的场面。之后的点从 2 数起 */
    private fun reporting(front: Boolean = false, run: suspend Stage.(FakePhone) -> Unit) = stage {
        val phone = FakePhone()
        this.phone = phone
        if (front) online()
        repo.reporter!!.turn(true)
        idle()
        assertEquals(listOf(1), core.got())
        run(phone)
    }

    // ---- 什么时候报 ----

    @Test
    fun `开关不在界面的线程上写文件；界面关掉了也做完`() = stage {
        val phone = FakePhone()
        this.phone = phone
        // 界面的线程：点了开关马上就关掉界面
        CoroutineScope(Dispatchers.Unconfined).launch { repo.reporter!!.turn(true) }.cancel()
        eventually("打开了") { repo.reporter!!.on.value && phone.asker != null }
        assertTrue(phone.asker !== java.lang.Thread.currentThread())
        idle()
        assertEquals(listOf(1), core.got())
    }

    @Test
    fun `打开时马上报一次，之后每 60 分钟一次；没到时候被叫醒不多报`() = reporting { phone ->
        assertEquals(60.minutes, phone.next)
        assertTrue(phone.serving)
        val point = core.points.single()
        assertEquals("scheduled", point.text("reason"))
        // 取得位置的时刻，不是发出的
        assertEquals(phone.wall - 200.milliseconds, Instant.parse(point.text("at")!!))

        phone.pass(30.minutes)
        Wake.entries.forEach { look(it) }
        assertEquals(1, phone.fixes.size)
        assertEquals(30.minutes, phone.next)
        phone.pass(30.minutes)
        look()
        assertEquals(listOf(1, 2), core.got())
        assertEquals(60.minutes, phone.next)
    }

    @Test
    fun `被系统压过几小时，醒来只补一次，下一次从这次算起`() = reporting { phone ->
        phone.pass(5.hours)
        look(Wake.OPEN)
        look()
        assertEquals(listOf(1, 2), core.got())
        assertEquals(60.minutes, phone.next)
    }

    @Test
    fun `重启以后接着算：没到时候就再约，过了就报；开关、待发的都在`() = stage {
        val phone = FakePhone()
        this.phone = phone
        core.override = { call, _ -> if (call == POST) status(503) else null }
        repo.reporter!!.turn(true)
        idle()
        val id = phone.stored().single().text("id")
        core.override = { _, _ -> null }

        phone.reboot(off = 20.minutes)
        // 另起一个进程：只有存下的那些
        val again = HttpLuoliRepository(core.url, cookies, scope, Timing(), phone)
        assertTrue(again.reporter!!.on.value)
        again.reporter.look(Wake.BOOT)
        idle()
        assertEquals(40.minutes, phone.next)
        assertEquals(listOf(id), core.points.map { it.text("id") })
        phone.reboot(off = 3.hours)
        HttpLuoliRepository(core.url, cookies, scope, Timing(), phone).reporter!!.look(Wake.BOOT)
        eventually { core.points.size == 2 }
    }

    @Test
    fun `没取到的 10 分钟后再试；到了时限就不等了，之后才到的不要`() = stage {
        val phone = FakePhone()
        this.phone = phone
        fix = .1.seconds
        val late = CompletableDeferred<Fix>()
        phone.fix = { late.await() }
        repo.reporter!!.turn(true)
        idle()
        assertEquals(10.minutes, phone.next)
        late.complete(FakePhone.place(1))
        delay(50)
        assertEquals(0, core.count(POST))
        // 坏的坐标也算没取到
        phone.fix = { Fix(Double.NaN, 0.0, 1.0, 0.seconds) }
        phone.pass(10.minutes)
        look()
        assertEquals(60.minutes, phone.next)
        phone.fix = { FakePhone.place(3) }
        phone.pass(60.minutes)
        look()
        assertEquals(listOf(3), core.got())
        assertEquals(60.minutes, phone.next)
    }

    @Test
    fun `取到一半被关掉，再起来也会补`() = stage {
        val phone = FakePhone()
        this.phone = phone
        phone.fix = { awaitCancellation() }
        repo.reporter!!.turn(true)
        eventually { phone.fixes.size == 1 }
        phone.fix = { FakePhone.place(2) }
        phone.pass(10.minutes)
        HttpLuoliRepository(core.url, cookies, scope, Timing(), phone).reporter!!.look(Wake.SERVICE)
        eventually { core.got() == listOf(2) }
    }

    @Test
    fun `间隔照核心服务的：发完顺手取一次，改短了马上报，到时自己恢复`() = reporting { phone ->
        phone.pass(20.minutes)
        core.interval = obj("minutes" to 15, "until" to (kotlin.time.Clock.System.now() + 2.hours).toString(), "by" to "assistant")
        // 在后台不知道，下一次上报才取到
        look()
        assertEquals(40.minutes, phone.next)
        phone.pass(40.minutes)
        look()
        assertEquals(15.minutes, phone.next)
        // 没有再去取，两小时后自己照 60 分钟
        core.override = { call, _ -> if (call == "GET /api/location") status(503) else null }
        phone.pass(2.hours)
        look()
        assertEquals(60.minutes, phone.next)
    }

    @Test
    fun `在前台收到 location 事件就重新取间隔，已经过了的马上报`() = reporting(front = true) { phone ->
        phone.pass(20.minutes)
        core.interval = obj("minutes" to 30)
        core.push("location", obj())
        eventually { phone.next == 10.minutes }
        core.interval = obj("minutes" to 5)
        core.push("location", obj())
        eventually { core.got() == listOf(1, 2) }
        eventually { phone.next == 5.minutes }
    }

    // ---- 三样少一样就停 ----

    @Test
    fun `权限没了就停掉服务和闹钟，待发的留着；给回来接着报`() = reporting { phone ->
        core.override = { call, _ -> if (call == POST) status(503) else null }
        phone.pass(60.minutes)
        look()
        phone.allowed = false
        look(Wake.SERVICE)
        assertFalse(phone.serving)
        assertNull(phone.next)
        assertEquals(1, phone.stored().size)
        assertTrue(repo.reporter!!.on.value)
        core.override = { _, _ -> null }
        phone.allowed = true
        phone.pass(2.hours)
        look(Wake.OPEN)
        assertTrue(phone.serving)
        assertEquals(setOf(1, 2, 3), core.got().toSet())
    }

    @Test
    fun `进程是闹钟叫起来的：等登录读出来再报；没有登录就停下，存着的丢掉`() = stage {
        val phone = FakePhone()
        this.phone = phone
        repo.reporter!!.turn(true)
        idle()
        phone.pass(60.minutes)
        val slow = object : CookieStore {
            override suspend fun load() = cookies.value.also { delay(200) }
            override suspend fun save(cookie: String?) {}
        }
        HttpLuoliRepository(core.url, slow, scope, Timing(), phone).reporter!!.look(Wake.ALARM)
        eventually { core.got() == listOf(1, 2) }

        core.override = { call, _ -> if (call == POST) status(503) else null }
        phone.pass(60.minutes)
        look()
        assertEquals(1, phone.stored().size)
        HttpLuoliRepository(core.url, MemoryCookies(), scope, Timing(), phone).reporter!!.look(Wake.ALARM)
        assertFalse(phone.serving)
        assertEquals(0, phone.stored().size)
    }

    // ---- 存着再发 ----

    @Test
    fun `发不出去的留着，下一次整批再发，id 不变；定时来看的那一下不发`() = reporting { phone ->
        // 收下了，回应却丢在路上
        core.override = { call, request ->
            if (call == POST) MockResponse.Builder().code(502).build().also { core.takePoints(request) } else null
        }
        repeat(2) {
            phone.pass(60.minutes)
            look()
        }
        val tried = core.count(POST)
        look(Wake.BEAT)
        assertEquals("不反复试", tried, core.count(POST))
        core.override = { _, _ -> null }
        look(Wake.NETWORK)
        assertEquals(listOf(1, 2, 3), core.got())
        val (first, second) = core.batches().let { it[1].single() to it[2] }
        assertEquals("头一次没发成的还是那个 id", first, second.first())
        assertEquals(second, core.batches().last())
        assertEquals(0, phone.stored().size)
    }

    @Test
    fun `正卡在旧的网络上时换了网络，前一次一失败就再发一次，只多一次`() = reporting { phone ->
        val gate = core.gate()
        core.override = { call, _ -> if (call == POST) status(503).also { gate.pass() } else null }
        phone.pass(60.minutes)
        repo.reporter!!.look(Wake.ALARM)
        eventually { gate.waiting }
        repeat(3) { repo.reporter!!.look(Wake.NETWORK) }
        delay(50)
        gate.open()
        idle()
        assertEquals(1 + 2, core.count(POST))
        core.override = { _, _ -> null }
        look(Wake.NETWORK)
        assertEquals(listOf(1, 2), core.got())
    }

    @Test
    fun `400 先丢掉比现在晚 5 分钟以上的再发一次，仍是 400 就留着`() = reporting { phone ->
        core.override = { call, _ -> if (call == POST) status(400) else null }
        phone.wall += 3.hours // 手机的钟快过
        phone.pass(60.minutes)
        look()
        phone.wall -= 3.hours
        phone.pass(60.minutes)
        val before = core.count(POST)
        look()
        val batches = core.batches().drop(before)
        assertEquals(listOf(2, 1), batches.map { it.size })
        assertEquals("留下的是钟准以后取的", listOf(3), phone.stored().map { it.number() })
        core.override = { _, _ -> null }
        look(Wake.OPEN)
        assertEquals(listOf(1, 3), core.got())
    }

    @Test
    fun `一批最多 500 个，依次发；超过 30 天的丢掉`() = reporting { phone ->
        core.override = { call, _ -> if (call == POST) status(503) else null }
        phone.pass(60.minutes)
        look()
        val sample = phone.stored().single()
        fun line(n: Int, at: Instant) = JsonObject(sample + obj("id" to "p$n", "at" to at.toString())).toString()
        val file = File(phone.folder, "reports")
        file.appendText((1..1100).joinToString("") { line(it, phone.wall - 29.days) + "\n" })
        file.appendText((1101..1110).joinToString("") { line(it, phone.wall - 31.days) + "\n" })
        val before = core.count(POST)
        var most = 0
        val open = java.util.concurrent.atomic.AtomicInteger()
        core.override = { call, _ ->
            if (call == POST) {
                most = maxOf(most, open.incrementAndGet())
                java.lang.Thread.sleep(30)
                open.decrementAndGet()
            }
            null
        }
        val again = HttpLuoliRepository(core.url, cookies, scope, Timing(), phone).reporter!!
        // 几处一起叫，同一时刻也只发一批
        listOf(Wake.BOOT, Wake.SERVICE, Wake.NETWORK).map { scope.launch { again.look(it) } }.forEach { it.join() }
        eventually { core.points.size == 1 + 1101 }
        idle()
        assertEquals(listOf(500, 500, 101), core.batches().drop(before).map { it.size })
        assertEquals(1, most)
        assertEquals(0, phone.stored().size)
    }

    @Test
    fun `写到一半的、读不懂的只丢那一行`() = reporting { phone ->
        core.override = { call, _ -> if (call == POST) status(503) else null }
        repeat(2) {
            phone.pass(60.minutes)
            look()
        }
        val file = File(phone.folder, "reports")
        val whole = file.readText()
        // 新的写到一半被关掉：旁边那个文件不完整，原来的还在
        File(phone.folder, "reports.new").writeText(whole.take(40))
        file.writeText(whole.dropLast(30) + "\n")
        val again = HttpLuoliRepository(core.url, cookies, scope, Timing(), phone).reporter!!
        assertTrue(again.on.value)
        core.override = { _, _ -> null }
        again.look(Wake.BOOT)
        eventually { core.got() == listOf(1, 2) }
        // 头一行坏了，点还在
        file.writeText(whole.drop(10))
        assertEquals(2, Ledger(phone.folder).points.size)
    }

    @Test
    fun `在后台发之前换新的连接；前台的实时事件不断，没发完的话也不断`() {
        reporting { phone ->
            val old = core.last(POST).connectionIndex
            phone.pass(60.minutes)
            look()
            assertTrue(core.last(POST).connectionIndex != old)
        }
        stage {
            core.web.protocols = listOf(Protocol.H2_PRIOR_KNOWLEDGE)
            tune = { protocols(listOf(Protocol.H2_PRIOR_KNOWLEDGE)) }
            val phone = FakePhone()
            this.phone = phone
            core.conversation("c")
            online()
            repo.reporter!!.turn(true)
            repo.link.until { it == Link.Online }
            idle()
            val events = core.count("GET /api/events")
            val gate = core.gate()
            core.override = { call, request -> if (call == "POST /api/chat") core.chat(request.json()).also { gate.pass() } else null }
            val said = scope.async { repo.send("c", "你好", emptyList()) }
            eventually { gate.waiting }
            val links = mutableListOf<Link>()
            val watching = scope.launch { repo.link.collect { links += it } }
            phone.pass(60.minutes)
            look()
            assertEquals(2, core.points.size)
            assertTrue(said.isActive)
            gate.open()
            assertEquals(Sent("c", 1), said.await().getOrThrow())
            assertEquals("没有去翻历史", 0, core.count("GET /api/conversations/c/messages"))
            assertEquals(events, core.count("GET /api/events"))
            assertEquals(listOf<Link>(Link.Online), links)
            watching.cancel()
        }
    }

    // ---- 停下以后不留东西 ----

    /** 停下的几种办法。[then] 是停下以后开关应该是什么 */
    private class Way(val name: String, val then: Boolean, val stop: suspend Stage.() -> Unit)
    private val ways = listOf(
        Way("关掉", false) { repo.reporter!!.turn(false) },
        Way("清空", true) { assertTrue(repo.reporter!!.clear().isSuccess) },
        Way("退出登录", true) { repo.logout() },
        Way("登录失效", true) {
            core.token = "换掉了"
            repo.abort("c")
        },
    )

    @Test
    fun `正在取的那一个，停下以后到了也不要`() = ways.forEach { way ->
        reporting { phone ->
            val arrived = CompletableDeferred<Fix>()
            phone.fix = { arrived.await() }
            phone.pass(60.minutes)
            repo.reporter!!.look(Wake.ALARM)
            eventually { phone.fixes.size == 2 }
            way.stop(this)
            arrived.complete(FakePhone.place(2))
            idle()
            assertEquals(way.name, 1, core.count(POST))
            assertEquals(way.name, 0, phone.stored().size)
            assertEquals(way.name, way.then, repo.reporter!!.on.value)
            // 清空以后照常报，丢掉的那个算没取到，过一会儿再取一个
            assertEquals(way.name, if (way.name == "清空") 10.minutes else null, phone.next)
        }
    }

    /** 手机不理会取消、照样交回来的，也不能要 */
    @Test
    fun `取到了、正要存的时候停下，也不存`() = ways.forEach { way ->
        reporting { phone ->
            phone.fix = {
                way.stop(this)
                FakePhone.place(2)
            }
            phone.pass(60.minutes)
            look()
            assertEquals(way.name, 1, core.count(POST))
            assertEquals(way.name, 0, phone.stored().size)
        }
    }

    @Test
    fun `她要的那一个正在取时停下，到了也不要`() = ways.forEach { way ->
        reporting(front = true) { phone ->
            eventually { core.asksUs() }
            repo.link.until { it == Link.Online }
            val arrived = CompletableDeferred<Fix>()
            phone.fix = { arrived.await() }
            core.push("location-request", obj("id" to "r-1"))
            eventually { phone.fixes.lastOrNull() == true }
            way.stop(this)
            arrived.complete(FakePhone.place(2))
            idle()
            assertEquals(way.name, 1, core.count(POST))
            assertEquals(way.name, 0, phone.stored().size)
        }
    }

    @Test
    fun `正在发的，停下以后不再发，也不留着`() = ways.forEach { way ->
        reporting { phone ->
            // 一直没有回应
            val gate = core.gate()
            core.override = { call, _ -> if (call == POST) status(503).also { gate.pass() } else null }
            phone.pass(60.minutes)
            repo.reporter!!.look(Wake.ALARM)
            eventually { gate.waiting }
            way.stop(this)
            gate.open()
            idle()
            assertEquals(way.name, 0, phone.stored().size)
            core.override = { _, _ -> null }
            look(Wake.NETWORK)
            assertEquals(way.name, 2, core.count(POST))
        }
    }

    @Test
    fun `清空：先丢掉手机上的，再告诉核心服务；没告诉成也丢了，开关关着也能清`() = reporting { phone ->
        core.override = { call, _ -> if (call == POST) status(503) else null }
        phone.pass(60.minutes)
        look()
        assertEquals(1, phone.stored().size)
        core.override = { call, _ ->
            assertEquals("告诉之前就丢了", 0, phone.stored().size)
            if (call.startsWith("DELETE")) MockResponse.Builder().code(502).build() else null
        }
        suspend fun unreached() = (repo.reporter!!.clear().exceptionOrNull() as LuoliException).unreached
        assertTrue("反向代理说它不在", unreached())
        core.override = { _, _ -> status(500) }
        assertFalse("它自己回了错", unreached())
        assertEquals(listOf(1), core.got())
        core.override = { _, _ -> null }
        repo.reporter!!.turn(false)
        assertTrue(repo.reporter!!.clear().isSuccess)
        assertEquals(emptyList<Int>(), core.got())
        // 之后照常
        repo.reporter!!.turn(true)
        idle()
        assertEquals(1, core.points.size)
    }

    @Test
    fun `发的时候登录失效：停下，丢掉待发的；重新登录以后接着报`() = reporting { phone ->
        core.token = "换掉了"
        phone.pass(60.minutes)
        look()
        assertEquals(Link.SignedOut(expired = true), repo.link.until { it is Link.SignedOut })
        assertFalse(phone.serving)
        assertEquals(0, phone.stored().size)
        assertTrue(repo.reporter!!.on.value)
        look()
        assertEquals(2, core.count(POST))

        core.token = "token-3"
        assertEquals(LoginResult.Ok, repo.login(FakeCore.PASSWORD))
        eventually { core.points.size == 2 }
        eventually { phone.serving }
    }

    // ---- 她要此刻的位置 ----

    private fun FakeCore.asksUs() = last("GET /api/events").url.queryParameter("location") == "1"

    @Test
    fun `她要时马上取一次报回去，不影响定时的`() = reporting(front = true) { phone ->
        eventually { core.asksUs() }
        repo.link.until { it == Link.Online }
        // 头像是连上以后另外取的，等它取完，不然没有空着的连接
        eventually { core.count("GET /api/avatars") == core.count("GET /api/events") }
        delay(50)
        phone.pass(20.minutes)
        val old = core.calls.map { it.second.connectionIndex }
        core.push("location-request", obj("id" to "r-1"))
        eventually { core.points.size == 2 }
        assertEquals("requested", core.points.last().text("reason"))
        assertEquals(listOf(false, true), phone.fixes.toList())
        assertTrue("不多花时间换连接", core.last(POST).connectionIndex in old)
        look()
        assertEquals(40.minutes, phone.next)
    }

    @Test
    fun `能不能报位置变了就重新连一次说清楚；关着、没有权限、关了定位时不说能报`() = reporting(front = true) { phone ->
        suspend fun expect(what: String, able: Boolean) {
            eventually(what) { core.asksUs() == able }
            repo.link.until { it == Link.Online }
        }
        expect("打开", true)
        phone.located = false
        look(Wake.OPEN)
        expect("关了系统的定位", false)
        phone.located = true
        look(Wake.OPEN)
        expect("开回来", true)
        phone.allowed = false
        look(Wake.OPEN)
        expect("收回权限", false)
        val times = core.count("GET /api/events")
        look(Wake.OPEN)
        assertEquals("没变就不重新连", times, core.count("GET /api/events"))
        phone.allowed = true
        look(Wake.OPEN)
        expect("给回来", true)
        repo.reporter!!.turn(false)
        expect("关掉", false)
        // 晚到的请求也不理
        core.push("location-request", obj("id" to "r-2"))
        delay(50)
        assertEquals(1, core.points.size)
    }

    // ---- 调数的记录 ----

    @Test
    fun `记录里只有次数和时长；停住过的记下来，关着的那段不算`() = reporting { phone ->
        fun lines() = phone.diary.listFiles().orEmpty().sorted().flatMap { it.readLines() }.map { parse(it) as JsonObject }
        fun JsonObject.long(key: String) = number(key)
        val first = lines().single { it.text("kind") == "fix" }
        assertNull("打开时那次没有晚不晚", first["late"])

        phone.pass(63.minutes)
        phone.asleep += 50.minutes
        look()
        val fix = lines().last { it.text("kind") == "fix" }
        assertEquals(3.minutes.inWholeMilliseconds, fix.long("late"))
        assertEquals("alarm", fix.text("by"))
        val quiet = lines().single { it.text("kind") == "quiet" }
        assertEquals(63.minutes.inWholeMilliseconds, quiet.long("ms"))
        assertEquals(13.minutes.inWholeMilliseconds, quiet.long("awake"))
        assertEquals(1L, lines().last { it.text("kind") == "sent" }.long("count"))

        repeat(5) {
            phone.pass(5.minutes)
            look(Wake.BEAT)
        }
        repo.reporter!!.turn(false)
        phone.pass(5.hours)
        repo.reporter!!.turn(true)
        idle()
        assertEquals("一直有动静、关着的都不记", 1, lines().count { it.text("kind") == "quiet" })
        // 只有这几样，都是次数、时长和代号
        val known = setOf("kind", "by", "late", "took", "ok", "count", "newest", "oldest", "ms", "awake", "killed", "rebooted")
        assertEquals(emptySet<String>(), lines().flatMap { it.keys }.toSet() - known)
        assertTrue("时长都不长，不是哪一刻", lines().flatMap { it.keys.mapNotNull(it::long) }.all { it < 30.days.inWholeMilliseconds })
    }

    @Test
    fun `记录留 30 天；不给地方就不记`() {
        val folder = FakePhone.tempFolder()
        val old = File(folder, "2020-01-01.jsonl").apply { writeText("{}") }
        val other = File(folder, "别的").apply { writeText("") }
        Diary(folder, File(folder, "pulse")).add(FakePhone().now(), "fix", "ok" to true)
        assertFalse(old.exists())
        assertTrue(other.exists())
        assertEquals(1, folder.listFiles()!!.count { it.name.endsWith(".jsonl") })
        Diary(null, File(folder, "pulse")).add(FakePhone().now(), "fix", "ok" to true)
    }

    @Test
    fun `坐标、地址、cookie 不进异常的文字和 toString`() = reporting { phone ->
        core.override = { call, _ -> if (call == POST) status(503) else null }
        phone.pass(60.minutes)
        look()
        val said = "${FakePhone.place(2)} ${Ledger(phone.folder).points}"
        assertFalse(said, "12.0" in said || "12.5" in said)
        core.web.close()
        val error = repo.reporter!!.clear().exceptionOrNull()!!.stackTraceToString()
        assertFalse(":${core.web.port}" in error || "token-1" in error)
    }
}
