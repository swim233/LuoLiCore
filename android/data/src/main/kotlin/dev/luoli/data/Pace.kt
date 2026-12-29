package dev.luoli.data

import kotlinx.serialization.Serializable

// 位置上报：该不该报、离下一次还有多久。都是纯函数，时间一律是毫秒

/**
 * 一个时刻。[up] 是开机以来过了多久，睡着的时候也算，改手机的时间不影响它；重启以后它从头数，这时才看墙上的钟 [wall]。
 * [boot] 是第几次开机，靠它认是不是同一次
 */
@Serializable
data class Stamp(val boot: Int, val up: Long, val wall: Long)

/** 从 [from] 到 [now] 过了多久。重启过、墙上的钟又比那时还早的，说不清，为空 */
internal fun since(from: Stamp, now: Stamp): Long? =
    if (from.boot == now.boot && now.up >= from.up) now.up - from.up else (now.wall - from.wall).takeIf { it >= 0 }

/** 核心服务说的间隔。[at] 是什么时候问到的，[lasts] 是从那时起还管多久，没有说就一直管着 */
@Serializable
internal data class Interval(val minutes: Int, val at: Stamp, val lasts: Long? = null) {
    fun left(now: Stamp): Long = if (lasts == null) Long.MAX_VALUE else since(at, now)?.let { lasts - it } ?: 0
}

/** 平时多少分钟一次；没取到位置的，多少分钟以后再试一次 */
private const val USUAL = 60
private const val RETRY = 10

/** 上报到哪一步了，要跨重启留住 */
@Serializable
internal data class Plan(
    val on: Boolean = false,
    /** 上一次是什么时候开始取的。为空就是马上要报一次 */
    val last: Stamp? = null,
    /** 那一次没取到：1 是头一回，过一会儿再试；2 是再试的那回，等下一个间隔。取到了是 0 */
    val missed: Int = 0,
    val interval: Interval? = null,
)

/**
 * 离该报的时候还有多久，不大于 0 就是该报了。只看离上一次过了多久，不排格子：被系统压过几小时的，醒来补一次，
 * 下一次从补的这一次算起。[minute] 是一分钟多长，调试版能调短
 */
internal fun Plan.wait(now: Stamp, minute: Long): Long {
    val passed = last?.let { since(it, now) } ?: return 0
    val usual = USUAL * minute - passed
    val changed = interval?.takeIf { it.left(now) > 0 }
    val due = when {
        changed == null -> usual
        changed.minutes * minute - passed <= changed.left(now) -> changed.minutes * minute - passed
        // 改过的间隔先到期：到期那一刻起照平时的算
        else -> maxOf(changed.left(now), usual)
    }
    return if (missed == 1) minOf(RETRY * minute - passed, due) else due
}

/** 开始取了。先当成没取到，取到了再改回来：取到一半被系统关掉的，也会过一会儿再试 */
internal fun Plan.started(now: Stamp) = copy(last = now, missed = if (missed == 1) 2 else 1)

/** 重启以后头一次看时，把以前的时刻换算到这一次开机上。之后再改手机的时间，就不影响了 */
internal fun Plan.rebased(now: Stamp): Plan {
    fun moved(from: Stamp): Stamp? {
        if (from.boot == now.boot && now.up >= from.up) return from
        return since(from, now)?.let { Stamp(now.boot, now.up - it, now.wall - it) }
    }
    return copy(last = last?.let(::moved), interval = interval?.let { old -> moved(old.at)?.let { old.copy(at = it) } })
}
