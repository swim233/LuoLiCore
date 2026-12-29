package dev.luoli.app

import dev.luoli.app.core.Has
import dev.luoli.app.core.Want
import dev.luoli.app.settings.Question
import dev.luoli.app.settings.ReportState
import dev.luoli.data.Reports
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** 打开位置上报时依次要什么 */
class ReportStateTest {
    private val reports = object : Reports {
        override val on = MutableStateFlow(false)
        override suspend fun turn(on: Boolean) {
            this.on.value = on
        }
        override suspend fun clear() = Result.success(Unit)
    }
    private var has = Has(some = false, location = false, battery = false, notice = false)
    private val asked = mutableListOf<Want>()
    private val state = ReportState(reports, CoroutineScope(Dispatchers.Unconfined), { has }) { asked += it }
    private val on get() = reports.on.value

    /** 系统的框、页面关掉了，这时给到 [now] */
    private fun back(now: Has = has) {
        has = now
        state.resumed()
    }

    @Test fun 缺什么要什么_位置给够了就算打开_电池和通知不给也算() {
        state.toggle()
        assertEquals(listOf(Want.LOCATION), asked)
        back(has.copy(some = true))
        assertEquals("要「始终允许」之前先说明", Question.PERMIT, state.question)
        state.answer(true)
        assertEquals(listOf(Want.LOCATION, Want.PAGE), asked)
        assertFalse(on)
        back(has.copy(location = true))
        assertTrue(on)
        back()
        back()
        assertEquals(listOf(Want.LOCATION, Want.PAGE, Want.BATTERY, Want.NOTICE), asked)
        back()
        assertEquals("一样只问一次", 4, asked.size)
        assertTrue(on)
    }

    @Test fun 给过的不问() {
        has = Has(some = true, location = true, battery = true, notice = false)
        state.toggle()
        assertEquals(listOf(Want.NOTICE), asked)
        assertTrue(on)
    }

    @Test fun 去了系统页还是没给够_停在关着_不接着问_再点从头来() {
        has = has.copy(some = true)
        state.toggle()
        state.answer(true)
        back()
        assertFalse(on)
        assertEquals(null, state.question)
        assertEquals(listOf(Want.PAGE), asked)
        back(has.copy(location = true))
        assertFalse("这一回已经算了，不会过后自己打开", on)
        state.toggle()
        assertTrue(on)
    }

    @Test fun 说明的框上点了取消_后来给了权限也不自己打开() {
        has = has.copy(some = true)
        state.toggle()
        state.answer(false)
        back(has.copy(location = true))
        assertFalse(on)
        assertEquals(emptyList<Want>(), asked)
    }

    @Test fun 说明的框开着时自己去给了权限_回来就打开_没给就留着框() {
        has = has.copy(some = true)
        state.toggle()
        back()
        assertEquals(Question.PERMIT, state.question)
        back(has.copy(location = true))
        assertEquals(null, state.question)
        assertTrue(on)
    }
}
