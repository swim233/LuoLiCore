package dev.luoli.app.core

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.media.ExifInterface
import android.os.Debug
import android.util.Size
import androidx.test.platform.app.InstrumentationRegistry
import coil3.request.ImageRequest
import coil3.request.SuccessResult
import coil3.request.allowHardware
import coil3.size.Scale
import coil3.toBitmap
import dev.luoli.app.fake.FakeRepository
import dev.luoli.data.LocalImage
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.nio.ByteBuffer
import kotlin.time.Clock
import kotlinx.coroutines.cancelChildren
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** 选来的图怎么变成能发的：用真的图，不用拼出来的字节 */
class PicturesTest {
    private val assets = InstrumentationRegistry.getInstrumentation().context.assets
    private val target = InstrumentationRegistry.getInstrumentation().targetContext
    private val cache = target.cacheDir

    /** 左上角是红的，别处是蓝的 */
    private fun draw(format: Bitmap.CompressFormat, width: Int = 60, height: Int = 40): ByteArray {
        val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        for (x in 0 until width) for (y in 0 until height) bitmap.setPixel(x, y, if (x < width / 2 && y < height / 2) Color.RED else Color.BLUE)
        return ByteArrayOutputStream().also { bitmap.compress(format, 95, it) }.toByteArray()
    }

    /** 写上拍摄位置、机型，转过 90 度 */
    private fun tagged(format: Bitmap.CompressFormat): ByteArray {
        val file = File(cache, "tagged").apply { writeBytes(draw(format)) }
        ExifInterface(file.path).apply {
            setAttribute(ExifInterface.TAG_GPS_LATITUDE, "10/1,20/1,30/1")
            setAttribute(ExifInterface.TAG_GPS_LATITUDE_REF, "N")
            setAttribute(ExifInterface.TAG_GPS_LONGITUDE, "40/1,50/1,0/1")
            setAttribute(ExifInterface.TAG_GPS_LONGITUDE_REF, "E")
            setAttribute(ExifInterface.TAG_MODEL, "SECRET-MODEL")
            setAttribute(ExifInterface.TAG_ORIENTATION, "6")
            saveAttributes()
        }
        return file.readBytes().also { file.delete() }
    }

    private fun exif(bytes: ByteArray) = ExifInterface(ByteArrayInputStream(bytes))
    private fun pixels(bytes: ByteArray) = BitmapFactory.decodeByteArray(bytes, 0, bytes.size).let { b -> IntArray(b.width * b.height).also { b.getPixels(it, 0, b.width, 0, 0, b.width, b.height) } }
    private fun convert(bytes: ByteArray): Picked {
        val from = File(cache, "from").apply { writeBytes(bytes) }
        return pictureOf(from, File(cache, "to"), Size(300, 200)).also { from.delete() }
    }
    private fun ready(bytes: ByteArray) = (convert(bytes) as Picked.Ready).image
    private val LocalImage.bytes get() = file.readBytes()
    private fun ByteArray.contains(text: String) = String(this, Charsets.ISO_8859_1).contains(text)

    @Test fun 照片去掉拍摄位置和机型_画面一点不变_朝向留着() {
        val before = tagged(Bitmap.CompressFormat.JPEG)
        assertNotNull("原来是有位置的，否则试不出东西", exif(before).getAttribute(ExifInterface.TAG_GPS_LATITUDE))
        val after = ready(before)
        assertEquals("image/jpeg", after.mediaType)
        assertNull(exif(after.bytes).getAttribute(ExifInterface.TAG_GPS_LATITUDE))
        assertNull(exif(after.bytes).getAttribute(ExifInterface.TAG_MODEL))
        assertEquals("6", exif(after.bytes).getAttribute(ExifInterface.TAG_ORIENTATION))
        assertArrayEquals(pixels(before), pixels(after.bytes))
    }

    @Test fun PNG和WebP里的也去掉() {
        for ((format, type) in listOf(Bitmap.CompressFormat.PNG to "image/png", Bitmap.CompressFormat.WEBP_LOSSLESS to "image/webp")) {
            val before = tagged(format)
            assertTrue(type, before.contains("SECRET-MODEL"))
            val after = ready(before)
            assertEquals(type, after.mediaType)
            assertTrue(type, !after.bytes.contains("SECRET-MODEL"))
            assertArrayEquals(type, pixels(before), pixels(after.bytes))
        }
    }

    @Test fun 动态照片附在后面的录像不带出去() {
        val photo = draw(Bitmap.CompressFormat.JPEG)
        assertArrayEquals(ready(photo).bytes, ready(photo + "ftypmp42 SECRET VIDEO".toByteArray()).bytes)
    }

    @Test fun HEIC转成JPEG() {
        val image = ready(assets.open("fake/photo.heic").use { it.readBytes() })
        assertEquals("image/jpeg", image.mediaType)
        assertEquals(Format.JPEG, formatOf(ByteBuffer.wrap(image.bytes)))
        val size = BitmapFactory.decodeByteArray(image.bytes, 0, image.bytes.size)
        assertEquals(640 to 480, size.width to size.height)
    }

    @Test fun 太大的缩小了再发() {
        // 每个点都不一样，压不小
        val random = java.util.Random(1)
        val bitmap = Bitmap.createBitmap(IntArray(5000 * 1600) { random.nextInt() or (0xFF shl 24) }, 5000, 1600, Bitmap.Config.ARGB_8888)
        val huge = ByteArrayOutputStream().also { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }.toByteArray()
        assertTrue("${huge.size}", huge.size > 20 * 1024 * 1024)
        val image = ready(huge)
        assertTrue("${image.bytes.size}", image.bytes.size <= 20 * 1024 * 1024)
        assertEquals(4096, BitmapFactory.decodeByteArray(image.bytes, 0, image.bytes.size).width)
    }

    private fun gif(frames: Int): ByteArray {
        val frame = byteArrayOf(0x21, 0xF9.toByte(), 4, 0, 10, 0, 0, 0, 0x2C, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x44, 1, 0)
        val head = "GIF89a".toByteArray() + byteArrayOf(1, 0, 1, 0, 0x80.toByte(), 0, 0, 0, 0, 0, -1, -1, -1)
        return head + (1..frames).fold(ByteArray(0)) { all, _ -> all + frame } + 0x3B
    }

    /** 取来的图，画在 300×200 的一块里 */
    private fun fetched(bytes: ByteArray): Bitmap = runBlocking {
        val file = File(cache, "served").apply { writeBytes(bytes) }
        val pictures = Pictures(target, FakeRepository(this, Clock.System))
        val request = ImageRequest.Builder(target).data(CoreImage("file://${file.path}")).size(300, 200).scale(Scale.FILL).allowHardware(false).build()
        val result = pictures.loader.execute(request)
        pictures.forget()
        pictures.loader.shutdown()
        coroutineContext.cancelChildren()
        file.delete()
        (result as SuccessResult).image.toBitmap()
    }

    @Test fun 细线缩小以后不断也不变粗() {
        // 白底，每隔 40 个点一条一个点宽的黑线
        val lined = Bitmap.createBitmap(IntArray(1000 * 670) { if (it % 1000 % 40 == 20) Color.BLACK else Color.WHITE }, 1000, 670, Bitmap.Config.ARGB_8888)
        for (format in listOf(Bitmap.CompressFormat.PNG, Bitmap.CompressFormat.JPEG)) {
            val bytes = ByteArrayOutputStream().also { lined.compress(format, 95, it) }.toByteArray()
            for ((name, small) in listOf("选来的" to (convert(bytes) as Picked.Ready).small, "取来的" to fetched(bytes))) {
                assertEquals("$format $name", 300, small.width)
                for (line in 0 until 25) {
                    val at = ((line * 40 + 20.5f) * 0.3f).toInt()
                    val dark = (at - 2..at + 2).sumOf { 255 - Color.red(small.getPixel(it, 100)) } / 255f
                    assertTrue("$format $name：第 $line 条，$dark", dark in 0.1f..0.6f)
                }
            }
        }
    }

    @Test fun 取来的图照朝向转正_会动的画头一帧() {
        val turned = fetched(tagged(Bitmap.CompressFormat.JPEG))
        assertEquals(40 to 60, turned.width to turned.height)
        assertTrue("红的转到右上角", Color.red(turned.getPixel(35, 5)) > 200 && Color.red(turned.getPixel(5, 5)) < 50)
        assertEquals(1, fetched(gif(3)).width)
    }

    @Test fun 会动的不收_不动的GIF照收_坏的读不了() {
        assertEquals("image/gif", ready(gif(1)).mediaType)
        assertEquals(Picked.Refused("不支持动图"), convert(gif(3)))
        assertTrue("坏的", runCatching { convert("不是图片".toByteArray()) }.isFailure)
        assertTrue("只有开头的", runCatching { convert(draw(Bitmap.CompressFormat.JPEG).copyOf(20)) }.isFailure)
    }

    @Test fun 大图不整张放在内存里_小图只有要画的那么大() {
        val photo = File(cache, "large").apply { writeBytes(draw(Bitmap.CompressFormat.JPEG, 1200, 900)) }
        // 画面后面垫到 18 MB：照样是一张能读的 JPEG，结尾的标记以后才是垫的
        val padded = photo.readBytes().let { it.copyOf(it.size - 2) } + ByteArray(18 * 1024 * 1024) + byteArrayOf(-1, 0xD9.toByte())
        photo.writeBytes(padded)
        // 只量得到整个进程的，而且以前分配的（上面那几个大数组）要到回收内存时才一起记上，正好碰上就多出几十 MB。做三遍，看最少的那次
        fun allocated() = Debug.getRuntimeStat("art.gc.bytes-allocated").toLong()
        val (made, used) = List(3) {
            val before = allocated()
            pictureOf(photo, File(cache, "to"), Size(300, 200)) as Picked.Ready to allocated() - before
        }.minBy { it.second }
        assertEquals(padded.size.toLong(), made.image.file.length())
        assertTrue("用了 $used", used < 4 * 1024 * 1024)
        assertEquals("盖得住 300×200", 300 to 225, made.small.width to made.small.height)
        photo.delete()
    }
}
