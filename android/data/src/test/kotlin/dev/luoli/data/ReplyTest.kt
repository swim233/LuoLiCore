package dev.luoli.data

import java.util.concurrent.CopyOnWriteArrayList
import kotlin.time.Duration.Companion.milliseconds
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** 回复从逐字到写进历史：每一刻界面上都正好有一份 */
class ReplyTest {
    /** 照界面的规矩看着一个会话：历史里有了的，逐字的那份不画。每次变化都记下画着的几份回复 */
    private class Screen(stage: Stage, private val id: String = "c") {
        private var thread = Thread(emptyList(), false, false, null)
        private var live: LiveReply? = null
        /** 每一刻画着的：回复 id → 文字 */
        val frames = CopyOnWriteArrayList<List<Pair<String?, String>>>()
        // Unconfined：在推的那一刻、照推的次序收，一次都不合并
        private val jobs = listOf(
            stage.scope.launch(Dispatchers.Unconfined) { stage.repo.thread(id).collect { thread = it; frame() } },
            stage.scope.launch(Dispatchers.Unconfined) { stage.repo.live.collect { live = it[id]; frame() } },
        )

        @Synchronized
        private fun frame() {
            val written = thread.messages.filterIsInstance<ThreadItem.Her>().map { it.id to it.text }
            val typing = live?.takeIf { it.text.isNotEmpty() && written.none { (id) -> id == live?.replyId } }
            frames += written + listOfNotNull(typing?.let { it.replyId to it.text })
        }

        fun messages() = thread.messages
        fun live() = live

        /** 从第一次出现起，回复 [reply] 每一刻都正好画着一份 */
        fun assertSteady(reply: String) {
            val from = frames.indexOfFirst { frame -> frame.any { it.first == reply } }
            assertTrue("没画过", from >= 0)
            frames.drop(from).forEachIndexed { i, frame ->
                assertEquals("第 $i 刻：$frame", 1, frame.count { it.first == reply })
            }
        }

        fun close() = jobs.forEach { it.cancel() }
    }

    private suspend fun Stage.screen(): Screen {
        core.conversation("c")
        core.write("c", "在吗", push = false)
        online()
        return Screen(this).also { screen -> eventually { screen.messages().size == 1 } }
    }

    private fun FakeCore.say(text: String, reply: String = "r1") {
        live("start", "c", "replyId" to reply, "state" to "thinking", "again" to false)
        type(text, reply)
    }

    private fun FakeCore.type(text: String, reply: String = "r1") =
        live("text-delta", "c", "replyId" to reply, "state" to "replying", "part" to 0, "step" to 1, "text" to text)

    private fun FakeCore.end(outcome: String = "completed", vararg more: Pair<String, Any?>) =
        live("end", "c", "replyId" to "r1", "outcome" to outcome, *more)

    @Test
    fun `消息先到、结束先到，都不闪、不重`() {
        for (messageFirst in listOf(true, false)) stage {
            val screen = screen()
            core.say("在的")
            eventually { screen.live()?.text == "在的" }
            if (messageFirst) core.write("c", "在的", "assistant", id = "r1")
            core.end()
            delay(50)
            if (!messageFirst) core.write("c", "在的", "assistant", id = "r1")
            eventually { screen.live() == null }
            assertEquals("在的", (screen.messages().last() as ThreadItem.Her).text)
            screen.assertSteady("r1")
            screen.close()
        }
    }

    @Test
    fun `两次都说完了、消息都还没到：两份依次画，一份都不少`() = stage {
        val screen = screen()
        listOf("r1" to "第一次", "r2" to "第二次").forEach { (id, text) ->
            core.say(text, id)
            eventually { screen.live()?.replyId == "r1" }
            core.write("c", text, "assistant", id = id, push = false)
            core.end("completed", "replyId" to id)
        }
        // 这时又断了，重新连上以后现场里也没有它们
        core.drop()
        eventually { screen.messages().size == 3 && screen.live() == null }
        screen.assertSteady("r1")
        screen.assertSteady("r2")
        screen.close()
    }

    @Test
    fun `断在回复中途：连上以后照现场接着拼`() = stage {
        val screen = screen()
        core.say("今天")
        eventually { screen.live()?.text == "今天" }
        core.scene["c"] = obj(
            "conversationId" to "c", "replyId" to "r1", "state" to "replying", "startedAt" to "2026-01-01T08:00:00Z", "again" to false,
            "parts" to listOf(obj("type" to "text", "step" to 1, "text" to "今天多云")),
        )
        core.drop()
        eventually { screen.live()?.text == "今天多云" }
        core.type("，不下雨")
        eventually { screen.live()?.text == "今天多云，不下雨" }
        screen.assertSteady("r1")
        screen.close()
    }

    @Test
    fun `断在回复中途，断开期间说完了：接着画到历史取回来`() = stage {
        val screen = screen()
        core.say("说到一半")
        eventually { screen.live() != null }
        val gate = core.gate()
        core.override = { call, _ -> if (call.endsWith("/messages")) null.also { gate.pass() } else null }
        core.write("c", "说到一半，说完了", "assistant", id = "r1", push = false)
        core.drop()
        eventually { gate.waiting }
        assertEquals("说到一半", screen.live()?.text)
        gate.open()
        eventually { screen.live() == null }
        assertEquals("说到一半，说完了", (screen.messages().last() as ThreadItem.Her).text)
        screen.assertSteady("r1")
        screen.close()
    }

    @Test
    fun `取历史的途中说完了：消息先进了历史，也只画一份`() = stage {
        core.conversation("c")
        online()
        core.say("好")
        repo.live.until { it["c"]?.text == "好" }
        val gate = core.gate()
        core.override = { call, _ -> if (call.endsWith("/messages")) null.also { gate.pass() } else null }
        val screen = Screen(this)
        eventually { gate.waiting }
        core.write("c", "好", "assistant", id = "r1")
        core.end()
        delay(50)
        assertEquals("好", screen.live()?.text)
        gate.open()
        eventually { screen.messages().size == 1 }
        assertNull(screen.live())
        screen.assertSteady("r1")
        screen.close()
    }

    @Test
    fun `序号缺了就重新连上拿现场；不认识的事件、读不懂的内容跳过`() = stage {
        val screen = screen()
        core.say("一")
        core.push("comet", obj("seq" to 1))
        core.raw("event: message\ndata: 不是 JSON\n\n")
        core.push("message", obj("conversationId" to "c", "message" to "不是对象"))
        core.live("text-delta", "c", "part" to obj("怪" to 1))
        core.live("sparkle", "c", "state" to "thinking", "more" to listOf(1))
        core.type("二")
        eventually { screen.live()?.text == "一二" }
        assertEquals(1, core.count("GET /api/events"))

        core.scene["c"] = obj("conversationId" to "c", "replyId" to "r1", "state" to "replying", "parts" to listOf(obj("type" to "text", "text" to "一二三四")))
        core.live("text-delta", "c", "replyId" to "r1", "state" to "replying", "part" to 0, "text" to "四", skip = 1)
        eventually { screen.live()?.text == "一二三四" }
        assertEquals(2, core.count("GET /api/events"))
        assertTrue(screen.frames.none { frame -> frame.any { it.second == "一二四" } })
        screen.close()
    }

    @Test
    fun `没写进历史的回复：等一会儿就去掉`() = stage {
        val screen = screen()
        core.say("丢了")
        core.end("aborted")
        eventually { screen.live() == null }
        assertEquals(1, screen.messages().size)
        // 没在看的会话也一样
        screen.close()
        core.say("又丢了")
        repo.live.until { it["c"]?.text == "又丢了" }
        core.end("aborted")
        repo.live.until { it.isEmpty() }
    }

    @Test
    fun `出错：说明留着，重试开始就没有了；断开期间又说过话的也不留`() = stage {
        val screen = screen()
        core.say("说到一半")
        core.end("failed", "error" to "请求失败（429）")
        eventually { screen.live()?.phase == Phase.FAILED }
        assertEquals("请求失败（429）", screen.live()!!.error)
        repo.link.until { it == Link.Online }
        core.drop()
        eventually { core.count("GET /api/events") == 2 }
        repo.link.until { it == Link.Online }
        assertEquals("请求失败（429）", screen.live()!!.error)

        repo.retry("c").getOrThrow()
        assertEquals(obj("conversationId" to "c", "retry" to true, "detached" to true), core.last("POST /api/chat").json())
        core.say("好了")
        eventually { screen.live()?.text == "好了" }
        assertNull(screen.live()!!.error)

        core.end("failed", "error" to "又错了")
        eventually { screen.live()?.phase == Phase.FAILED }
        core.write("c", "在别处重试成了", "assistant", push = false)
        core.drop()
        eventually { screen.live() == null }
        screen.close()
    }

    @Test
    fun `没在看的会话说完了，列表上的「回复中」跟着没有`() = stage {
        core.conversation("c")
        online()
        core.say("好")
        repo.live.until { it["c"]?.phase == Phase.REPLYING }
        core.write("c", "好", "assistant", id = "r1")
        core.end()
        repo.live.until { it.isEmpty() }
        // 断开时还在说，连上时已经没有了：没在看，不用等历史
        core.say("再来", "r2")
        repo.live.until { "c" in it }
        core.drop()
        repo.live.until { it.isEmpty() }
    }

    @Test
    fun `排着的那一次没有来，等一会儿就算了`() = stage {
        val screen = screen()
        core.say("好")
        core.live("again", "c", "replyId" to "r1", "state" to "replying", "queuedFrom" to 3)
        eventually { screen.live()?.queued == true }
        core.write("c", "好", "assistant", id = "r1")
        core.end()
        eventually { screen.live()?.phase == Phase.WAITING }
        eventually { screen.live() == null }
        screen.assertSteady("r1")
        screen.close()
        delay(1.milliseconds)
    }
}
