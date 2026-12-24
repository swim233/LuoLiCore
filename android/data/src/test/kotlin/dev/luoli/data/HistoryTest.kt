package dev.luoli.data

import kotlin.time.Instant
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** 新取的一批和手上的怎么接 */
class HistoryTest {
    private val at = Instant.parse("2026-01-01T08:00:00Z")
    private fun message(seq: Int, text: String = "第 $seq 条") = Message(ThreadItem.Note("m$seq", seq, at, text))
    private fun page(vararg seqs: Int) = seqs.map { message(it) }
    private fun History.seqs() = messages.map { it.seq }
    private fun loaded(vararg seqs: Int, hasMore: Boolean = true) = History().fetching().merge(page(*seqs), hasMore, null)

    @Test
    fun `接得上就合并，早先翻出来的留着`() {
        // 序号会跳，5、8 空着
        val back = loaded(3, 4, 6, 7).reconnected().fetching().merge(page(6, 7, 9, 10), true, null)
        assertEquals(listOf(3, 4, 6, 7, 9, 10), back.seqs())
        assertTrue(back.hasMore)
    }

    @Test
    fun `断开期间超过一批：整个换掉，缺的往前翻再取`() {
        val back = loaded(1, 2, 3, hasMore = false).reconnected().fetching().merge(page(8, 9, 10), true, null)
        assertEquals(listOf(8, 9, 10), back.seqs())
        assertTrue(back.hasMore)
        assertEquals(listOf(5, 6, 7, 8, 9, 10), back.prepend(page(5, 6, 7), true, before = 8).seqs())
        // 照换掉之前的位置翻的，不要
        assertEquals(back, back.prepend(page(0), false, before = 1))
    }

    @Test
    fun `没补上之前新来的不接在后面，补上以后不重不漏`() {
        val behind = loaded(1, 2).reconnected()
        assertEquals(listOf(1, 2), behind.receive(message(9)).seqs())
        val fetching = behind.fetching().receive(message(5)).receive(message(6)).receive(message(5, "改过"))
        val back = fetching.merge(page(2, 3, 4, 5), true, null)
        assertEquals(listOf(1, 2, 3, 4, 5, 6), back.seqs())
        assertEquals("改过", (back.messages[4].item as ThreadItem.Note).text)
    }

    @Test
    fun `新来的照序号插，编辑的就地换，手上没有的旧消息不插`() {
        val now = loaded(4, 6, 7)
        assertEquals(listOf(4, 5, 6, 7), now.receive(message(5)).seqs())
        assertEquals("改过", (now.receive(message(6, "改过")).messages[1].item as ThreadItem.Note).text)
        assertEquals(now.seqs(), now.receive(message(2)).seqs())
    }

    @Test
    fun `段的分隔线画在那一段第一条的前面，还没翻到的不画`() {
        fun segment(seq: Int, reason: String) = SegmentDto(seq, reason, createdAt = "2026-01-01T08:00:00Z")
        val all = listOf(segment(1, "first"), segment(3, "idle"), segment(6, "clear").copy(startedBy = AuthorDto(name = "阿柠")))
        fun lines(history: History) = history.show(Kind.WEB) { null }.messages.map { (it as ThreadItem.Note).text }
        assertEquals(
            listOf("第 5 条", "清空 · 阿柠", "第 6 条"),
            lines(History().fetching().merge(page(5, 6), true, all)),
        )
        assertEquals(
            listOf("第 1 条", "空闲 4 小时后开始新的一段", "第 3 条", "清空 · 阿柠"),
            lines(History().fetching().merge(page(1, 3), false, all)),
        )
    }
}
