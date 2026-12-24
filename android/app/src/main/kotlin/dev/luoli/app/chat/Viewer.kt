package dev.luoli.app.chat

import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.Animatable
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Outline
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import dev.luoli.app.morph.mix
import dev.luoli.app.ui.Springs
import dev.luoli.app.ui.tap
import dev.luoli.data.RemoteImage
import kotlin.math.roundToInt

/** 看大图：同一张图从对话里的位置长大，点一下、按返回原样缩回去 */
@Composable
fun Viewer(opened: Opened, width: Float, height: Float, onClosed: () -> Unit) {
    var leaving by remember { mutableStateOf(false) }
    val grown = remember { Animatable(0f) }
    LaunchedEffect(leaving) {
        opened.hide(true)
        grown.animateTo(if (leaving) 0f else 1f, Springs.soft(.001f))
        if (leaving) {
            opened.hide(false)
            onClosed()
        }
    }
    BackHandler { leaving = true }

    val from = opened.from
    // 图有多宽多高：历史里的地址带着，没有时等取到了才知道，先当成和小图一样。
    var ratio by remember { mutableFloatStateOf(known(opened.picture) ?: (from.width / from.height)) }
    val whole = if (width / height > ratio) Size(height * ratio, height) else Size(width, width / ratio)
    val left = (width - whole.width) / 2
    val top = (height - whole.height) / 2
    // 小图是裁过的：放大的图缩到刚好盖住小图的框，再裁成一样大。
    val small = maxOf(from.width / whole.width, from.height / whole.height)
    val radius = with(LocalDensity.current) { 16.dp.toPx() }
    Box(Modifier.fillMaxSize().testTag("viewer").tap("关闭大图", pressed = Color.Transparent) { leaving = true }) {
        Box(Modifier.fillMaxSize().graphicsLayer { alpha = grown.value.coerceIn(0f, 1f) }.background(Color(0xFF050609)))
        val size = with(LocalDensity.current) { DpSize(whole.width.toDp(), whole.height.toDp()) }
        PictureView(
            opened.picture,
            Modifier.offset { IntOffset(left.roundToInt(), top.roundToInt()) }.size(size).graphicsLayer {
                val k = grown.value
                scaleX = mix(small, 1f, k)
                scaleY = scaleX
                translationX = (from.center.x - (left + whole.width / 2)) * (1f - k)
                translationY = (from.center.y - (top + whole.height / 2)) * (1f - k)
                clip = true
                shape = Crop(mix(from.width / small, whole.width, k), mix(from.height / small, whole.height, k), radius * (1f - k).coerceIn(0f, 1f) / scaleX)
            }.semantics { contentDescription = "图片" },
        ) { ratio = it }
    }
}

private fun known(picture: Picture): Float? = (picture as? Picture.Remote)?.image?.ratio
private val RemoteImage.ratio: Float?
    get() {
        val w = width ?: return null
        val h = height?.takeIf { it > 0 } ?: return null
        return w.toFloat() / h
    }

/** 居中的一块圆角框 */
private data class Crop(val width: Float, val height: Float, val radius: Float) : Shape {
    override fun createOutline(size: Size, layoutDirection: LayoutDirection, density: Density): Outline {
        val x = (size.width - width) / 2
        val y = (size.height - height) / 2
        return Outline.Rounded(RoundRect(x, y, size.width - x, size.height - y, CornerRadius(radius)))
    }
}
