package dev.luoli.app.settings

import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import dev.luoli.data.Here
import dev.luoli.data.Place
import dev.luoli.data.Places
import dev.luoli.data.Trouble
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch

/** 误差超过这么多米，提醒到窗边重新取 */
private const val ROUGH = 50

/** 标记、编辑一个地点的框。[place] 为空是标记此刻的位置 */
@Stable
class PlaceForm(val place: Place?) {
    val name = TextFieldState(place?.name.orEmpty())
    val word get() = name.text.trim().toString()

    /** 列出来的 Wi-Fi，和用不用它 */
    var wifi by mutableStateOf(place?.wifi.orEmpty().map { it to true })
        private set
    var here by mutableStateOf<Here?>(null)
    var finding by mutableStateOf(false)
    /** 正在保存、删除 */
    var busy by mutableStateOf(false)
    /** 改成了问要不要删除 */
    var removing by mutableStateOf(false)

    /** 没成的那一次：那时的名称，和为什么。名称改了就不提了 */
    private var failed by mutableStateOf<Pair<String, Trouble>?>(null)
    var trouble: Trouble?
        get() = failed?.takeIf { it.first == word }?.second
        set(value) {
            failed = value?.let { word to it }
        }

    val rough get() = here?.let { it.accuracy > ROUGH } == true
    val ready get() = !busy && word.isNotEmpty() && (place != null || here != null && !finding)
    val used get() = wifi.filter { it.second }.map { it.first }

    fun use(name: String) {
        wifi = wifi.map { (one, on) -> one to if (one == name) !on else on }
    }

    /** 正连着的也列出来。标记时默认用它，编辑时由人打开 */
    fun join(name: String) {
        if (wifi.any { it.first == name }) return
        wifi = if (place == null) listOf(name to true) else wifi + (name to false)
    }
}

/** 标记的地点那一页：列表，和开着的框 */
class PlacesState(private val places: Places, val on: StateFlow<Boolean>, private val scope: CoroutineScope) {
    val all get() = places.places
    /** 上一次重新取时没连上 */
    var unreached by mutableStateOf(false)
        private set
    var form by mutableStateOf<PlaceForm?>(null)
        private set
    /** 取位置、看连着什么 Wi-Fi，框关掉就停 */
    private var looking: Job? = null

    /** 打开了那一页 */
    fun opened() {
        scope.launch { unreached = places.refresh() == Trouble.OFFLINE }
    }

    fun mark() {
        form = PlaceForm(null)
        locate()
    }

    fun edit(place: Place) {
        val form = PlaceForm(place).also { form = it }
        looking = scope.launch { places.wifi()?.let(form::join) }
    }

    /** 取此刻的位置。再取没取到的，留着上一次的 */
    fun locate() {
        val form = form ?: return
        if (form.finding) return
        form.finding = true
        looking = scope.launch {
            coroutineScope {
                launch { places.wifi()?.let(form::join) }
                places.here()?.let { form.here = it }
                form.finding = false
            }
        }
    }

    fun close() {
        looking?.cancel()
        form = null
    }

    fun save() {
        val form = form?.takeIf { it.ready } ?: return
        val place = form.place
        if (place != null && form.word == place.name && form.used == place.wifi) return close()
        send(form) { if (place == null) places.add(form.here!!, form.word, form.used) else places.edit(place.id, form.word, form.used) }
    }

    fun remove() {
        val form = form ?: return
        val place = form.place ?: return
        if (!form.busy) send(form) { places.remove(place.id) }
    }

    private fun send(form: PlaceForm, ask: suspend () -> Trouble?) {
        form.busy = true
        form.trouble = null
        scope.launch {
            form.trouble = ask()
            form.busy = false
            // 等着的时候可能已经关掉，又开了别的
            if (form.trouble == null && this@PlacesState.form === form) close()
        }
    }
}
