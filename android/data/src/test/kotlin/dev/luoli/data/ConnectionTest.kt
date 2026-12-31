package dev.luoli.data

import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import mockwebserver3.MockResponse
import okhttp3.Protocol
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** 登录、实时事件的连接、断线重连、历史怎么补 */
class ConnectionTest {
    private fun Thread.texts() = messages.map {
        when (it) {
            is ThreadItem.Person -> it.text
            is ThreadItem.Her -> it.text
            is ThreadItem.Note -> it.text
        }
    }

    // ---- 登录 ----

    @Test
    fun `没有登录时不连；登录以后带着 cookie 连，回应里有新的就换掉`() = stage(signedIn = false) {
        // 读登录在另一个线程上，先扣住，看清了还没读出来时的样子再放开
        val read = CompletableDeferred<Unit>()
        cookies.reading = { read.await() }
        assertEquals(Link.Starting, repo.link.value)
        repo.connect()
        read.complete(Unit)
        assertEquals(Link.SignedOut(expired = false), repo.link.until { it != Link.Starting })
        assertEquals(true, repo.passwordSet())
        core.passwordSet = false
        assertEquals(false, repo.passwordSet())
        core.override = { _, _ -> MockResponse.Builder().code(502).build() }
        assertEquals("代理后面没有人，说不准", null, repo.passwordSet())
        core.override = { _, _ -> null }
        assertEquals(LoginResult.Rejected(Refusal.WRONG, "密码错误", null), repo.login("wrong"))
        assertEquals(Link.SignedOut(expired = false), repo.link.value)
        assertEquals(0, core.count("GET /api/events"))

        assertEquals(LoginResult.Ok, repo.login(FakeCore.PASSWORD))
        repo.link.until { it == Link.Online }
        assertEquals("__Host-luoli_login=token-1", cookies.value)

        core.override = { call, _ ->
            if (call == "GET /api/avatars") null
            else if (call == "POST /api/chat/c/abort") FakeCore.answer(obj("aborted" to true)).newBuilder()
                .addHeader("Set-Cookie", "other=1; Path=/").addHeader("Set-Cookie", FakeCore.cookie("token-2")).build()
            else null
        }
        repo.abort("c").getOrThrow()
        core.token = "token-2"
        assertEquals("__Host-luoli_login=token-2", cookies.value)
        repo.abort("c").getOrThrow()
    }

    @Test
    fun `被锁时说多久以后再试；连不上、看不懂的回应算连不上`() = stage(signedIn = false) {
        core.override = { _, _ ->
            FakeCore.answer(obj("error" to "尝试次数过多，请稍后再试", "code" to "locked"), 429).newBuilder().addHeader("Retry-After", "840").build()
        }
        assertEquals(LoginResult.Rejected(Refusal.LOCKED, "尝试次数过多，请稍后再试", 840.seconds), repo.login("x"))
        core.override = { _, _ -> FakeCore.answer(obj("error" to "密码登录已暂停，请使用通行密钥或稍后再试", "code" to "paused"), 429) }
        assertEquals(LoginResult.Rejected(Refusal.PAUSED, "密码登录已暂停，请稍后再试", null), repo.login("x"))
        core.override = { _, _ -> FakeCore.answer(obj("error" to "尚未设置密码，请在服务器上运行 pnpm passwd", "code" to "no-password"), 409) }
        assertEquals(LoginResult.Rejected(Refusal.UNSET, "尚未设置密码，请在服务器上运行 pnpm passwd", null), repo.login("x"))
        core.override = { _, _ -> MockResponse.Builder().code(502).body("Bad Gateway").build() }
        assertEquals(LoginResult.Unreachable("无法连接核心服务"), repo.login("x"))
        core.web.close()
        assertEquals(LoginResult.Unreachable("无法连接核心服务"), repo.login("x"))
    }

    @Test
    fun `登录失效：停掉实时事件，清掉数据和 cookie，不再重连`() = stage {
        core.conversation("c")
        core.write("c", "在吗", push = false)
        online()
        val seen = CopyOnWriteArrayList<Thread>()
        val watching = scope.launch { repo.thread("c").collect { seen += it } }
        eventually { seen.lastOrNull()?.texts() == listOf("在吗") }

        core.token = "换掉了"
        assertTrue(repo.abort("c").exceptionOrNull().let { it is LuoliException && it.reason == LuoliException.Reason.SIGNED_OUT })
        assertEquals(Link.SignedOut(expired = true), repo.link.until { it is Link.SignedOut })
        assertNull(repo.conversations.value)
        eventually { seen.last().messages.isEmpty() }
        eventually { cookies.value == null }
        delay(100)
        assertEquals(1, core.count("GET /api/events"))

        // 再登录，正开着的会话自己回来
        core.token = "token-3"
        assertEquals(LoginResult.Ok, repo.login(FakeCore.PASSWORD))
        eventually { seen.last().texts() == listOf("在吗") }
        watching.cancel()
    }

    @Test
    fun `重连时发现登录没了，不再重连`() = stage {
        online()
        core.token = "换掉了"
        core.drop()
        repo.link.until { it is Link.SignedOut }
        delay(100)
        assertEquals(2, core.count("GET /api/events"))
        assertNull(cookies.value)
    }

    @Test
    fun `退出：先在手机上退出，不等核心服务`() = stage {
        online()
        val gate = core.gate()
        core.override = { call, _ -> if (call == "POST /api/auth/logout") null.also { gate.pass() } else null }
        val stored = CompletableDeferred<Unit>()
        cookies.before = { stored.await() }
        val leaving = scope.launch { repo.logout() }
        assertEquals(Link.SignedOut(expired = false), repo.link.until { it is Link.SignedOut })
        // 点退出的那个界面这时就关了：剩下的照样做完
        leaving.cancel()
        stored.complete(Unit)
        eventually { gate.waiting }
        assertNull(repo.conversations.value)
        assertNull(cookies.value)
        assertEquals("__Host-luoli_login=token-1", core.last("POST /api/auth/logout").headers["Cookie"])
    }

    @Test
    fun `退出时正在取的图也停掉，不等它们`() = stage {
        online()
        val gate = core.gate()
        core.override = { call, _ -> if (call.startsWith("GET /api/files")) null.also { gate.pass() } else null }
        val images = (1..8).map { scope.async { repo.image(core.url + "api/files/$it.jpg") } }
        eventually { gate.waiting }
        repo.logout()
        withTimeout(2.seconds) { assertTrue(images.all { it.await().isFailure }) }
    }

    @Test
    fun `重新登录以后，才到的旧回应不影响新的登录`() = stage {
        online()
        val old = FakeCore.answer(obj("error" to "未登录"), 401)
        val renewed = FakeCore.answer(obj("aborted" to true)).newBuilder().addHeader("Set-Cookie", FakeCore.cookie("late")).build()
        listOf("token-2" to renewed, "token-3" to old).forEach { (token, late) ->
            val gate = core.gate()
            core.override = { call, _ -> if (call == "POST /api/chat/c/abort") late.also { gate.pass() } else null }
            val waiting = scope.async { repo.abort("c") }
            eventually { gate.waiting }
            repo.logout()
            core.token = token
            assertEquals(LoginResult.Ok, repo.login(FakeCore.PASSWORD))
            gate.open()
            waiting.await()
            repo.link.until { it == Link.Online }
            assertEquals("__Host-luoli_login=$token", cookies.value)
        }
    }

    @Test
    fun `cookie、密码、地址不进异常的文字`() = stage {
        core.web.close()
        val errors = listOf(repo.abort("c"), repo.send("c", "你好", emptyList()), repo.image(core.url + "api/files/a.jpg"))
        val said = errors.joinToString { it.exceptionOrNull()!!.stackTraceToString() } + repo.login(FakeCore.PASSWORD)
        assertTrue("token-1" !in said && FakeCore.PASSWORD !in said && ":${core.web.port}" !in said)
    }

    @Test
    fun `cookie 只发给核心服务`() = stage {
        assertEquals("图", repo.image(core.url + "api/files/a.jpg").getOrThrow().decodeToString())
        assertEquals("图片不在核心服务上", repo.image("http://${core.web.hostName}:1/api/files/a.jpg").exceptionOrNull()!!.message)
        core.override = { _, _ -> MockResponse.Builder().code(302).addHeader("Location", "http://localhost:${core.web.port}/elsewhere").build() }
        assertTrue(repo.image(core.url + "api/files/a.jpg").isFailure)
        assertEquals(0, core.count("GET /elsewhere"))
    }

    // ---- 连接 ----

    @Test
    fun `从主线程调，不会在主线程上碰网络`() = stage {
        val sockets = WatchedSockets()
        tune = { socketFactory(sockets) }
        core.conversation("c")
        core.write("c", "在吗", push = false)
        online()
        val main = Executors.newSingleThreadExecutor { java.lang.Thread(it, "主线程") }.asCoroutineDispatcher()
        withContext(main) {
            repeat(2) {
                // 池里有空着的连接，重新连时要丢掉它们
                repo.disconnect()
                delay(30)
                repo.connect()
                repo.link.until { it == Link.Online }
            }
            repo.thread("c").until { it.messages.isNotEmpty() }
            repo.markRead("c", 1)
            assertTrue(repo.send("c", "你好", listOf(picture("cat"))).isSuccess)
            repo.abort("c").getOrThrow()
            assertTrue(repo.image(core.url + "api/files/a.jpg").isSuccess)
            repo.logout()
            repo.login(FakeCore.PASSWORD)
            repo.link.until { it == Link.Online }
        }
        main.close()
        assertTrue(sockets.threads.isNotEmpty())
        // 协程会在线程名后面加上自己的编号
        assertEquals(emptyList<String>(), sockets.threads.filter { it.startsWith("主线程") })
    }

    @Test
    fun `重新连时不走旧的连接，哪怕上面还有没完的请求`() = stage {
        // HTTP/2 的几个请求走同一条连接，旧的没反应时，再走它就要一起等到超时
        core.web.protocols = listOf(Protocol.H2_PRIOR_KNOWLEDGE)
        tune = { protocols(listOf(Protocol.H2_PRIOR_KNOWLEDGE)) }
        online()
        val gate = core.gate()
        core.override = { call, _ -> if (call.endsWith("/abort")) null.also { gate.pass() } else null }
        val stuck = scope.async { repo.abort("c") }
        eventually { gate.waiting }
        val old = core.calls.map { it.second.connectionIndex }.toSet()
        repo.disconnect()
        repo.connect()
        repo.link.until { it == Link.Online }
        assertTrue(core.last("GET /api/events").connectionIndex !in old)
        // 旧的上面没完的照样完
        gate.open()
        stuck.await().getOrThrow()
    }

    @Test
    fun `前台自己断线重连时也换一条新的连接；旧的等上面的活完了就关，不留着`() = stage {
        core.web.protocols = listOf(Protocol.H2_PRIOR_KNOWLEDGE)
        val sockets = CountedSockets()
        tune = {
            protocols(listOf(Protocol.H2_PRIOR_KNOWLEDGE))
            socketFactory(sockets)
        }
        online()
        val gate = core.gate()
        core.override = { call, _ -> if (call.endsWith("/abort")) null.also { gate.pass() } else null }
        val stuck = scope.async { repo.abort("c") }
        eventually { gate.waiting }
        val old = core.calls.map { it.second.connectionIndex }.toSet()
        val before = sockets.all.filter { !it.isClosed }
        core.drop()
        eventually { core.count("GET /api/events") == 2 }
        repo.link.until { it == Link.Online }
        assertTrue(core.last("GET /api/events").connectionIndex !in old)
        assertTrue(before.any { !it.isClosed })
        gate.open()
        stuck.await().getOrThrow()
        eventually("旧的连接关掉") { before.all { it.isClosed } }
    }

    @Test
    fun `换了网络：没回应的那句马上去查历史，正在传的图接着传`() = stage {
        core.conversation("c")
        core.conversation("d")
        online()
        // 收下了，回应一直没回来
        val stuck = core.gate()
        val slow = core.gate()
        core.override = { call, request ->
            when (call) {
                "POST /api/chat" -> core.chat(request.json()).also { if (request.json().text("conversationId") == "c") stuck.pass() }
                "POST /api/files" -> null.also { slow.pass() }
                else -> null
            }
        }
        val said = scope.async { repo.send("c", "到哪了", emptyList()) }
        val album = scope.async { repo.send("d", "看", listOf(picture("cat"))) }
        eventually { stuck.waiting && slow.waiting }
        repo.reconnect()
        withTimeout(2.seconds) { assertEquals(Sent("c", 1), said.await().getOrThrow()) }
        assertTrue(album.isActive)
        slow.open()
        assertEquals(Sent("d", 1), album.await().getOrThrow())
        assertEquals(2, core.count("POST /api/chat"))
    }

    @Test
    fun `连上时先换新的会话列表，再说连上了；在后台时换网络不连`() = stage {
        core.conversation("a")
        online()
        core.conversation("b")
        // 不换线程地收：改的那一刻就看得到另一个是什么
        val seen = CopyOnWriteArrayList<Pair<Int, Boolean>>()
        val watching = listOf(
            scope.launch(Dispatchers.Unconfined) { repo.link.collect { seen += repo.conversations.value!!.size to (it == Link.Online) } },
            scope.launch(Dispatchers.Unconfined) { repo.conversations.collect { seen += it!!.size to (repo.link.value == Link.Online) } },
        )
        seen.clear()
        repo.reconnect()
        eventually { seen.lastOrNull() == (2 to true) }
        // 界面照这个次序认哪些是没看过的：没有哪一刻是连上了、列表却还是旧的
        assertEquals(listOf(1 to false, 2 to false, 2 to true), seen.toList())
        watching.forEach { it.cancel() }

        repo.disconnect()
        repo.reconnect()
        delay(100)
        assertEquals(2, core.count("GET /api/events"))
    }

    @Test
    fun `图片下得慢、传得慢时，中止、发消息、重新连都不用等`() = stage {
        core.conversation("c")
        core.conversation("d")
        online()
        val gate = core.gate()
        core.override = { call, _ -> if ("/api/files" in call) null.also { gate.pass() } else null }
        val images = (1..8).map { scope.async { repo.image(core.url + "api/files/$it.jpg") } }
        val album = scope.async { repo.send("d", "", List(8) { picture("$it") }) }
        eventually { core.calls.count { it.first.startsWith("GET /api/files/") } == 5 && core.count("POST /api/files") == 1 }
        withTimeout(2.seconds) {
            repo.abort("c").getOrThrow()
            assertTrue(repo.send("c", "你好", emptyList()).isSuccess)
            core.drop()
            repo.link.until { it is Link.Offline }
            repo.link.until { it == Link.Online }
        }
        assertTrue(images.none { it.isCompleted } && album.isActive)
        gate.open()
        assertTrue(album.await().isSuccess)
        assertTrue(images.all { it.await().isSuccess })
    }

    @Test
    fun `间隔照 1、2、4、8、16、30 秒，连上过就从头数`() = stage {
        assertEquals(listOf(1, 2, 4, 8, 16, 30, 30, 30).map { it.seconds }, (0..7).map(::retryDelay))
        online()
        val since = repo.link
        core.override = { call, _ -> if (call == "GET /api/events") MockResponse.Builder().code(502).build() else null }
        core.drop()
        val first = since.until { it is Link.Offline }
        eventually { pauses.size >= 3 }
        assertEquals(listOf(1, 2, 4).map { it.seconds }, pauses.take(3))
        // 断开的时刻不随重试往后挪
        assertEquals(first, repo.link.value)
        core.override = { _, _ -> null }
        repo.link.until { it == Link.Online }
        pauses.clear()
        core.drop(politely = true)
        eventually { pauses.isNotEmpty() }
        assertEquals(1.seconds, pauses.first())
    }

    @Test
    fun `等着重连时再调 connect 马上连；disconnect 以后不再连`() = stage {
        online()
        pause = { delay(60.seconds) }
        core.drop()
        eventually { pauses.isNotEmpty() }
        repo.connect()
        repo.link.until { it == Link.Online }
        assertEquals(2, core.count("GET /api/events"))

        repo.disconnect()
        assertEquals(Link.Connecting, repo.link.value)
        core.conversation("c")
        core.row("c")
        delay(100)
        assertEquals(emptyList<Conversation>(), repo.conversations.value)
        assertEquals(2, core.count("GET /api/events"))
    }

    @Test
    fun `很久没有心跳就当断了，有心跳就不断`() = stage {
        silence = 400.milliseconds
        online()
        repeat(4) {
            delay(200)
            core.raw(": ping\n\n")
        }
        assertEquals(1, core.count("GET /api/events"))
        eventually { core.count("GET /api/events") == 2 }
    }

    @Test
    fun `会话列表：按时间倒序，跟着推送变，重连后没有了的拿掉`() = stage {
        core.conversation("a", lastAt("08:00"))
        core.conversation("b", lastAt("09:00"))
        assertNull(repo.conversations.value)
        online()
        assertEquals(listOf("b", "a"), repo.conversations.value!!.map { it.id })
        core.row("a", lastAt("10:00"), "unread" to 2)
        assertEquals(2, repo.conversations.until { it!![0].id == "a" }!![0].unread)
        core.remove("b")
        core.conversation("c", lastAt("11:00"))
        core.drop()
        assertEquals(listOf("c", "a"), repo.conversations.until { it!!.size == 2 && it[0].id == "c" }!!.map { it.id })
    }

    private fun lastAt(time: String) = "lastAt" to "2026-01-01T$time:00Z"
    private fun FakeCore.conversation(id: String, field: Pair<String, Any?>) = conversation(id, "web", field)

    @Test
    fun `取列表的途中推来的行更新，不被旧的列表盖掉`() = stage {
        core.conversation("c")
        core.write("c", "旧的", push = false)
        val gate = core.gate()
        core.override = { call, _ ->
            if (call != "GET /api/conversations") null
            else FakeCore.answer(obj("conversations" to listOf(obj("id" to "c", "kind" to "web", "last" to obj("seq" to 1, "role" to "user", "text" to "旧的")))))
                .also { gate.pass() }
        }
        repo.connect()
        eventually { gate.waiting }
        core.write("c", "新的")
        eventually { core.unsent == 0 }
        delay(50)
        gate.open()
        repo.link.until { it == Link.Online }
        assertEquals("新的", repo.conversations.value!!.single().preview!!.text)
    }

    // ---- 历史 ----

    @Test
    fun `断线期间的消息补上，不重不漏；超过一批时整个重取，再往前翻接得上`() = stage {
        core.conversation("c")
        repeat(3) { core.write("c", "旧 ${it + 1}", push = false) }
        online()
        val seen = CopyOnWriteArrayList<Thread>()
        val watching = scope.launch { repo.thread("c").collect { seen += it } }
        eventually { seen.lastOrNull()?.messages?.size == 3 }

        // 没推出来的，就是断开期间的
        core.write("c", "断开时来的", push = false)
        core.write("c", "旧 3 改过", id = "m-3", push = false)
        core.drop()
        eventually { seen.last().texts() == listOf("旧 1", "旧 2", "旧 3 改过", "断开时来的") }

        repo.link.until { it == Link.Online }
        core.override = { call, _ -> if (call == "GET /api/events") MockResponse.Builder().code(502).build() else null }
        core.drop()
        repo.link.until { it is Link.Offline }
        repeat(pageSize + 20) { core.write("c", "新 $it", push = false) }
        // 连上了、缺的还没取回来，又推来一条：先不接上去，不然中间缺一截
        val gate = core.gate()
        core.override = { call, _ -> if (call.endsWith("/messages")) null.also { gate.pass() } else null }
        eventually { gate.waiting }
        repo.link.until { it == Link.Online }
        core.write("c", "刚推来的")
        eventually { repo.conversations.value!!.single().preview?.text == "刚推来的" }
        gate.open()
        eventually { seen.last().messages.last().let { it is ThreadItem.Person && it.text == "刚推来的" } }
        assertEquals(pageSize, seen.last().messages.size)
        assertTrue(seen.last().hasMore)
        repo.loadOlder("c").getOrThrow()
        eventually { seen.last().messages.size == pageSize + 25 }
        assertEquals((1..pageSize + 25).toList(), seen.last().messages.map { it.seq })
        assertEquals(false, seen.last().hasMore)
        // 哪一刻都没有重复的，也没有缺口（这里的序号是连着的）
        seen.forEach { thread ->
            val seqs = thread.messages.map { it.seq }
            assertTrue(seqs.isEmpty() || seqs == (seqs.first()..seqs.last()).toList())
        }
        watching.cancel()
    }

    @Test
    fun `取历史的途中来的消息不丢；没取到时写明，连上以后自己补`() = stage {
        core.conversation("c")
        core.write("c", "一", push = false)
        core.override = { call, _ -> if (call.endsWith("/messages")) FakeCore.answer(obj("error" to "读不出来"), 500) else null }
        repo.connect()
        val seen = CopyOnWriteArrayList<Thread>()
        val watching = scope.launch { repo.thread("c").collect { seen += it } }
        eventually { seen.lastOrNull()?.error == "读不出来" }
        val gate = core.gate()
        core.override = { call, request ->
            // 照取的那一刻回，回得晚
            if (call.endsWith("/messages")) FakeCore.answer(
                obj("messages" to listOf(obj("seq" to 1, "id" to "m-1", "role" to "user", "message" to obj("parts" to listOf(words("一"))))), "hasMore" to false),
            ).also { gate.pass() } else null
        }
        eventually { gate.waiting }
        core.write("c", "二")
        eventually { core.unsent == 0 }
        delay(50)
        gate.open()
        eventually { seen.last().texts() == listOf("一", "二") }
        assertNull(seen.last().error)
        watching.cancel()
    }

    @Test
    fun `最新的一批取到没有：没取到时写原因，自己再试时不来回变；点了再取马上取，断着时先重连`() = stage {
        core.conversation("c")
        core.write("c", "一", push = false)
        online()
        val seen = CopyOnWriteArrayList<Latest>()
        val watching = scope.launch { repo.thread("c").collect { if (seen.lastOrNull() != it.latest) seen += it.latest } }
        eventually { seen.toList() == listOf(Latest.Loading, Latest.Ready) }

        core.override = { call, _ -> if (call.endsWith("/messages")) FakeCore.answer(obj("error" to "读不出来"), 500) else null }
        core.drop()
        val tried = core.count("GET /api/conversations/c/messages")
        eventually { core.count("GET /api/conversations/c/messages") >= tried + 3 }
        assertEquals(listOf(Latest.Loading, Latest.Failed("读不出来")), seen.drop(2))

        // 下一次自己再试还早，点了不用等它
        pause = { delay(60.seconds) }
        delay(100)
        core.override = { _, _ -> null }
        repo.refresh("c")
        eventually { seen.last() == Latest.Ready }
        assertEquals(listOf(Latest.Loading, Latest.Ready), seen.drop(4))

        core.drop()
        repo.link.until { it is Link.Offline }
        core.write("c", "二", push = false)
        repo.refresh("c")
        repo.link.until { it == Link.Online }
        eventually { seen.last() == Latest.Ready }
        assertEquals(listOf("一", "二"), repo.thread("c").first().texts())
        watching.cancel()
    }

    @Test
    fun `再打开时先给手上有的；没在看的不取`() = stage {
        core.conversation("c")
        core.write("c", "一", push = false)
        online()
        repo.thread("c").until { it.texts() == listOf("一") }
        core.write("c", "二")
        eventually { core.unsent == 0 }
        delay(50)
        assertEquals(listOf("一", "二"), repo.thread("c").first().texts())
        val fetched = core.count("GET /api/conversations/c/messages")
        repeat(pageSize + 20) { core.write("c", "断开时来的 $it", push = false) }
        core.drop()
        eventually { core.count("GET /api/events") == 2 }
        repo.link.until { it == Link.Online }
        // 连上以后又来一条：再打开时照断开时手上的最后一条补，不照这一条，不然中间缺一截
        core.write("c", "连上以后来的")
        eventually { repo.conversations.value!!.single().preview?.text == "连上以后来的" }
        assertEquals(fetched, core.count("GET /api/conversations/c/messages"))
        val seqs = repo.thread("c").until { it.texts().last() == "连上以后来的" }.messages.map { it.seq }
        assertEquals((24..pageSize + 23).toList(), seqs)
    }

    @Test
    fun `第一次打开时取到第一条未读`() = stage {
        core.conversation("g", "group")
        repeat(150) { core.write("g", "第 ${it + 1} 条", push = false) }
        core.row("g", "unread" to 140, "readSeq" to 10, push = false)
        online()
        // 连同看过的最后一条
        assertEquals(10, repo.thread("g").until { it.messages.isNotEmpty() }.messages.first().seq)
    }

    @Test
    fun `发言人的头像、网页会话里自己发的；切了新的一段，分隔线跟上`() = stage {
        core.conversation("g", "group")
        core.conversation("w")
        val author = obj("author" to obj("name" to "阿柠", "id" to "7"))
        core.write("g", "早", metadata = author, push = false)
        core.write("w", "早", push = false)
        online()
        val face = repo.thread("g").until { t -> t.messages.any { (it as ThreadItem.Person).avatarUrl != null } }.messages.single() as ThreadItem.Person
        assertEquals(core.url + "api/files/face.jpg" to false, face.avatarUrl to face.mine)
        assertTrue((repo.thread("w").until { it.messages.isNotEmpty() }.messages.single() as ThreadItem.Person).mine)

        val seen = CopyOnWriteArrayList<Thread>()
        val watching = scope.launch { repo.thread("g").collect { seen += it } }
        core.push("avatar", obj("platform" to "telegram", "id" to "7", "src" to "/api/files/new.jpg"))
        eventually { (seen.lastOrNull()?.messages?.singleOrNull() as? ThreadItem.Person)?.avatarUrl?.endsWith("new.jpg") == true }
        core.segments("g", obj("startSeq" to 1, "startReason" to "first"), obj("startSeq" to 2, "startReason" to "manual", "startedBy" to obj("name" to "阿柠")))
        core.row("g", "segments" to 2)
        eventually { seen.last().texts() == listOf("早", "手动压缩 · 阿柠") }
        watching.cancel()
    }

    @Test
    fun `标已读：手上马上清掉；没送到的隔一会儿再送，断过再连上也补`() = stage {
        core.conversation("g", "group")
        repeat(3) { core.write("g", "第 ${it + 1} 条", push = false) }
        core.row("g", "unread" to 3, push = false)
        online()
        core.override = { call, _ -> if (call.endsWith("/read")) MockResponse.Builder().code(502).build() else null }
        repo.markRead("g", 3)
        assertEquals(0 to 3, repo.conversations.value!!.single().let { it.unread to it.readSeq })
        // 正看着时来的一条：先标了已读，还没算上它的那一行才推来，未读不冒出来
        core.write("g", "第 4 条", push = false)
        repo.markRead("g", 4)
        val rows = CopyOnWriteArrayList<Conversation>()
        val watching = scope.launch(Dispatchers.Unconfined) { repo.conversations.collect { rows += it!!.single() } }
        core.row("g", "unread" to 1)
        eventually { rows.last().preview?.text == "第 4 条" }
        assertEquals(setOf(0), rows.map { it.unread }.toSet())
        watching.cancel()
        // 一直连着，没送到的也自己再送
        eventually { core.count("POST /api/conversations/g/read") > 4 }
        // 重新连上以后还是送不到：不挡着连接
        core.drop()
        val before = core.count("POST /api/conversations/g/read")
        repo.link.until { it is Link.Offline }
        repo.link.until { it == Link.Online }
        eventually { core.count("POST /api/conversations/g/read") > before + 1 }
        assertEquals(Link.Online to 0, repo.link.value to repo.conversations.value!!.single().unread)
        core.override = { _, _ -> null }
        eventually { core.rowOf("g").int("readSeq") == 4 }
        delay(50)
        val sent = core.count("POST /api/conversations/g/read")
        assertEquals(0, repo.conversations.value!!.single().unread)
        // 已经读到的不再送
        repo.markRead("g", 2)
        assertEquals(sent, core.count("POST /api/conversations/g/read"))
    }

    @Test
    fun `取历史卡住时照样收事件，不积压`() = stage {
        core.conversation("c")
        online()
        val hold = CompletableDeferred<Unit>()
        core.override = { call, _ -> if (call.endsWith("/messages")) MockResponse.Builder().headersDelay(30, java.util.concurrent.TimeUnit.SECONDS).build() else null }
        val watching = scope.launch { repo.thread("c").collect { } }
        // 界面收得慢也不影响
        val slow = scope.launch(Dispatchers.Default) { repo.live.collect { hold.await() } }
        core.live("start", "c", "replyId" to "r1", "state" to "thinking")
        repeat(3000) { core.live("text-delta", "c", "replyId" to "r1", "state" to "replying", "part" to 0, "step" to 1, "text" to "字") }
        assertEquals(3000, repo.live.until { it["c"]?.text?.length == 3000 }["c"]!!.text.length)
        assertEquals(1, core.count("GET /api/events"))
        slow.cancel()
        watching.cancel()
    }
}
