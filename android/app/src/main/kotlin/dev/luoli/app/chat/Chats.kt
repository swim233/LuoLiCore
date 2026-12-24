package dev.luoli.app.chat

import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.setValue
import dev.luoli.data.Kind
import dev.luoli.data.LuoliRepository
import kotlin.time.Clock
import kotlinx.coroutines.CoroutineScope

/** 打开过的会话，和正开着的那个。进程被系统收走时存下开着哪个、各自写了一半的字，再打开时接着用 */
@Stable
class Chats(private val repo: LuoliRepository, private val scope: CoroutineScope, private val clock: Clock) {
    private val all = ArrayList<ChatState>()
    var open by mutableStateOf<ChatState?>(null)

    /** [id] 为空是新对话，每次都另开一个 */
    fun of(id: String?, kind: Kind, title: String?, written: String = ""): ChatState =
        all.firstOrNull { id != null && it.id == id } ?: ChatState(id, kind, title, repo, scope, clock, written).also { all += it }

    companion object {
        /** 一个会话四样：id、种类、名字、写了一半的字。正开着的放在最前面，第一项写明有没有 */
        fun saver(repo: LuoliRepository, scope: CoroutineScope, clock: Clock): Saver<Chats, Any> = listSaver(
            save = { chats ->
                val open = chats.open
                val kept = listOfNotNull(open) + chats.all.filter { it !== open && it.id != null && it.draft.text.isNotEmpty() }
                listOf((open != null).toString()) + kept.flatMap { listOf(it.id, it.kind.name, it.title, it.draft.text.toString()) }
            },
            restore = { saved ->
                Chats(repo, scope, clock).apply {
                    val states = saved.drop(1).chunked(4).map { (id, kind, title, written) -> of(id, Kind.valueOf(kind!!), title, written.orEmpty()) }
                    if (saved[0].toBoolean()) open = states.first()
                }
            },
        )
    }
}
