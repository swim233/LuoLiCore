package dev.luoli.app.settings

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import dev.luoli.app.core.Has
import dev.luoli.app.core.Want
import dev.luoli.data.LuoliException
import dev.luoli.data.Reports
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** 开着的确认框：权限不够、关掉之前、清空之前 */
enum class Question { PERMIT, CLOSE, CLEAR }

/** 清空得怎么样。[UNREACHED] 是没连上核心服务，[FAILED] 是它回了错 */
enum class Clearing { IDLE, BUSY, DONE, UNREACHED, FAILED }

/** 设置里位置上报那两行：打开要依次问几样，问到哪一步记在这里。关了设置再打开，「清空失败」也还在 */
class ReportState(private val reports: Reports, private val scope: CoroutineScope, private val look: () -> Has, private val ask: (Want) -> Unit) {
    val on get() = reports.on
    var has by mutableStateOf(look())
        private set
    var question by mutableStateOf<Question?>(null)
        private set
    var clearing by mutableStateOf(Clearing.IDLE)
        private set

    /** 正在打开：这一回已经问过的，一样只问一次。没有在打开时为空 */
    private var asked: Set<Want>? = null

    /** 点了开关 */
    fun toggle() {
        if (on.value) question = Question.CLOSE else {
            asked = emptySet()
            next()
        }
    }

    /** 点了「未授予位置权限」 */
    fun permit() = ask(Want.PAGE)

    /** 点了「清空位置记录」 */
    fun clear() {
        clearing = Clearing.IDLE // 上一回没清成的那句到这里为止
        question = Question.CLEAR
    }

    /** 从系统的框、权限页回来，或者只是切走又回来 */
    fun resumed() {
        has = look()
        // 我们的框开着、权限还不够时等人点
        if (question == null || question == Question.PERMIT && has.location) next()
    }

    fun answer(yes: Boolean) {
        val about = question ?: return
        question = null
        if (about == Question.PERMIT) return if (yes) ask(Want.PAGE) else asked = null
        if (yes) scope.launch { if (about == Question.CLOSE) reports.turn(false) else wipe() }
    }

    private suspend fun wipe() {
        clearing = Clearing.BUSY
        clearing = reports.clear().fold({ Clearing.DONE }, { if ((it as? LuoliException)?.unreached == true) Clearing.UNREACHED else Clearing.FAILED })
        if (clearing != Clearing.DONE) return
        delay(3.seconds)
        // 这三秒里可能又清了一次
        if (clearing == Clearing.DONE) clearing = Clearing.IDLE
    }

    private fun next() {
        val before = asked ?: return
        has = look()
        question = null
        // 位置给够了就算打开，后面两样不给也不要紧
        if (has.location && !on.value) scope.launch { reports.turn(true) }
        val want = has.next(before)
        asked = want?.let { before + it }
        when (want) {
            null -> {}
            Want.PAGE -> question = Question.PERMIT
            else -> ask(want)
        }
    }
}

/** 打开时接着问哪一样，[asked] 问过的不再问。为空就是到此为止：问完了，或者位置权限还是不够 */
fun Has.next(asked: Set<Want>): Want? = when {
    !some && Want.LOCATION !in asked -> Want.LOCATION
    !location -> Want.PAGE.takeIf { it !in asked }
    !battery && Want.BATTERY !in asked -> Want.BATTERY
    !notice && Want.NOTICE !in asked -> Want.NOTICE
    else -> null
}
