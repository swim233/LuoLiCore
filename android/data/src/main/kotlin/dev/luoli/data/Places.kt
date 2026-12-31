package dev.luoli.data

import kotlinx.coroutines.flow.StateFlow

/** 标记的一个地点，给界面看的：没有坐标。不是 data class，名称不经 toString 出去 */
class Place(val id: String, val name: String, val wifi: List<String>)

/** 取到的此刻的位置，标记时原样交回来。坐标不给界面看，只有误差（米） */
interface Here {
    val accuracy: Double
}

/** 改地点没改成：同名、满了、没连上、别的 */
enum class Trouble { DUPLICATE, FULL, OFFLINE, OTHER }

/** 标记的地点。增、改、删都是等核心服务说好了才算；返回为空就是成了 */
interface Places {
    /** 按标记的先后。还没取到过时为空，没有登录时也为空 */
    val places: StateFlow<List<Place>?>
    /** 重新取一遍 */
    suspend fun refresh(): Trouble?

    /** 取此刻的位置，没取到为空。不等了就停下 */
    suspend fun here(): Here?
    /** 此刻连着的 Wi-Fi 的名称，没连、读不到为空 */
    suspend fun wifi(): String?
    /** 把 [here] 标成 [name] */
    suspend fun add(here: Here, name: String, wifi: List<String>): Trouble?
    /** 改名称、Wi-Fi，别的照原来的 */
    suspend fun edit(id: String, name: String, wifi: List<String>): Trouble?
    suspend fun remove(id: String): Trouble?
}
