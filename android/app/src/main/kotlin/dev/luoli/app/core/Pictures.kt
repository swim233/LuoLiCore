package dev.luoli.app.core

import android.content.Context
import android.graphics.ImageDecoder
import android.net.Uri
import android.util.Size
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import coil3.ImageLoader
import coil3.asImage
import coil3.decode.DataSource
import coil3.decode.DecodeResult
import coil3.decode.Decoder
import coil3.decode.ImageSource
import coil3.disk.DiskCache
import coil3.fetch.FetchResult
import coil3.fetch.Fetcher
import coil3.fetch.SourceFetchResult
import coil3.intercept.Interceptor
import coil3.key.Keyer
import coil3.request.Options
import coil3.size.Scale
import coil3.size.pxOrElse
import dev.luoli.data.LuoliRepository
import java.io.File
import java.io.FilterOutputStream
import java.io.IOException
import java.io.OutputStream
import java.nio.ByteBuffer
import java.util.UUID
import java.util.concurrent.atomic.AtomicInteger
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import okio.Buffer
import okio.Path.Companion.toOkioPath

/** 核心服务上的一张图、一个头像。要带着登录去取，所以不把地址直接交给 Coil */
data class CoreImage(val url: String)

/** 取图、缓存图都走它 */
val LocalImages = staticCompositionLocalOf<ImageLoader> { error("没有给取图的") }

/** 对话里一张图画多大 */
val SHOT = DpSize(232.dp, 174.dp)

/**
 * 这次登录在手机上留下的图：取来的在 [loader] 的缓存里，选来还没发成的在 [picked] 里。没有登录了就都清掉。
 *
 * 清的时候可能正有图在取、在转，清完才写下来。所以动手前记下是第几次登录，做完发现变了，就把刚写下的再清掉
 */
class Pictures(private val context: Context, repo: LuoliRepository?) {
    /** 不进备份、系统缺空间时也不会来清的地方。上次没来得及删的，打开 app 时清掉 */
    private val picked = File(context.noBackupFilesDir, "picked").apply {
        deleteRecursively()
        mkdirs()
    }

    /** 退出过几次 */
    private val outs = AtomicInteger()

    /** 取来的存在缓存目录里，系统缺空间时会清。名字对应的内容不会变，取过的不用再取 */
    val loader: ImageLoader = ImageLoader.Builder(context)
        .components {
            add(Interceptor { chain ->
                val before = outs.get()
                try {
                    chain.proceed()
                } finally {
                    if (outs.get() != before) clearLoaded()
                }
            })
            add(Keyer<CoreImage> { image, _ -> image.url })
            add(Fetcher.Factory<CoreImage> { image, options, loader -> repo?.let { CoreFetcher(image, options, loader, it) } })
            add(Decoder.Factory { fetched, options, _ -> SmoothDecoder(fetched.source, options) })
        }
        // 解大图费内存，一次最多解四张
        .decoderCoroutineContext(Dispatchers.IO.limitedParallelism(4))
        .diskCache { DiskCache.Builder().directory(context.cacheDir.resolve("images").toOkioPath()).maxSizeBytes(200L * 1024 * 1024).build() }
        .build()

    /** 没有登录了 */
    suspend fun forget() {
        outs.incrementAndGet()
        withContext(Dispatchers.IO) { picked.listFiles()?.forEach(File::delete) }
        clearLoaded()
    }

    private suspend fun clearLoaded() = withContext(NonCancellable + Dispatchers.IO) {
        loader.memoryCache?.clear()
        loader.diskCache?.clear()
    }

    private val one = Mutex()

    /** 收下选来的一张。解大图费内存，一次只做一张 */
    suspend fun pick(uri: Uri): Picked = one.withLock {
        withContext(Dispatchers.IO) {
            val before = outs.get()
            val raw = File(picked, UUID.randomUUID().toString())
            val done = File(picked, "${raw.name}-done")
            var result: Picked? = null
            try {
                result = accept(uri, raw, done)
                result
            } finally {
                raw.delete()
                if (result !is Picked.Ready || outs.get() != before) done.delete()
            }
        }
    }

    private fun accept(uri: Uri, raw: File, done: File): Picked = try {
        val from = context.contentResolver.openInputStream(uri) ?: throw IOException()
        from.use { raw.outputStream().use(it::copyTo) }
        val density = context.resources.displayMetrics.density
        pictureOf(raw, done, Size((SHOT.width.value * density).roundToInt(), (SHOT.height.value * density).roundToInt()))
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        Picked.Refused("图片无法读取")
    } catch (_: OutOfMemoryError) {
        Picked.Refused("内存不足，无法添加图片")
    }
}

private class CoreFetcher(private val image: CoreImage, private val options: Options, private val loader: ImageLoader, private val repo: LuoliRepository) : Fetcher {
    override suspend fun fetch(): FetchResult {
        kept(DataSource.DISK)?.let { return it }
        if (store()) kept(DataSource.NETWORK)?.let { return it }
        // 存不下（没有空间了、同一张别处正在存），这一次只放在内存里
        val bytes = Buffer()
        load(bytes.outputStream())
        return SourceFetchResult(ImageSource(bytes, options.fileSystem), null, DataSource.NETWORK)
    }

    private fun kept(from: DataSource): FetchResult? {
        val disk = loader.diskCache ?: return null
        val file = disk.openSnapshot(image.url) ?: return null
        return SourceFetchResult(ImageSource(file.data, disk.fileSystem, image.url, file), null, from)
    }

    /** 来一段往缓存的文件里写一段，不整张放在内存里。写不进去时返回 false */
    private suspend fun store(): Boolean {
        val edit = loader.diskCache?.openEditor(image.url) ?: return false
        var stored = false
        var stuck = false
        try {
            val file = edit.data.toFile().outputStream()
            val into = object : FilterOutputStream(file) {
                override fun write(b: ByteArray, off: Int, len: Int) = try {
                    file.write(b, off, len)
                } catch (e: IOException) {
                    stuck = true
                    throw e
                }
            }
            into.use { load(it) }
            stored = true
        } catch (e: IOException) {
            if (!stuck) throw e
        } finally {
            if (stored) edit.commit() else edit.abort()
        }
        return stored
    }

    // 原来的异常里没有地址，照样不往外带：Coil 出错时会记日志
    private suspend fun load(into: OutputStream) = repo.image(image.url, into).getOrElse { throw IOException("取不到图片") }
}

/** Coil 自己的解码器缩得粗，换成和选来的图同一种缩法，见 [decode]。会动的只画头一帧 */
private class SmoothDecoder(private val source: ImageSource, private val options: Options) : Decoder {
    override suspend fun decode(): DecodeResult {
        val from = source.fileOrNull()?.let { ImageDecoder.createSource(it.toFile()) }
            ?: ImageDecoder.createSource(ByteBuffer.wrap(source.source().readByteArray()))
        var smaller = false
        val (bitmap) = decode(from) { width, height ->
            val x = options.size.width.pxOrElse { width }.toFloat() / width
            val y = options.size.height.pxOrElse { height }.toFloat() / height
            val fit = if (options.scale == Scale.FILL) max(x, y) else min(x, y)
            // 特别长的图，画布一次画不下
            fit.coerceAtMost(LONG_SIDE.toFloat() / max(width, height)).also { smaller = it < 1f }
        }
        return DecodeResult(bitmap.asImage(), isSampled = smaller)
    }
}
