package dev.luoli.app

import dev.luoli.app.chat.ChatRow
import dev.luoli.app.chat.Outgoing
import dev.luoli.app.chat.chatRows
import dev.luoli.app.chat.gapBefore
import dev.luoli.app.chat.lastSeq
import dev.luoli.app.chat.unreadAfter
import dev.luoli.app.ui.clockTime
import dev.luoli.data.Ending
import dev.luoli.data.Kind
import dev.luoli.data.LiveReply
import dev.luoli.data.Phase
import dev.luoli.data.Quote
import dev.luoli.data.ThreadItem
import java.time.ZoneId
import kotlin.time.Duration.Companion.minutes
import kotlin.time.Instant
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ChatRowsTest {
    private val zone = ZoneId.of("Asia/Shanghai")
    private val start = Instant.parse("2026-12-23T16:00:00+08:00")
    private val now = start + 48.minutes

    @Test fun `同一个人连着说的并在一起，被别人、她、换日、新消息隔开就重新写名字`() {
        val items = listOf(said(1, "阿柠"), said(2, "阿柠"), said(3, "老陈"), her(4), said(5, "老陈"), said(6, "老陈"), said(7, "老陈", day = 1))
        val rows = rows(items, readSeq = 5)
        assertEquals(
            listOf("日", "阿柠", "阿柠+", "老陈", "她", "老陈", "新", "老陈", "日", "老陈"),
            rows.map { r ->
                when (r) {
                    is ChatRow.Day -> "日"
                    is ChatRow.Cut -> "新"
                    is ChatRow.Hers -> "她"
                    is ChatRow.Said -> r.author + if (r.joined) "+" else ""
                    is ChatRow.Note -> "注"
                }
            },
        )
        assertEquals(listOf(20, 14, 3, 14), rows.take(4).mapIndexed { i, r -> gapBefore(r, rows.getOrNull(i - 1), group = true) })
    }

    @Test fun `新消息的线画在第一条未读前面，自己说的和她在群里说的不算未读`() {
        fun cutAt(kind: Kind, items: List<ThreadItem>, readSeq: Int?) = rows(items, readSeq, kind).dropWhile { it !is ChatRow.Cut }.getOrNull(1)?.key
        assertEquals("m3", cutAt(Kind.GROUP, listOf(said(1, "a"), her(2), said(3, "a")), 1))
        assertEquals("reply:m3", cutAt(Kind.WEB, listOf(mine(1), mine(2), her(3)), 1))
        assertEquals(null, cutAt(Kind.GROUP, listOf(said(1, "a")), 1))
        assertEquals(null, cutAt(Kind.GROUP, listOf(said(1, "a")), null))
    }

    @Test fun `灰字报自己的序号；段的分隔线不报，它的序号可能是还没有的那一条`() {
        val items = listOf(said(1, "a"), ThreadItem.Note("n2", 2, now, "提醒"), ThreadItem.Note("segment:3", 3, now, "清空", divider = true))
        assertEquals(listOf(2, null), rows(items).filterIsInstance<ChatRow.Note>().map { it.seq })
        assertEquals(2, items.lastSeq())
    }

    @Test fun `刚发出的那句进了历史还是同一行`() {
        val sent = Outgoing("local-1", "在吗", emptyList(), now, after = 2)
        val before = rows(listOf(mine(1), her(2)), outgoing = listOf(sent))
        assertEquals("local-1", before.last().key)
        // 核心服务还没回话，历史里先来了：认内容。更早的同一句不认。
        val arrived = listOf(mine(1, "在吗"), her(2), mine(3, "在吗"))
        assertEquals(listOf("m1", "local-1"), saidKeys(rows(arrived, outgoing = listOf(sent))))
        // 回话以后认序号。
        assertEquals(listOf("m1", "local-1"), saidKeys(rows(arrived, outgoing = listOf(sent.copy(text = "改过", seq = 3)))))
    }

    @Test fun `连着发出一样的两句，各认各的`() {
        val a = Outgoing("a", "嗯", emptyList(), now, after = 0)
        val b = Outgoing("b", "嗯", emptyList(), now, after = 0)
        assertEquals(listOf("a", "b"), saidKeys(rows(listOf(mine(1, "嗯")), outgoing = listOf(a, b))))
        assertEquals(listOf("a", "b"), saidKeys(rows(listOf(mine(1, "嗯"), mine(2, "嗯")), outgoing = listOf(a, b))))
    }

    @Test fun `发过的一句，历史换成更新的一批以后不再画`() {
        val sent = Outgoing("a", "嗯", emptyList(), at(3), after = 2, seq = 3)
        assertEquals("历史还没到它那里", listOf("m1", "a"), saidKeys(rows(listOf(mine(1), her(2)), outgoing = listOf(sent))))
        assertEquals("历史已经过了它", listOf("m103"), saidKeys(rows(listOf(her(102), mine(103)), outgoing = listOf(sent))))
        assertEquals("还没收下的照样在最后", listOf("m103", "a"), saidKeys(rows(listOf(her(102), mine(103)), outgoing = listOf(sent.copy(seq = null, after = 103)))))
    }

    @Test fun `到底部的数，自己说的不算`() {
        val group = rows(listOf(said(1, "老陈"), mine(2), said(3, "老陈"), her(4), mine(5)), readSeq = 1)
        assertEquals(1, unreadAfter(group, Kind.GROUP, 1))
        assertEquals(0, unreadAfter(group, Kind.GROUP, 3))
        assertEquals("网页里数她说的", 1, unreadAfter(rows(listOf(mine(1), her(2), mine(3), her(4))), Kind.WEB, 2))
    }

    @Test fun `进行中的回复写进历史时不重不漏，行不变`() {
        val live = live("m2", Phase.REPLYING)
        val during = rows(listOf(mine(1)), live = live)
        assertEquals("reply:m2", during.last().key)
        val both = rows(listOf(mine(1), her(2)), live = live)
        assertEquals(1, both.count { it is ChatRow.Hers })
        assertEquals("reply:m2", both.last().key)
        assertEquals(null, (both.last() as ChatRow.Hers).live)
    }

    @Test fun `排着的话在进行中的回复后面`() {
        val reply = live("r", Phase.REPLYING, at = start + 1.minutes, queued = true)
        val rows = rows(listOf(mine(1), mine(2)), live = reply)
        assertEquals(listOf("m1", "reply:r", "m2"), rows.drop(1).map { it.key })
        assertEquals(listOf(false, true), rows.filterIsInstance<ChatRow.Said>().map { it.queued })
    }

    @Test fun `她回复途中别人说的也在她下面，写进历史以后次序不变`() {
        val during = rows(listOf(said(1, "a"), said(3, "b")), live = live("m2", Phase.REPLYING, at = start + 1.minutes))
        val after = rows(listOf(said(1, "a"), her(2), said(3, "b")))
        assertEquals(listOf("m1", "reply:m2", "m3"), during.drop(1).map { it.key })
        assertEquals(during.map { it.key }, after.map { it.key })
    }

    @Test fun `刚按下发送的排在哪，看按下时她在不在回复，不比两边的钟`() {
        val reply = live("r", Phase.THINKING, at = start + 5.minutes)
        val early = Outgoing("a", "嗯", emptyList(), start - 9.minutes, after = 1, behind = reply.startedAt)
        assertEquals(listOf("m1", "reply:r", "a"), rows(listOf(mine(1)), live = reply, outgoing = listOf(early)).map { it.key }.filterNot { it.startsWith("day") })
        val first = Outgoing("a", "嗯", emptyList(), start + 9.minutes, after = 1)
        assertEquals(listOf("m1", "a", "reply:r"), rows(listOf(mine(1)), live = reply, outgoing = listOf(first)).map { it.key }.filterNot { it.startsWith("day") })
    }

    @Test fun `引用行：转发写时间，回复写原文`() {
        val quotes = listOf(Quote(true, "海风影院", null, now), Quote(false, "洛璃（其他聊天）", "在的"), Quote(false, null, null))
        val row = rows(listOf(said(1, "a").copy(quotes = quotes))).last() as ChatRow.Said
        assertEquals(listOf("转发自 海风影院 · ${clockTime(now, zone)}", "回复 洛璃（其他聊天）：在的", "回复"), row.quotes.map { it.text })
        assertEquals(listOf(false, true, true), row.quotes.map { it.reply })
    }

    @Test fun `等着合并、还没有内容时不画她那一行`() {
        assertTrue(rows(listOf(said(1, "a")), live = live(null, Phase.WAITING)).none { it is ChatRow.Hers })
    }

    @Test fun `出错的最后一条能重试，写进历史的带上原因`() {
        val failed = live("m2", Phase.FAILED, error = "连接超时")
        val row = rows(listOf(mine(1), her(2, Ending.FAILED)), live = failed).last() as ChatRow.Hers
        assertTrue(row.canRetry)
        assertEquals("连接超时", row.error)
        // 后面又说了话，就不能对着它重试了。
        assertFalse((rows(listOf(her(2, Ending.FAILED), mine(3))).first { it is ChatRow.Hers } as ChatRow.Hers).canRetry)
        // 一步都没完成的不写进历史，仍要看得到。
        val alone = rows(listOf(mine(1)), live = failed).last() as ChatRow.Hers
        assertEquals(Ending.FAILED to "连接超时", alone.ending to alone.error)
        assertTrue(alone.canRetry)
    }

    @Test fun `每一行的 key 不重复`() {
        val items = (1..40).map { if (it % 5 == 0) her(it) else said(it, "p${it % 3}", day = it / 20) }
        val keys = rows(items, readSeq = 10).map { it.key }
        assertEquals(keys.size, keys.toSet().size)
    }

    private fun rows(items: List<ThreadItem>, readSeq: Int? = null, kind: Kind = Kind.WEB, live: LiveReply? = null, outgoing: List<Outgoing> = emptyList()) =
        chatRows(kind, items, live, outgoing, readSeq, now, zone)

    private fun rows(items: List<ThreadItem>, readSeq: Int) = rows(items, readSeq, Kind.GROUP)
    private fun saidKeys(rows: List<ChatRow>) = rows.filterIsInstance<ChatRow.Said>().map { it.key }
    private fun at(seq: Int, day: Int = 0) = start + seq.minutes + (day * 24 * 60).minutes
    private fun said(seq: Int, who: String, day: Int = 0) = ThreadItem.Person("m$seq", seq, at(seq, day), false, who, null, "x$seq", emptyList())
    private fun mine(seq: Int, text: String = "x$seq") = ThreadItem.Person("m$seq", seq, at(seq), true, "我", null, text, emptyList())
    private fun her(seq: Int, ending: Ending = Ending.DONE) = ThreadItem.Her("m$seq", seq, at(seq), emptyList(), "好", emptyList(), ending)
    private fun live(id: String?, phase: Phase, at: Instant = start + 1.minutes, queued: Boolean = false, error: String? = null) =
        LiveReply(id, phase, null, at, emptyList(), "", queued, error)
}
