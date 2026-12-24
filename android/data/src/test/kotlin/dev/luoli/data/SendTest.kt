package dev.luoli.data

import java.io.ByteArrayOutputStream
import java.io.File
import java.io.RandomAccessFile
import java.util.concurrent.TimeUnit
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonPrimitive
import mockwebserver3.MockResponse
import mockwebserver3.SocketEffect
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** 发一句：图片、202、没收到 202 */
class SendTest {
    private val photo = picture("photo", "image/jpeg")
    private val chat = "POST /api/chat"

    /** 收下了，但回应丢在路上 */
    private fun lost() = MockResponse.Builder().code(202).onResponseStart(SocketEffect.CloseSocket()).build()

    private fun Result<*>.reason() = (exceptionOrNull() as LuoliException).reason

    @Test
    fun `先传图片再发，返回时已经在打开着的会话里`() = stage {
        core.conversation("c")
        online()
        val thread = scope.async { repo.thread("c").collect { } }
        val sent = repo.send("c", "看 ", listOf(photo, picture("cat"))).getOrThrow()
        assertEquals(Sent("c", 1), sent)
        assertEquals(
            obj("conversationId" to "c", "text" to "看 ", "files" to listOf("luoli-file:photo.jpg", "luoli-file:cat.jpg"), "detached" to true),
            core.last(chat).json(),
        )
        assertEquals("image/webp", core.calls.first { it.first == "POST /api/files" && it.second.body!!.utf8() == "cat" }.second.headers["Content-Type"])
        val shown = withTimeoutOrNull(20.milliseconds) { repo.thread("c").until { it.messages.isNotEmpty() } }
        assertEquals(1, shown!!.messages.single().seq)
        thread.cancel()
    }

    @Test
    fun `图一张一张传`() = stage {
        core.conversation("c")
        online()
        val gate = core.gate()
        core.override = { call, _ -> if (call == "POST /api/files") null.also { gate.pass() } else null }
        val album = scope.async { repo.send("c", "", List(3) { picture("$it") }) }
        eventually { gate.waiting }
        delay(100)
        assertEquals(1, core.count("POST /api/files"))
        gate.open()
        assertTrue(album.await().isSuccess)
        assertEquals(listOf("luoli-file:0.jpg", "luoli-file:1.jpg", "luoli-file:2.jpg"), core.last(chat).json().getValue("files").jsonArray.map { it.jsonPrimitive.content })
    }

    @Test
    fun `图不整张读进内存：传的时候读一点发一点，取的时候来一段写一段`() = stage {
        core.conversation("c")
        online()
        // 比用例能用的内存还大。空的，不占硬盘
        val huge = File.createTempFile("luoli", null).apply { deleteOnExit() }
        RandomAccessFile(huge, "rw").use { it.setLength(Runtime.getRuntime().maxMemory() + 1) }
        core.web.bodyLimit = 1000
        core.override = { call, _ ->
            when {
                call == "POST /api/files" -> FakeCore.answer(obj("url" to "luoli-file:huge.jpg"))
                call.startsWith("GET /api/files") -> MockResponse.Builder().body("图".repeat(50_000)).throttleBody(30_000, 300, TimeUnit.MILLISECONDS).build()
                else -> null
            }
        }
        assertTrue(repo.send("c", "", listOf(LocalImage(huge, "image/jpeg"))).isSuccess)
        huge.delete()

        val into = ByteArrayOutputStream()
        val got = scope.async { repo.image(core.url + "api/files/a.jpg", into) }
        eventually { into.size() > 0 }
        assertTrue("才到了 ${into.size()}", got.isActive && into.size() < 150_000)
        assertTrue(got.await().isSuccess)
        assertEquals(150_000, into.size())
    }

    @Test
    fun `有一张没传上去就都不发`() = stage {
        core.conversation("c")
        online()
        core.override = { call, request ->
            if (call == "POST /api/files" && request.body!!.utf8() == "bad") FakeCore.answer(obj("error" to "内容和类型不符"), 400) else null
        }
        val result = repo.send("c", "看", listOf(photo, picture("bad", "image/png")))
        assertEquals(LuoliException.Reason.REFUSED to "内容和类型不符", result.reason() to result.exceptionOrNull()!!.message)
        assertEquals(0, core.count(chat))
    }

    @Test
    fun `新的会话：返回时列表里已经有它`() = stage {
        online()
        core.override = { call, _ -> if (call == chat) FakeCore.answer(obj("conversationId" to "n", "seq" to 1, "title" to "帮我想…"), 202) else null }
        assertEquals(Sent("n", 1), repo.send(null, "帮我想个名字", emptyList()).getOrThrow())
        assertEquals(null, core.last(chat).json()["conversationId"])
        val row = repo.conversations.value!!.single()
        assertEquals(listOf("n", "帮我想…", Kind.WEB), listOf(row.id, row.title, row.kind))
    }

    @Test
    fun `没收到 202、历史里有：算发成了，只发过一遍`() = stage {
        core.conversation("c")
        // 之前发过一样的字，不能认成这一条
        core.write("c", "好", push = false)
        online()
        core.override = { call, request -> if (call == chat) lost().also { core.chat(request.json()) } else null }
        assertEquals(Sent("c", 2), repo.send("c", "好", emptyList()).getOrThrow())
        assertEquals(1, core.count(chat))
        // 反向代理说不行，其实已经写进去了
        core.override = { call, request ->
            if (call == chat) MockResponse.Builder().code(502).build().also { core.chat(request.json()) } else null
        }
        assertEquals(Sent("c", 3), repo.send("c", "好", emptyList()).getOrThrow())
        // 新的会话认列表里多出来的那个
        val sent = repo.send(null, "新的一件事", listOf(photo)).getOrThrow()
        assertEquals("新的一件事", (repo.thread(sent.conversationId).until { it.messages.isNotEmpty() }.messages.single() as ThreadItem.Person).text)
        assertEquals(3, core.count(chat))
    }

    @Test
    fun `紧接着发两句一样的，第二句丢了：不把第一句认成第二句`() = stage {
        core.conversation("c")
        online()
        // 第一句写进去了，推送还没到；第二句没有送到
        suspend fun twice(conversation: String?, first: () -> MockResponse): List<Result<Sent>> {
            var posts = 0
            core.override = { call, _ -> if (call != chat) null else if (++posts == 1) first() else lost() }
            return List(2) { repo.send(conversation, "哈哈", emptyList()) }
        }
        val same = twice("c") { FakeCore.answer(obj("conversationId" to "c", "seq" to core.write("c", "哈哈", push = false)), 202) }
        assertEquals(Sent("c", 1), same[0].getOrThrow())
        assertEquals(LuoliException.Reason.OFFLINE, same[1].reason())
        // 两个新的会话也一样，第一个的 202 也丢了
        val fresh = twice(null) {
            core.conversation("n")
            core.write("n", "哈哈", push = false)
            lost()
        }
        assertEquals(Sent("n", 1), fresh[0].getOrThrow())
        assertEquals(LuoliException.Reason.OFFLINE, fresh[1].reason())
    }

    @Test
    fun `没收到 202、历史里也没有：隔一会儿再看一次，还没有才算没发成`() = stage {
        core.conversation("c")
        core.write("c", "好", push = false)
        online()
        var looks = 0
        var late = false
        core.override = { call, _ ->
            if (call.endsWith("/messages") && ++looks == 2 && late) core.chat(obj("conversationId" to "c", "text" to "好"))
            if (call == chat) lost() else null
        }
        assertEquals(LuoliException.Reason.OFFLINE, repo.send("c", "好", emptyList()).reason())
        assertEquals(2 to 1, looks to core.count(chat))
        // 请求卡在路上，第二次看的时候才到
        looks = 0
        late = true
        assertEquals(Sent("c", 2), repo.send("c", "好", emptyList()).getOrThrow())
    }

    @Test
    fun `没收到 202、又连不上：等到能查了再说，不让人重发`() = stage {
        core.conversation("c")
        online()
        var down = false
        core.override = { call, request ->
            when {
                call == chat -> lost().also {
                    core.chat(request.json())
                    down = true
                    core.drop()
                }
                down -> lost()
                else -> null
            }
        }
        val sending = scope.async { repo.send("c", "在路上", emptyList()) }
        repo.link.until { it is Link.Offline }
        delay(150)
        assertTrue(sending.isActive)
        down = false
        assertEquals(Sent("c", 1), sending.await().getOrThrow())
        assertEquals(1, core.count(chat))
    }

    @Test
    fun `连不上、被拒绝的，马上说没发成`() = stage {
        core.conversation("c")
        online()
        core.override = { call, _ -> if (call == chat) FakeCore.answer(obj("error" to "核心服务正在退出"), 503) else null }
        assertEquals("核心服务正在退出", repo.send("c", "好", emptyList()).exceptionOrNull()!!.message)
        assertEquals(0, core.count("GET /api/conversations/c/messages"))
        core.web.close()
        repo.link.until { it is Link.Offline }
        val result = withTimeoutOrNull(2.seconds) { repo.send("c", "好", emptyList()) }
        assertEquals(LuoliException.Reason.OFFLINE, result!!.reason())
    }

    @Test
    fun `调用的人走开了也照常发完；同一个会话的几句照次序`() = stage {
        core.conversation("c")
        online()
        val gate = core.gate()
        core.override = { call, _ -> if (call == "POST /api/files") null.also { gate.pass() } else null }
        val first = scope.launch { repo.send("c", "一", listOf(photo)) }
        eventually { gate.waiting }
        val second = scope.async { repo.send("c", "二", emptyList()) }
        first.cancel()
        delay(50)
        assertEquals(0, core.count(chat))
        gate.open()
        assertEquals(Sent("c", 2), second.await().getOrThrow())
        assertEquals(listOf("一", "二"), core.calls.filter { it.first == chat }.map { it.second.json().text("text") })
    }

    @Test
    fun `实时事件断着时，发出去的那条自己去取`() = stage {
        core.conversation("c")
        online()
        core.override = { call, _ -> if (call == "GET /api/events") MockResponse.Builder().code(502).build() else null }
        core.drop()
        repo.link.until { it is Link.Offline }
        val seen = java.util.concurrent.CopyOnWriteArrayList<Thread>()
        val watching = scope.launch { repo.thread("c").collect { seen += it } }
        eventually { seen.lastOrNull()?.loading == false }
        val sent = repo.send("c", "还在吗", emptyList()).getOrThrow()
        eventually { seen.last().messages.singleOrNull()?.seq == sent.seq }
        watching.cancel()
    }

    @Test
    fun `中止、重试被拒绝时带着原话`() = stage {
        online()
        repo.abort("c/d").getOrThrow()
        assertEquals("{}", core.last("POST /api/chat/c%2Fd/abort").body!!.utf8())
        core.override = { call, _ -> if (call == chat) FakeCore.answer(obj("error" to "正在回复，等它结束再重试"), 409) else null }
        assertEquals("正在回复，等它结束再重试", repo.retry("c").exceptionOrNull()!!.message)
        assertNull(repo.live.value["c"])
    }
}
