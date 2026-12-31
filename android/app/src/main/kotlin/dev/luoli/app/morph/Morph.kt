package dev.luoli.app.morph

import androidx.activity.compose.PredictiveBackHandler
import androidx.compose.animation.core.Animatable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Outline
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.changedToDownIgnoreConsumed
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.input.pointer.util.addPointerInputChange
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import dev.luoli.app.ui.Springs
import kotlin.coroutines.cancellation.CancellationException
import kotlin.math.abs
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

/**
 * 换屏：一个进度管全部，弹簧、手指、系统的返回手势动的都是它。中途反向时从当时的位置、带着当时的速度往回走。
 * [anchor] 算出现在该长出来（或收回去）的那一行在哪；[start] 是还没开过时的，[opened] 是一出来就已经开着；[onLeave] 是刚要离开整屏时，[onClosed] 是收完了。
 * 手机关掉动画时，弹簧由 Compose 直接跳到终点。
 */
@Stable
class Morph(
    private val scope: CoroutineScope,
    start: RowBox,
    opened: Boolean,
    private val anchor: () -> RowBox,
    private val onLeave: () -> Unit,
    private val onClosed: () -> Unit,
) {
    private val progress = Animatable(if (opened) 1f else 0f, .0006f)
    val p: Float get() = progress.value

    /** 要去的那头：真是整屏，假是那一行 */
    var opening by mutableStateOf(opened)
        private set

    /** 停在一头，没有在动 */
    var resting by mutableStateOf(true)
        private set

    /** 从哪长出来、收回哪去 */
    var row by mutableStateOf(start)
        private set

    /** 还在半路上：这时候点一下是反向，不是点里面的东西 */
    val midway get() = !resting && p < .93f

    /** 收到和那一行差不多大了，剩下的一点尾巴看不出来：这时候碰列表，当它已经收完 */
    val landed get() = !opening && p < .08f

    /** 摆好起点。真正开始走是在窗里的内容第一次排好以后（[start]），排它花的时间不吃掉动画的开头 */
    fun prepare() {
        row = anchor()
        opening = true
        resting = false
        scope.launch { progress.snapTo(0f) }
    }

    /** 屏幕转了方向，那一行挪了地方 */
    fun place() {
        row = anchor()
    }

    fun start() = go()

    fun reverse() {
        opening = !opening
        go()
    }

    fun close() {
        if (!opening) return
        leave()
        opening = false
        go()
    }

    private fun leave() {
        if (!resting) return
        onLeave()
        row = anchor() // 对话开着的时候列表可能变了，收回去的地方重新算。
        resting = false
    }

    private fun go(velocity: Float = progress.velocity) {
        val goal = if (opening) 1f else 0f
        scope.launch {
            progress.animateTo(goal, Springs.screen, velocity)
            resting = true
            if (goal == 0f) onClosed()
        }
    }

    // ---- 手指 ----

    fun grab() = leave()

    fun follow(to: Float) {
        scope.launch { progress.snapTo(to) }
    }

    fun release(open: Boolean, velocity: Float) {
        opening = open
        go(velocity.coerceIn(-9f, 9f))
    }

    /** 开发版截图用：停在指定的进度 */
    fun hold(at: Float) {
        resting = false
        opening = true
        scope.launch { progress.snapTo(at) }
    }
}

/** 往右拖由手指管着进度；半路上点一下是反向。[free] 是不归这里管的地方（输入框） */
fun Modifier.morphGestures(morph: Morph, free: (y: Float) -> Boolean) = pointerInput(morph) {
    awaitEachGesture {
        val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
        if (morph.midway) {
            down.consume()
            var moved = false
            while (true) {
                val event = awaitPointerEvent(PointerEventPass.Initial)
                event.changes.forEach { it.consume() }
                val change = event.changes.first()
                if ((change.position - down.position).getDistance() > 12.dp.toPx()) moved = true
                if (event.changes.none { it.pressed }) break
            }
            if (!moved) morph.reverse()
            return@awaitEachGesture
        }
        if (free(down.position.y)) return@awaitEachGesture
        // 从按下就开始记：甩得快时一共没几个点，等走过起步那一段再记就算不出速度了。
        val tracker = VelocityTracker()
        tracker.addPointerInputChange(down)
        while (true) {
            // 里面的先挑：代码块横着滚、列表竖着滚，它们接走了就不归这里。
            val change = awaitPointerEvent(PointerEventPass.Main).changes.firstOrNull { it.id == down.id }
            // 按下的那一次能点的东西会接走，不算：从它们上面也能往右拖。
            if (change?.changedToDownIgnoreConsumed() == true) continue
            if (change == null || !change.pressed || change.isConsumed) return@awaitEachGesture
            val (dx, dy) = change.position - down.position
            if (abs(dy) > 10.dp.toPx() && abs(dy) > dx) return@awaitEachGesture
            tracker.addPointerInputChange(change)
            if (dx >= 12.dp.toPx() && dx >= abs(dy) * 1.4f) {
                change.consume()
                break
            }
        }
        morph.grab()
        var origin = Float.NaN
        var at = 1f
        while (true) {
            val event = awaitPointerEvent(PointerEventPass.Initial)
            event.changes.forEach { it.consume() }
            val change = event.changes.firstOrNull { it.id == down.id } ?: break
            if (origin.isNaN()) origin = change.previousPosition.x
            tracker.addPointerInputChange(change)
            at = dragged(1f, (change.position.x - origin) / size.width)
            morph.follow(at)
            if (!change.pressed) break
        }
        val velocity = -tracker.calculateVelocity().x / (size.width * DRAG_SPAN)
        morph.release(open = !settlesClosed(at, velocity), velocity = velocity)
    }
}

/** 系统的返回手势：和手指拖走同一个进度。去不去由系统定；只按了返回键的没有中间的进度，直接收回去 */
@Composable
fun MorphBack(morph: Morph, enabled: Boolean) {
    PredictiveBackHandler(enabled) { events ->
        var from = Float.NaN
        var velocity = 0f
        var last = 0f
        var lastAt = 0L
        try {
            events.collect { event ->
                if (event.progress <= 0f && from.isNaN()) return@collect
                if (from.isNaN()) {
                    from = morph.p
                    morph.grab()
                    lastAt = event.frameTimeMillis
                }
                val dt = (event.frameTimeMillis - lastAt) / 1000f
                if (dt > 0f) velocity = -(event.progress - last) / DRAG_SPAN / dt
                last = event.progress
                lastAt = event.frameTimeMillis
                morph.follow(dragged(from, event.progress))
            }
            if (from.isNaN()) morph.close() else morph.release(open = false, velocity = velocity)
        } catch (e: CancellationException) {
            if (!from.isNaN()) morph.release(open = true, velocity = 0f)
            throw e
        }
    }
}

/** 那扇窗：只裁，不动里面的东西 */
data class Window(val left: Float, val top: Float, val right: Float, val bottom: Float, val radius: Float) : Shape {
    override fun createOutline(size: Size, layoutDirection: LayoutDirection, density: Density) =
        Outline.Rounded(RoundRect(left, top, right, bottom, CornerRadius(radius)))
}
