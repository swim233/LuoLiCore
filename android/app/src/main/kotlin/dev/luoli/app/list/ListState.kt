package dev.luoli.app.list

import androidx.compose.animation.core.AnimationState
import androidx.compose.animation.core.animateTo
import androidx.compose.animation.core.spring
import androidx.compose.foundation.gestures.ScrollScope
import androidx.compose.foundation.gestures.TargetedFlingBehavior
import androidx.compose.foundation.gestures.stopScroll
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.pager.PagerState
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import dev.luoli.data.Kind
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.roundToInt
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

/** 顶上那一排分类，从左到右。空是全部 */
val KINDS = listOf(null, Kind.GROUP, Kind.PRIVATE, Kind.WEB, Kind.CLI)

/** 滑动停下来的走法，不冲过头 */
private val SLIDE = spring(stiffness = 400f, visibilityThreshold = .5f)

/** 离停稳还差一页宽的这么多，约 8dp，就不算在滚了 */
private const val NEAR = .02f

/** 一类的列表自己记着的。那一页滑走以后也还在 */
@Stable
class Page {
    val scroll = LazyListState()

    /** 上次排在第一行的是谁 */
    var first: String? = null
}

/** 列表自己记着的：在哪一类、搜什么、每一类滚到哪 */
@Stable
class ListState(private val scope: CoroutineScope, kind: Kind? = null) {
    /** 一类一页。去隔得远的一类时，中间的几页先抽掉，停稳了再放回来 */
    var pages by mutableStateOf(KINDS)
        private set
    val pager = PagerState(KINDS.indexOf(kind)) { pages.size }
    val kind get() = pages[pager.currentPage]

    private val each = KINDS.associateWith { Page() }
    fun page(kind: Kind?) = each.getValue(kind)
    val scroll get() = page(kind).scroll

    val query = TextFieldState()
    val away = Away()

    private var tail: Job? = null

    /** 正滑去第几页，和滑到了哪。停稳了是空；半路被手指按住的，松手时还记着 */
    private var bound: Int? = null
    private var reached = 0f

    /**
     * 松手以后去哪一页。甩得够快（一秒走得完一页）就去那一边，不然去近的那一页。
     * 上一下没停稳又往同一边甩，从它要去的那一页接着算；往回甩，从按住的地方算。
     */
    val fling = object : TargetedFlingBehavior {
        override suspend fun ScrollScope.performFling(initialVelocity: Float, onRemainingDistanceUpdated: (Float) -> Unit): Float {
            val at = pager.currentPage + pager.currentPageOffsetFraction
            val fast = pager.layoutInfo.pageSize
            val was = bound
            val held = if (was == null) at else reached
            val to = when {
                initialVelocity > fast -> if (was != null && was > held && at >= held) was + 1 else floor(minOf(at, held)).toInt() + 1
                initialVelocity < -fast -> if (was != null && was < held && at <= held) was - 1 else ceil(maxOf(at, held)).toInt() - 1
                else -> at.roundToInt()
            }
            glide(to.coerceIn(pages.indices), initialVelocity)
            return 0f
        }
    }

    /** 点了顶上的分类：回到最上面，那一页从它那一侧滑进来 */
    fun show(kind: Kind?) {
        page(kind).scroll.requestScrollToItem(0)
        scope.launch {
            scroll.stopScroll() // 列表自己停下的那一刻，会叫页也停到近的那一页
            pager.stopScroll()
            skipTo(kind)
            pager.scroll { glide(pages.indexOf(kind), 0f) }
        }
    }

    /** 要从 [kind] 里的一行长出窗来：页还差一点没停稳的，直接停稳 */
    fun settle(kind: Kind?) {
        if (kind == this.kind && pager.currentPageOffsetFraction == 0f) return
        arrive()
        pager.requestScrollToPage(pages.indexOf(kind))
    }

    /** 停稳了就把抽掉的几页放回来 */
    suspend fun mend() = snapshotFlow { pages != KINDS && !pager.isScrollInProgress && pager.currentPageOffsetFraction == 0f }.collect { still ->
        if (!still) return@collect
        arrive()
        val here = kind
        pages = KINDS
        pager.requestScrollToPage(KINDS.indexOf(here))
    }

    private fun arrive() {
        tail?.cancel()
        bound = null
    }

    /** 让 [kind] 排到此刻看得见的几页旁边。看得见的一页也不动，画面不会跳 */
    private fun skipTo(kind: Kind?) {
        val seen = pager.layoutInfo.visiblePagesInfo.map { pages[it.index] }
        if (kind in seen) return
        val here = this.kind
        val offset = pager.currentPageOffsetFraction
        val to = KINDS.indexOf(kind)
        val right = to > KINDS.indexOf(here)
        val left = KINDS.take(if (right) seen.minOf(KINDS::indexOf) else to + 1)
        val rest = KINDS.drop(if (right) to else seen.maxOf(KINDS::indexOf) + 1)
        pages = (left - seen.toSet()) + seen + (rest - seen.toSet())
        pager.requestScrollToPage(pages.indexOf(here), offset)
    }

    /**
     * 滑到第 [to] 页。最后一小段接着走完，但不算在滚：还算在滚的时候，按下来是按住这一页，点不到行。
     */
    private suspend fun ScrollScope.glide(to: Int, speed: Float) {
        arrive()
        val width = pager.layoutInfo.pageSize
        val far = (to - pager.currentPage - pager.currentPageOffsetFraction) * width
        if (far == 0f) return
        bound = to
        reached = to - far / width
        val motion = AnimationState(0f, speed)
        var gone = 0f
        // 甩得很快时会冲过头，到了就停
        fun step(scroll: (Float) -> Float) {
            gone += scroll((if (far > 0) motion.value.coerceAtMost(far) else motion.value.coerceAtLeast(far)) - gone)
            reached = to - (far - gone) / width
        }
        motion.animateTo(far, SLIDE, sequentialAnimation = speed != 0f) {
            step(::scrollBy)
            if (abs(far - gone) < width * NEAR) cancelAnimation()
        }
        tail = scope.launch {
            motion.animateTo(far, SLIDE, sequentialAnimation = true) {
                if (pager.isScrollInProgress) cancelAnimation() else step(pager::dispatchRawDelta)
            }
            if (!pager.isScrollInProgress) bound = null
        }
    }

    companion object {
        /** 只存在哪一类 */
        fun saver(scope: CoroutineScope) = Saver<ListState, Int>({ KINDS.indexOf(it.kind) }, { ListState(scope, KINDS[it]) })
    }
}

/** 正长成对话的那一行此刻画在哪。换屏的途中列表照样能滚、行照样会挪，窗画的时候从这里读，一直跟着它 */
@Stable
class Away {
    private var id: String? = null

    /** 离列表上边多远（px），正挪着的算挪到一半的地方。滚出屏幕、没有排出来时是 NaN */
    private var y by mutableFloatStateOf(0f)

    /** 排第几。列表里没有它了就还是原来的 */
    var index by mutableIntStateOf(0)

    fun watch(id: String, index: Int, y: Float) {
        this.id = id
        this.index = index
        this.y = y
    }

    fun moved(id: String, y: Float) {
        if (id == this.id) this.y = y
    }

    fun gone(id: String) {
        if (id == this.id) y = Float.NaN
    }

    /** 滚得再远也只算到刚好看不见的地方：上边到 [above]，下边到 [below] */
    fun top(scroll: LazyListState, above: Float, below: Float) =
        if (y.isNaN()) if (index < scroll.firstVisibleItemIndex) above else below else y.coerceIn(above, below)
}
