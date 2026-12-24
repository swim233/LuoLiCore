package dev.luoli.app.core

import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.util.Size
import androidx.core.graphics.scale
import dev.luoli.data.LocalImage
import java.io.File
import java.io.RandomAccessFile
import java.nio.channels.FileChannel
import kotlin.math.max

/** 一条消息最多几张、一张最多多大，和核心服务一致（src/server/upload.ts） */
const val MAX_PICTURES = 10
private const val MAX_BYTES = 20 * 1024 * 1024

/** 要重新压的（格式不收、太大）缩到长边不超过这么多 */
internal const val LONG_SIDE = 4096

/** 解图时先解到不超过这么多像素，再往下缩。4K 的截图整张放得下 */
private const val ROOM = 3840 * 2160

/** 选来的一张图：能发的，或者不能发的原因 */
sealed interface Picked {
    /** 要发的在临时文件里，发成了、不要了就删掉；内存里只有画着用的 [small] */
    class Ready(val image: LocalImage, val small: Bitmap) : Picked
    data class Refused(val why: String) : Picked
}

/**
 * 能原样发的只去掉拍摄位置这类说明；格式不收、太大的转成 JPEG。写到 [to] 里，读不了就抛出来。
 * 原图可能很大，几张加起来内存放不下：文件都是映射进来的，只有解出来的画面在内存里。小图盖得住 [shown] 那么大的一块
 */
internal fun pictureOf(from: File, to: File, shown: Size): Picked {
    val bytes = RandomAccessFile(from, "r").use { it.channel.map(FileChannel.MapMode.READ_ONLY, 0, it.length()) }
    val format = formatOf(bytes)
    // 坏的、会动的，解小图的时候就看得出来
    val (small, animated) = decode(ImageDecoder.createSource(from)) { width, height -> max(shown.width.toFloat() / width, shown.height.toFloat() / height).coerceAtMost(2048f / max(width, height)) }
    if (format != null) {
        if (animated) return Picked.Refused("不支持动图")
        bare(bytes, format)?.takeIf { parts -> parts.sumOf { it.remaining() } <= MAX_BYTES }?.let { parts ->
            to.outputStream().channel.use { out -> parts.forEach { while (it.hasRemaining()) out.write(it) } }
            return Picked.Ready(LocalImage(to, format.mediaType), small)
        }
    }
    val (whole, _) = decode(ImageDecoder.createSource(from)) { width, height -> LONG_SIDE.toFloat() / max(width, height) }
    try {
        // 透明的地方 JPEG 存不了，会变成黑的；走到这里的多半是照片，不为它另挑格式
        to.outputStream().use { check(whole.compress(Bitmap.CompressFormat.JPEG, 90, it)) }
        return Picked.Ready(LocalImage(to, Format.JPEG.mediaType), small)
    } finally {
        whole.recycle()
    }
}

/**
 * 照朝向转正。[scale] 由原来的宽高算出缩到几倍，只缩不放。
 *
 * 系统解 PNG 时缩小是隔几个点取一个，细线、小字会断。所以太大才让它缩，每次一半，剩下的解出来以后自己平均着缩。
 * 别的格式系统缩得平滑，差一点到一半也取一半（长边 8160 的照片要缩到 4096），结果最多小一成，不用整张解进内存
 */
internal fun decode(from: ImageDecoder.Source, scale: (Int, Int) -> Float): Pair<Bitmap, Boolean> {
    var animated = false
    var width = 0
    var height = 0
    var bitmap = ImageDecoder.decodeBitmap(from) { decoder, info, _ ->
        animated = info.isAnimated
        decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
        val shrink = scale(info.size.width, info.size.height).coerceAtMost(1f)
        width = (info.size.width * shrink).toInt().coerceAtLeast(1)
        height = (info.size.height * shrink).toInt().coerceAtLeast(1)
        val near = if (info.mimeType == Format.PNG.mediaType) 1f else 1.1f
        var sample = 1
        while ((info.size.width / sample) * (info.size.height / sample) > ROOM && sample * 2 * shrink <= near) sample *= 2
        decoder.setTargetSampleSize(sample)
    }
    // 一次最多缩一半：再多就又是隔着取了
    while (bitmap.width > width || bitmap.height > height) {
        val half = bitmap.scale(max(width, bitmap.width / 2), max(height, bitmap.height / 2))
        bitmap.recycle()
        bitmap = half
    }
    return bitmap to animated
}
