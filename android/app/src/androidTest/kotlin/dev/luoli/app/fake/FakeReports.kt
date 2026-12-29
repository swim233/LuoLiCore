package dev.luoli.app.fake

import android.app.Activity
import dev.luoli.app.core.Has
import dev.luoli.app.core.Permits
import dev.luoli.app.core.Want
import dev.luoli.data.Reports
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

/** 系统给的权限，记着要过哪些。系统的框不弹出来 */
class FakePermits : Permits {
    var has = Has(some = true, location = true, battery = true, notice = true)
    val asked = mutableListOf<Want>()
    override fun has() = has
    override fun ask(from: Activity, want: Want) {
        asked += want
    }
}
