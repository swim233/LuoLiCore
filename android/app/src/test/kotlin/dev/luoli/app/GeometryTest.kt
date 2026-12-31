package dev.luoli.app

import dev.luoli.app.morph.Geometry
import dev.luoli.app.morph.RowBox
import dev.luoli.app.morph.dragged
import dev.luoli.app.morph.settlesClosed
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class GeometryTest {
    private val row = RowBox(0f, 182f, 412f, 252f, avatarX = 20f, avatarY = 193f, titleX = 80f, titleY = 193f)
    private val g = Geometry(412f, 915f, 8f, row)

    @Test fun `进度为 0 时正好是那一行`() {
        assertEquals(listOf(0f, 182f, 412f, 252f), listOf(g.left(0f), g.top(0f), g.right(0f), g.bottom(0f)))
        assertEquals(listOf(20f, 193f, 1f), listOf(g.avatarX(0f), g.avatarY(0f), g.avatarScale(0f)))
        assertEquals(listOf(80f, 193f), listOf(g.titleX(0f), g.titleY(0f)))
        assertEquals(1f, g.restAlpha(0f))
        assertEquals(listOf(0f, 0f, 0f, 0f, 0f), listOf(g.bodyAlpha(0f), g.headerAlpha(0f), g.footerAlpha(0f), g.tint(0f), g.edge(0f)))
        assertEquals(listOf(1f, 1f), listOf(Geometry.listScale(0f), Geometry.listAlpha(0f)))
    }

    @Test fun `进度为 1 时是整屏，什么都不偏`() {
        assertEquals(listOf(0f, 0f, 412f, 915f), listOf(g.left(1f), g.top(1f), g.right(1f), g.bottom(1f)))
        assertEquals(listOf(56f, 18f, .75f), listOf(g.avatarX(1f), g.avatarY(1f), g.avatarScale(1f)))
        assertEquals(listOf(102f, 16f), listOf(g.titleX(1f), g.titleY(1f)))
        assertEquals(listOf(0f, 0f, 0f), listOf(g.bodyY(1f), g.headerY(1f), g.footerY(1f)))
        assertEquals(listOf(1f, 1f, 1f), listOf(g.bodyAlpha(1f), g.headerAlpha(1f), g.footerAlpha(1f)))
        assertEquals(listOf(0f, 0f, 0f, 0f), listOf(g.restAlpha(1f), g.tint(1f), g.edge(1f), Geometry.listAlpha(1f)))
    }

    @Test fun `标题栏跟着上边，输入框跟着下边`() {
        for (p in listOf(.06f, .2f, .4f, .65f, .88f)) {
            assertEquals(g.top(p), g.headerY(p))
            assertEquals(g.bottom(p) - 915f, g.footerY(p))
        }
    }

    // 样图的 0.4 那一帧：窗从 109.2 到 517.2，正文淡入了四分之一，行里剩下的已经看不见。
    @Test fun `走到四成时和样图的算法一致`() {
        assertEquals(109.2f, g.top(.4f), .01f)
        assertEquals(517.2f, g.bottom(.4f), .01f)
        assertEquals(.2667f, g.bodyAlpha(.4f), .001f)
        assertEquals(.6f, g.tint(.4f), .001f)
        assertEquals(1f, g.edge(.4f), .001f)
        assertEquals(0f, g.restAlpha(.4f))
        assertEquals(109.2f + 15.6f, g.bodyY(.4f), .01f)
    }

    @Test fun `列表里没有这一行时，窗在起点上淡掉`() {
        val loose = Geometry(412f, 915f, 8f, row.copy(loose = true))
        assertEquals(listOf(0f, .5f, 1f, 1f), listOf(0f, .05f, .1f, 1f).map(loose::windowAlpha))
        assertEquals(listOf(1f, 1f), listOf(0f, 1f).map(g::windowAlpha))
    }

    @Test fun `弹簧冲过头时窗不越出屏幕，头像和名字跟着过去`() {
        assertEquals(0f, g.top(1.02f))
        assertEquals(915f, g.bottom(1.02f))
        assertTrue(g.avatarY(1.02f) < 18f)
    }

    @Test fun `冲过头再多，头像和名字也只过去几 dp；冲一点点时原样`() {
        val last = Geometry(412f, 915f, 8f, row.copy(top = 757f, bottom = 827f, avatarY = 768f, titleY = 768f))
        val scrolled = Geometry(412f, 915f, 8f, row, drift = { 400f })
        for ((at, y) in listOf(g to 193f, last to 768f, scrolled to 593f)) {
            for (over in listOf(.1f, .3f)) {
                assertTrue("往下 $y", at.avatarY(-over) - y in 5f..6f && at.titleY(-over) - y in 5f..6.1f)
                assertTrue("往上 $y", 18f - at.avatarY(1f + over) in 5f..6f && 16f - at.titleY(1f + over) in 5f..6.1f)
            }
            val little = 1f / (y - 18f) // 冲过去 1dp
            assertEquals(y + 1f, at.avatarY(-little), .05f)
            assertEquals(17f, at.avatarY(1f + little), .05f)
        }
    }

    @Test fun `往右拖过屏宽的七成二是全程，往左拖不动`() {
        assertEquals(1f, dragged(1f, 0f))
        assertEquals(.5f, dragged(1f, .36f), .001f)
        assertEquals(0f, dragged(1f, .9f))
        assertEquals(1f, dragged(1f, -.2f))
        assertEquals(.3f, dragged(.8f, .36f), .001f)
    }

    @Test fun `松手时走得够远或者甩得够快才回列表`() {
        assertTrue(settlesClosed(.6f, 0f))
        assertFalse(settlesClosed(.7f, 0f))
        assertTrue(settlesClosed(.9f, -2f))
        assertFalse(settlesClosed(.9f, 2f))
    }
}
