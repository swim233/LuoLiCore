package dev.luoli.app.fake

import android.app.Activity
import dev.luoli.app.core.Has
import dev.luoli.app.core.Permits
import dev.luoli.app.core.Want
import dev.luoli.data.Here
import dev.luoli.data.Place
import dev.luoli.data.Places
import dev.luoli.data.Reports
import dev.luoli.data.Trouble
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.flow.MutableStateFlow

/** 位置上报：只有开关，不真的取位置。[cleared] 是清空的结果，给了才算清完 */
class FakeReports : Reports {
    override val on = MutableStateFlow(false)
    override suspend fun turn(on: Boolean) {
        this.on.value = on
    }

    var cleared = CompletableDeferred<Result<Unit>>()
    override suspend fun clear() = cleared.await()
}

/** 标记的地点：都留在手上。位置、连着的 Wi-Fi 由用例给 */
class FakePlaces : Places {
    override val places = MutableStateFlow<List<Place>?>(emptyList())
    var refreshed = 0
    /** 问核心服务的都回这个，为空就是成了 */
    var trouble: Trouble? = null
    /** 问核心服务的先等它 */
    var gate = CompletableDeferred(Unit)
    /** 取到的位置误差多少，给了才算取完；给空是没取到 */
    var found = CompletableDeferred<Double?>(12.0)
    var joined: String? = null
    /** 取过、停掉过几次 */
    var asked = 0
    var stopped = 0

    override suspend fun refresh(): Trouble? {
        refreshed++
        return trouble
    }

    override suspend fun here(): Here? {
        asked++
        val accuracy = try {
            found.await()
        } catch (e: CancellationException) {
            stopped++
            throw e
        }
        return accuracy?.let { object : Here { override val accuracy = it } }
    }

    override suspend fun wifi() = joined
    override suspend fun add(here: Here, name: String, wifi: List<String>) = change { it + Place("p${it.size + 1}", name, wifi) }
    override suspend fun edit(id: String, name: String, wifi: List<String>) = change { all -> all.map { if (it.id == id) Place(id, name, wifi) else it } }
    override suspend fun remove(id: String) = change { all -> all.filter { it.id != id } }

    private suspend fun change(to: (List<Place>) -> List<Place>): Trouble? {
        gate.await()
        if (trouble == null) places.value = to(places.value.orEmpty())
        return trouble
    }
}

/** 系统给的权限，记着要过哪些。系统的框不弹出来 */
class FakePermits : Permits {
    var has = Has(some = true, location = true, battery = true, notice = true)
    val asked = mutableListOf<Want>()
    override fun has() = has
    override fun ask(from: Activity, want: Want) {
        asked += want
    }
}
