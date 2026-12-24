package dev.luoli.app.login

import androidx.compose.animation.core.TargetBasedAnimation
import androidx.compose.animation.core.VectorConverter
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Modifier
import androidx.compose.ui.MotionDurationScale
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInRoot
import dev.luoli.app.morph.mix
import dev.luoli.app.ui.Springs
import kotlin.coroutines.coroutineContext

/**
 * 登录成功：月牙和名字从登录页飞到列表的标题栏，登录页的别的淡掉，露出后面的列表。
 * 飞着的是登录页的那一份，标题栏里的先藏着，到了再换。
 */
@Stable
class Flight {
    /** 从哪到哪。位置画的时候才量：键盘正在收，登录页还在往下挪 */
    class Leg {
        var from: LayoutCoordinates? = null
        var to: LayoutCoordinates? = null
    }

    val mark = Leg()
    val name = Leg()
    var p by mutableFloatStateOf(0f)
        private set

    /** 登录页开着，或者还在飞 */
    var on by mutableStateOf(false)
        private set

    fun ready() {
        p = 0f
        on = true
    }

    /**
     * 列表这时第一次排，有几帧会很久：每帧最多往前走 [STEP]，不然中间一段就跳过去了。
     * 走完以后 [p] 停在 1，下次进登录页才归零：早一步归零，登录页会原样闪一帧
     */
    suspend fun go() {
        val way = TargetBasedAnimation(Springs.soft(.0006f), Float.VectorConverter, 0f, 1f)
        if (coroutineContext[MotionDurationScale]?.scaleFactor != 0f) {
            var passed = 0L
            var last = withFrameNanos { it }
            while (!way.isFinishedFromNanos(passed)) withFrameNanos { now ->
                passed += (now - last).coerceAtMost(STEP)
                last = now
                p = way.getValueFromNanos(passed)
            }
        }
        p = 1f
        on = false
    }

    private companion object {
        const val STEP = 24_000_000L
    }
}

/** 登录页里的那一份 */
internal fun Modifier.leaving(flight: Flight, leg: Flight.Leg) = onGloballyPositioned { leg.from = it }.graphicsLayer {
    val k = flight.p
    val from = leg.from?.takeIf { it.isAttached } ?: return@graphicsLayer
    val to = leg.to?.takeIf { it.isAttached } ?: return@graphicsLayer
    if (k == 0f) return@graphicsLayer
    transformOrigin = TransformOrigin(0f, 0f)
    scaleX = mix(1f, to.size.width.toFloat() / from.size.width, k)
    scaleY = scaleX
    val way = to.positionInRoot() - from.positionInRoot()
    translationX = way.x * k
    translationY = way.y * k
}

/** 标题栏里的那一份 */
fun Modifier.landing(flight: Flight, leg: Flight.Leg) = onGloballyPositioned { leg.to = it }.graphicsLayer { alpha = if (flight.on) 0f else 1f }
