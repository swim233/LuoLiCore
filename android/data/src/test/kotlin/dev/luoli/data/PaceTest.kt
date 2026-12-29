package dev.luoli.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private const val MINUTE = 60_000L
private const val WALL = 1_800_000_000_000L

/** 该不该报、离下一次还有多久。时间都写成分钟 */
class PaceTest {
    private fun at(up: Int, wall: Int = up, boot: Int = 1) = Stamp(boot, up * MINUTE, WALL + wall * MINUTE)
    private fun Plan.left(now: Stamp) = wait(now, MINUTE) / MINUTE
    private fun every(minutes: Int, at: Stamp, lasts: Int? = null) = Interval(minutes, at, lasts?.let { it * MINUTE })

    @Test
    fun `离上一次满 60 分钟才报，压过几小时的只补一次`() {
        assertTrue("刚打开，马上报", Plan(on = true).left(at(0)) <= 0)
        val plan = Plan(on = true, last = at(100))
        assertEquals(60, plan.left(at(100)))
        assertEquals(1, plan.left(at(159)))
        assertEquals(0, plan.left(at(160)))
        // 本该 160 报，压到 400 才醒：报这一次，下一次从 400 算起
        assertEquals(-240, plan.left(at(400)))
        assertEquals(60, plan.started(at(400)).copy(missed = 0).left(at(400)))
    }

    @Test
    fun `没取到的 10 分钟后再试一次，还不成就等下一个间隔；之后的又能再试`() {
        var plan = Plan(on = true, last = at(0)).started(at(60))
        assertEquals(10, plan.left(at(60)))
        plan = plan.started(at(70))
        assertEquals(60, plan.left(at(70)))
        plan = plan.started(at(130))
        assertEquals(10, plan.left(at(130)))
        // 间隔比 10 分钟还短时照间隔来
        assertEquals(5, plan.copy(interval = every(5, at(0))).left(at(130)))
    }

    @Test
    fun `改短以后已经过了的马上报；改长的照长的来，到时恢复 60`() {
        val plan = Plan(on = true, last = at(0))
        assertEquals(-5, plan.copy(interval = every(15, at(20))).left(at(20)))
        // 改成 15 分钟，管到 180：最后一次在 175 的，再下一次照 60 分钟
        val short = plan.copy(interval = every(15, at(20), lasts = 160))
        assertEquals(15, short.copy(last = at(165)).left(at(165)))
        assertEquals(60, short.copy(last = at(175)).left(at(175)))
        // 改成 720 分钟，管到 180：到 180 时离上一次早就过了 60 分钟，马上报，不等到 720
        val long = plan.copy(interval = every(720, at(0), lasts = 180))
        assertEquals(160, long.left(at(20)))
        assertTrue(long.left(at(179)) > 0 && long.left(at(180)) <= 0)
        assertEquals("恢复的时候还不到 60 分钟", 30, long.copy(last = at(170)).left(at(200)))
        assertEquals("没有说管到什么时候", 700, plan.copy(interval = every(720, at(0))).left(at(20)))
    }

    @Test
    fun `改手机的时间不多报也不漏报`() {
        val plan = Plan(on = true, last = at(100), interval = every(30, at(100), lasts = 120))
        listOf(-5_000, 5_000).forEach { jump ->
            assertEquals(20, plan.left(at(110, wall = 110 + jump)))
            assertEquals(20, plan.rebased(at(110, wall = 110 + jump)).left(at(110, wall = 110 + jump)))
            assertEquals("间隔也没有提前到期", 10, plan.copy(last = at(190)).left(at(210, wall = 210 + jump)))
        }
    }

    @Test
    fun `重启以后照墙上的钟接着算，看过一次以后再改时间就不影响了`() {
        val plan = Plan(on = true, last = at(100), interval = every(720, at(100), lasts = 60))
        // 关机到 130 才开，开机 1 分钟
        val now = at(1, wall = 130, boot = 2)
        val again = plan.rebased(now)
        assertEquals(30, again.left(now))
        assertEquals(20, again.left(at(11, wall = 9_000, boot = 2)))
        assertEquals("间隔的到期也接着算", 0, again.left(at(31, wall = 9_000, boot = 2)))
        assertEquals("关机的时候过了间隔", -40, Plan(on = true, last = at(100)).left(at(1, wall = 200, boot = 2)))
        // 开机以来的钟倒走，也是重启过
        assertEquals(30, Plan(on = true, last = at(100)).left(at(1, wall = 130, boot = 1)))
    }

    @Test
    fun `重启以后墙上的钟比上一次还早，说不清过了多久，马上报，间隔照平时的`() {
        val now = at(1, wall = 50, boot = 2)
        val plan = Plan(on = true, last = at(100), interval = every(5, at(100)))
        assertTrue(plan.left(now) <= 0)
        val again = plan.rebased(now)
        assertNull(again.last)
        assertEquals(60, again.started(now).copy(missed = 0).left(now))
    }
}
