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
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Outline
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import coil3.asImage
import coil3.compose.AsyncImage
import coil3.request.ImageRequest
import coil3.request.error
import coil3.request.placeholder
import dev.luoli.app.core.CoreImage
import dev.luoli.app.core.LocalImages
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
    // 小图在哪：点开时量一次，关掉时再量一次，途中可能转过屏。那时它不在屏幕上了，就在原地淡掉。
    var from by remember { mutableStateOf(opened.from() ?: Rect.Zero) }
    var fading by remember { mutableStateOf(false) }
    LaunchedEffect(leaving) {
        opened.hide(true)
        if (leaving) opened.from().let { if (it == null) fading = true else from = it }
        grown.animateTo(if (leaving) 0f else 1f, Springs.soft(.001f))
        if (leaving) {
            opened.hide(false)
            onClosed()
        }
    }
    BackHandler { leaving = true }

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
        AsyncImage(
            model(opened.picture), contentDescription = null, LocalImages.current,
            Modifier.offset { IntOffset(left.roundToInt(), top.roundToInt()) }.size(size).graphicsLayer {
                if (fading) alpha = grown.value.coerceIn(0f, 1f)
                val k = if (fading) 1f else grown.value
                scaleX = mix(small, 1f, k)
                scaleY = scaleX
                translationX = (from.center.x - (left + whole.width / 2)) * (1f - k)
                translationY = (from.center.y - (top + whole.height / 2)) * (1f - k)
                clip = true
                shape = Crop(mix(from.width / small, whole.width, k), mix(from.height / small, whole.height, k), radius * (1f - k).coerceIn(0f, 1f) / scaleX)
            }.testTag("whole").semantics { contentDescription = "图片" },
            contentScale = ContentScale.Crop,
            onSuccess = { it.result.image.let { image -> if (image.height > 0) ratio = image.width.toFloat() / image.height } },
        )
    }
}

/** 自己刚发的：还没发成时在手上，发成了去核心服务取，取到以前、取不到时放着小图 */
@Composable
private fun model(picture: Picture): Any = when (picture) {
    is Picture.Remote -> CoreImage(picture.image.url)
    is Picture.Local -> {
        val context = LocalContext.current
        remember(picture) {
            val small = picture.image.small.asImage()
            ImageRequest.Builder(context).data(picture.remote?.let { CoreImage(it.url) } ?: picture.image.image.file).placeholder(small).error(small).build()
        }
    }
}

private fun known(picture: Picture): Float? = when (picture) {
    is Picture.Remote -> picture.image.ratio
    is Picture.Local -> picture.image.small.let { it.width.toFloat() / it.height }
}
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
