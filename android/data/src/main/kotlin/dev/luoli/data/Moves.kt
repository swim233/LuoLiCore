package dev.luoli.data

import kotlin.math.asin
import kotlin.math.cos
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt
import kotlinx.serialization.Serializable

// 标记的地点：在里面还是外面，什么时候该报进入、离开。都不碰手机和网络，时间一律是毫秒。规则见 docs/behavior/clients.md「位置上报」

/** 标记的一个地点，写法就是接口的。不是 data class：坐标、Wi-Fi 的名称不能经 toString 跑进日志 */
@Serializable
internal class PlaceDto(
    val id: String, val name: String, val latitude: Double, val longitude: Double, val radius: Double,
    val wifi: List<String> = emptyList(), val resident: Boolean = false,
) {
    val center get() = Where(latitude, longitude, radius)
    val sound get() = latitude in -90.0..90.0 && longitude in -180.0..180.0 && radius > 0
    fun sameSpot(other: PlaceDto) = latitude == other.latitude && longitude == other.longitude && radius == other.radius
}

/** 一处坐标和它的误差。同上，不是 data class */
@Serializable
internal class Where(val latitude: Double, val longitude: Double, val accuracy: Double)

internal enum class Side { IN, OUT, UNSURE }

/** 离地点的边还有多远，已经扣掉误差。大于 0 就是确实在外面。算法、判据同核心服务的 where.ts */
private fun PlaceDto.gap(from: Where): Double = meters(from) - from.accuracy - radius

private fun PlaceDto.meters(from: Where): Double {
    val dLat = Math.toRadians(latitude - from.latitude)
    val dLng = Math.toRadians(longitude - from.longitude)
    val h = sin(dLat / 2).let { it * it } +
        cos(Math.toRadians(from.latitude)) * cos(Math.toRadians(latitude)) * sin(dLng / 2).let { it * it }
    return 2 * 6_371_008.8 * asin(min(1.0, sqrt(h)))
}

internal fun PlaceDto.side(from: Where): Side = when {
    gap(from) > 0 -> Side.OUT
    meters(from) <= radius && from.accuracy <= radius -> Side.IN
    else -> Side.UNSURE
}

/** 连着那里的 Wi-Fi，人却在边界以外这么多米：多半是路由器搬了家，或者是随身带着的 */
private const val FAR = 1000

/** 有动静以后等着看什么：JOIN 连上了 Wi-Fi，直接报进入；BOTH 两种办法都说离开；OUT、IN 要看到确实在外面、在里面 */
internal enum class Why { JOIN, BOTH, OUT, IN }

/** 有了动静，隔一阵看一次。[next] 是下一次看第几步，[by] 是哪种办法说的 */
@Serializable
internal data class Look(
    val why: Why, val by: String, val from: Stamp, val next: Int = 0,
    /** 围栏带来的位置，没取到时用 */
    val where: Where? = null,
    /** 刚连上、还没报就又断了，是什么时候断的 */
    val lost: Stamp? = null,
)

/** 报过离开以后再取一次。[tried] 是上一次取的时候，还没取过就是报离开的时候 */
@Serializable
internal data class Again(val left: Stamp, val tried: Stamp, val times: Int = 0)

/** 一个地点此刻怎么样 */
@Serializable
internal data class Spot(
    /** 为空就是还不知道 */
    val inside: Boolean? = null,
    /** 第几个报的进入，越大越近；没报过、报过离开的是 0。和核心服务的 entered 一个意思，悄悄记的不改它 */
    val entered: Long = 0,
    /** 这一次来了以后连过那里的 Wi-Fi */
    val linked: Boolean = false,
    val look: Look? = null,
    val again: Again? = null,
    /** 有一阵没看着，那以前多半正要离开。取到位置以后还没出去的，接着看 */
    val doubt: Boolean = false,
    /** Wi-Fi 是什么时候断的，只给调数的记录用 */
    val lost: Stamp? = null,
)

/** 连着哪个地点的 Wi-Fi。[far] 是人离那里太远，不作数 */
@Serializable
internal data class Joined(val place: String, val far: Boolean = false)

/** 围栏登记了没有。LOST 是丢了，要自己取一次位置再登记；OWED 只差登记 */
internal enum class Fences { LOST, OWED, SET }

/** 进出看到哪一步了，要跨重启留住。没有坐标（[Look.where] 印不出来）和名称 */
@Serializable
internal data class Track(
    /** 从第几次开机起一直看着的。不是这一次就是断过 */
    val boot: Int = -1,
    val fences: Fences = Fences.LOST,
    /** 断过以后还没取到过位置、还没看过连着什么 Wi-Fi：头一次看到的只悄悄记 */
    val blind: Boolean = false,
    val deaf: Boolean = false,
    /** 自己取的那一次 */
    val first: Again? = null,
    val spots: Map<String, Spot> = emptyMap(),
    /** 后连上的在后 */
    val links: List<Joined> = emptyList(),
    val entries: Long = 0,
    /** 上一个进出的点写的是几点 */
    val moved: Long = 0,
    /** 上一次有动静 */
    val seen: Stamp? = null,
)

/** 要报的一个点。[at] 是墙上的钟 */
internal class Draft(val reason: String, val at: Long, val where: Where, val place: String? = null)

/** 有动静以后第几分钟去看 */
private val STEPS = listOf(0, 1, 2, 4, 6, 10, 15)
/** 报过离开以后隔多久再取，最多取几次 */
private const val AGAIN = 1.5
private const val TIMES = 4
/** 围栏丢了时自己取的那一次，没取到隔多久再试，最多取几次 */
private const val FIRST = 10.0
private const val FIRSTS = 2

/** 看一眼。[track] 从原来的样子一步步改，改完由外面存下；[points] 是要报的，[notes] 是给调数的记录 */
internal class Moves(track: Track, private val places: List<PlaceDto>, private val now: Stamp, private val minute: Long) {
    var track = track
        private set
    val points = mutableListOf<Draft>()
    val notes = mutableListOf<List<Pair<String, Any?>>>()

    private fun spot(id: String) = track.spots[id] ?: Spot()
    private fun set(id: String, spot: Spot) {
        track = track.copy(spots = track.spots + (id to spot))
    }

    private fun note(vararg fields: Pair<String, Any?>) {
        notes += fields.toList()
    }

    /** 正连着、作数的 */
    private val here get() = if (track.deaf) emptyList() else track.links.filter { !it.far }.map { it.place }
    private fun elsewhere(id: String) = here.isNotEmpty() && id !in here

    /** 在里面，而且最近一次进的就是它 */
    private fun latest(id: String): Boolean {
        val one = spot(id)
        return one.inside == true && track.spots.none { (other, it) -> other != id && it.inside == true && it.entered >= one.entered }
    }

    // ---- 断过 ----

    /** 有一阵没看着（开机、更新、刚打开、停了很久）。那一阵里的进出说不清是几点的事 */
    fun gap() {
        track = track.copy(
            boot = now.boot, fences = Fences.LOST, blind = true, deaf = true, first = null,
            spots = track.spots.mapValues { (_, it) -> it.copy(look = null, again = null, doubt = it.inside == true && (it.doubt || it.look != null)) },
        )
    }

    fun seen() {
        track = track.copy(seen = now)
    }

    /** 围栏丢了 */
    fun unfenced() {
        track = track.copy(fences = Fences.LOST)
    }

    /** 要不要登记围栏了。丢过的先安排自己取一次；[locatable] 是系统的定位开着，关着时登记不上，登记过的也作废 */
    fun fence(locatable: Boolean): Boolean {
        if (!locatable) unfenced()
        if (places.isEmpty() || !locatable) return false
        if (track.fences == Fences.LOST) track = track.copy(fences = Fences.OWED, first = Again(now, now))
        return track.fences == Fences.OWED
    }

    /**
     * 地点从 [before] 变成了现在的。位置、大小变了的重新认；[marked] 是刚在那里标的，直接算在里面。
     * [names] 是连着的 Wi-Fi：标的 Wi-Fi 改了不是「断了」，悄悄认
     */
    fun placed(before: List<PlaceDto>, names: List<String?>?, marked: String? = null) {
        val kept = places.filter { place -> before.any { it.id == place.id && it.sameSpot(place) } }.mapTo(mutableSetOf()) { it.id }
        val others = places.any { it.id !in kept && it.id != marked } || before.any { old -> old.id !in kept }
        track = track.copy(
            spots = places.associate { it.id to if (it.id in kept) spot(it.id) else Spot(inside = if (it.id == marked) true else null) },
            links = track.links.filter { it.place in kept },
            fences = when {
                others -> Fences.LOST
                // 只多了刚标的那一个：位置刚取过，只差登记
                kept.size < places.size && (before.isEmpty() || track.fences == Fences.SET) -> Fences.OWED
                else -> track.fences
            },
            deaf = track.deaf || names == null,
            first = track.first.takeIf { places.isNotEmpty() },
        )
        if (!track.deaf) link(linked(names.orEmpty()))
    }

    // ---- 动静 ----

    /** 连着的这些 Wi-Fi 各是哪个地点的。标在几个地点上的同一个名称不算 */
    fun linked(names: List<String?>): List<String> =
        names.mapNotNull { name -> places.filter { name != null && name in it.wifi }.singleOrNull()?.id }.reversed().distinct().reversed()

    private fun link(to: List<String>) {
        track = track.copy(links = to.map { id -> track.links.find { it.place == id } ?: Joined(id) })
        here.forEach { set(it, spot(it).copy(linked = true)) }
    }

    /**
     * 现在连着 [names] 这些 Wi-Fi，后连上的在后，没读到名称的为空。[known] 是这个进程见过连着的地点：不在里面的，
     * 有名称没读到时说不准是断了，还是就是没读到的那个
     */
    fun wifi(names: List<String?>, known: Set<String>) {
        val to = linked(names)
        val unread = null in names
        if (track.deaf) {
            if (unread && to.isEmpty()) return
            track.links.filter { it.place !in to }.forEach { (id) -> set(id, spot(id).let { it.copy(doubt = it.doubt || it.inside == true) }) }
            track = track.copy(deaf = false)
            link(to)
            return resume()
        }
        val from = track.links
        val gone = from.filter { it.place !in to && (!unread || it.place in known) }
        val stay = from.filter { it.place !in to && it !in gone }.map { it.place }
        val before = from.map { it.place }
        // 刚开机时 Wi-Fi 要过几秒才连上，也是头一次看到
        val fresh = track.blind && track.first?.let { (since(it.tried, now) ?: 0) < minute } == true
        link(stay + to)
        gone.filter { !it.far }.forEach { (id) ->
            val one = spot(id)
            when {
                one.look?.why == Why.JOIN -> set(id, one.copy(look = one.look.copy(lost = now), lost = now))
                one.inside != false -> set(id, one.copy(look = Look(Why.OUT, "wifi", now, next = 1), lost = now))
            }
        }
        to.filter { it !in before }.forEach { id ->
            val one = spot(id)
            one.lost?.let { note("kind" to "wifi", "away" to since(it, now)) }
            val look = if (one.look?.why == Why.JOIN) one.look.copy(lost = null) else if (fresh || latest(id)) null else Look(Why.JOIN, "wifi", now)
            set(id, one.copy(look = look, lost = null, doubt = false))
        }
    }

    /** 围栏说离开、进入了 [ids]，那时在 [where] */
    fun crossed(leave: Boolean, ids: List<String>, where: Where?) = ids.filter { id -> places.any { it.id == id } }.forEach { id ->
        val one = spot(id)
        val look = when {
            one.look?.why == Why.JOIN -> return@forEach
            leave && id in here -> return@forEach
            // 本来就在外面的；提前说过进入、还没真到的，是路过
            leave && (one.inside == false || one.look?.why == Why.IN && one.inside != true) -> null
            leave && one.linked -> Look(Why.BOTH, "both", now, where = where)
            leave -> Look(Why.OUT, "fence", now)
            latest(id) || elsewhere(id) -> return@forEach
            else -> Look(Why.IN, "fence", now)
        }
        set(id, one.copy(look = look, doubt = false))
    }

    // ---- 什么时候看 ----

    /** 离下一步还有多久。几步都走完了的为空 */
    private fun Look.wait() = STEPS.getOrNull(next)?.let { it * minute - (since(from, now) ?: Long.MAX_VALUE / 2) }
    private fun Again.wait(gap: Double, most: Int) =
        if (times < most) (gap * minute).toLong() - (since(tried, now) ?: Long.MAX_VALUE / 2) else null
    /** 头一次马上取 */
    private fun Again.waitFirst() = if (times == 0) 0 else wait(FIRST, FIRSTS)

    /** 离最近的一步还有多久，没有要看的为空 */
    fun wait(): Long? = (track.spots.values.flatMap { listOf(it.look?.wait(), it.again?.wait(AGAIN, TIMES)) } + track.first?.waitFirst())
        .filterNotNull().minOrNull()

    /**
     * 到点的都往后推一步，返回要不要取位置。先推再取：取到一半被关掉的，下一步还会看。[busy] 是正取着，到点的等同一个结果；
     * 没在取、几步却都走完了的，是最后一次取到一半被关掉了，再取一次
     */
    fun begin(busy: Boolean): Boolean {
        var due = false
        fun <T> T.step(wait: Long?, to: (T) -> T): T =
            if (if (wait == null) busy else wait > 0) this else to(this).also { due = true }
        track = track.copy(
            first = track.first?.let { it.step(it.waitFirst()) { one -> one.copy(tried = now, times = one.times + 1) } },
            spots = track.spots.mapValues { (_, spot) ->
                spot.copy(
                    look = spot.look?.let { it.step(it.wait()) { one -> one.copy(next = one.after()) } },
                    again = spot.again?.let { it.step(it.wait(AGAIN, TIMES)) { one -> one.copy(tried = now, times = one.times + 1) } },
                )
            },
        )
        return due
    }

    /** 睡过了几步的，一起跳过去 */
    private fun Look.after(): Int {
        val passed = since(from, now) ?: Long.MAX_VALUE
        return maxOf(next + 1, STEPS.indexOfFirst { it * minute > passed }.takeIf { it >= 0 } ?: STEPS.size).coerceAtMost(STEPS.size)
    }

    // ---- 下结论 ----

    /**
     * 取完了一次，没取到时 [fix] 为空。有动静的地点下得了结论就报；没有动静的不报，这次的点报出去了才悄悄记。
     * [timed]：定时的也在等它；[quick]：是她要的那次，不够准，只认确实的
     */
    fun settle(fix: Fix?, timed: Boolean = false, quick: Boolean = false) {
        val seen = fix?.let { Where(it.latitude, it.longitude, it.accuracy) }
        fun PlaceDto.beyond() = seen != null && gap(seen) > FAR
        if (seen != null && !track.deaf) {
            track = track.copy(links = track.links.map { link -> link.copy(far = places.any { it.id == link.place && it.beyond() }) })
        }
        // 连着哪里的 Wi-Fi，人就在哪里。刚连上就断了的也算
        val joining = places.filter { spot(it.id).look?.why == Why.JOIN && !it.beyond() }.map { it.id }
        val anchor = (joining - here.toSet() + here).lastOrNull()?.let { id -> places.first { it.id == id } }
        val drifted = anchor != null && seen != null && anchor.side(seen) == Side.OUT
        if (drifted) note("kind" to "drift", "far" to false)
        if (track.links.any { it.far }) note("kind" to "drift", "far" to true)
        val at = if (drifted || seen == null) anchor?.center else seen
        val time = now.wall - (fix?.age?.inWholeMilliseconds ?: 0)

        val leaves = mutableListOf<Draft>()
        val enters = mutableListOf<Pair<PlaceDto, Draft>>()
        var scheduled = timed && fix != null

        fun sideOf(place: PlaceDto) = if (place.id in here) Side.IN else at?.let(place::side)

        /** [then] 是报了以后还接着看的 */
        fun leave(place: PlaceDto, by: String, from: Stamp, where: Where, then: Look? = null) {
            leaves += Draft("leave", time, where, place.id)
            note("kind" to "move", "leave" to true, "by" to by, "wait" to since(from, now))
            set(place.id, Spot(inside = false, look = then, again = Again(now, now), lost = spot(place.id).lost))
        }

        fun enter(place: PlaceDto, by: String, from: Stamp) {
            enters += place to Draft("enter", if (fix == null) now.wall - (since(from, now) ?: 0) else time, at ?: place.center, place.id)
            note("kind" to "move", "leave" to false, "by" to by, "wait" to since(from, now))
        }

        for (place in places) {
            val one = spot(place.id)
            val look = one.look
            val linked = place.id in here
            val side = sideOf(place)
            // 记着在里面，这次却确实在外面：不管是哪种动静引出来的，都是离开了。有一阵没看着的，说不清是几点走的，不报
            val gone = one.inside == true && side == Side.OUT && !track.blind
            if (look != null && !quick) note("kind" to "look", "by" to look.by, "step" to look.next, "side" to side?.name?.lowercase())
            // 没有下一步的就算了
            fun Look.more() = takeIf { quick || it.next < STEPS.size }
            // 取到了还下不了结论：还是原来的样子
            fun stay(look: Look?) = set(place.id, one.copy(look = look?.more()))
            when (look?.why) {
                Why.JOIN -> when {
                    !place.beyond() -> enter(place, look.by, look.from)
                    gone -> leave(place, look.by, look.from, at!!)
                    else -> set(place.id, one.copy(look = null, linked = false))
                }
                Why.OUT, Why.BOTH -> when {
                    linked -> stay(null)
                    side == Side.OUT -> leave(place, look.by, look.from, at!!)
                    look.why == Why.OUT || quick -> stay(look)
                    side == Side.IN -> stay(look.copy(why = Why.OUT, where = null))
                    else -> leave(place, look.by, look.from, at ?: look.where ?: place.center)
                }
                // 围栏常常提前响，人还在路上。真到的时候它不会再响，所以在外面、报了离开也接着看
                Why.IN -> when {
                    gone -> leave(place, look.by, look.from, at!!, then = look.more().takeIf { !elsewhere(place.id) })
                    elsewhere(place.id) -> stay(null)
                    side == Side.IN -> if (latest(place.id)) stay(null) else enter(place, look.by, look.from)
                    else -> stay(look)
                }
                null -> {}
            }

            // 报过离开以后再取的那一次。刚离开时取的不算，要隔一段
            val again = spot(place.id).again?.takeIf { enters.none { (it) -> it === place } && leaves.none { it.place == place.id } } ?: continue
            val sure = fix != null && side != Side.UNSURE && (since(again.left, now) ?: 0) - fix.age.inWholeMilliseconds >= minute
            when {
                !sure && (quick || again.times < TIMES) -> {}
                sure && side == Side.IN && !elsewhere(place.id) -> enter(place, "again", again.left)
                else -> {
                    set(place.id, spot(place.id).copy(again = null))
                    if (fix != null) scheduled = true
                }
            }
        }

        // 离得近的、连着 Wi-Fi 的放在最后：核心服务以最后进的为准
        for ((place, draft) in enters.sortedWith(compareBy({ it.first === anchor }, { -(at?.let(it.first::meters) ?: 0.0) }))) {
            val look = spot(place.id).look
            val cut = look?.why == Why.JOIN && place.id !in here
            track = track.copy(entries = track.entries + 1)
            set(
                place.id,
                Spot(
                    inside = true, entered = track.entries, linked = place.id in here || cut, lost = look?.lost,
                    look = if (cut) Look(Why.OUT, "wifi", look.lost ?: now, next = 1) else null,
                ),
            )
            leaves += draft
        }

        if (!quick) {
            val first = track.first
            if (at != null && (track.blind || first != null)) {
                scheduled = true
                track = track.copy(blind = false, first = null)
            } else if (first != null && first.times >= FIRSTS) track = track.copy(first = null)
        }
        // 其余的悄悄记，但要等这次的点报出去：不然手机以为自己知道了，核心服务还不知道，那里自己的动静来了也不会再报
        if (at != null && (quick || scheduled || leaves.isNotEmpty())) for (place in places) {
            val one = spot(place.id)
            if (one.again != null || enters.any { (it) -> it === place }) continue
            when (sideOf(place)) {
                Side.IN -> if (!elsewhere(place.id)) set(place.id, one.copy(inside = true, linked = one.linked || place.id in here))
                Side.OUT -> set(place.id, one.copy(inside = false, linked = false))
                else -> {}
            }
        }
        resume()

        // 各差 1 毫秒，也不早于上一个进出：核心服务照时刻排先后
        var last = track.moved
        fun after(at: Long) = if (at <= last && last - at < 60_000) last + 1 else at
        leaves.forEach { draft ->
            last = after(draft.at)
            points += Draft(draft.reason, last, draft.where, draft.place)
        }
        track = track.copy(moved = last)
        if (at != null && (quick || scheduled && leaves.isEmpty())) {
            points += Draft(if (quick) "requested" else "scheduled", if (leaves.isEmpty()) time else after(time), at)
        }
    }

    /** 没看着的那一阵以前正要离开的，取到位置以后还没出去：照「断了」接着看 */
    private fun resume() {
        if (track.blind || track.deaf) return
        track.spots.filterValues { it.doubt }.forEach { (id, one) ->
            val go = one.inside == true && one.look == null && id !in here
            set(id, one.copy(doubt = false, look = if (go) Look(Why.OUT, "wifi", now, next = 1) else one.look))
        }
    }
}
