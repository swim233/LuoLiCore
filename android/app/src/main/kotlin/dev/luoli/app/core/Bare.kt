package dev.luoli.app.core

import java.nio.ByteBuffer

/*
 * 图片里除了画面以外的东西都去掉：拍摄的位置、时间、机型，编辑软件写的说明，动态照片附在后面的录像。
 * 只挑出要留的几段，不重新压缩，画面一点不变。朝向是显示时要用的，单独留下。纯函数。
 * 内容是映射进来的文件，留下的几段也只是指着它，不抄进内存。
 */

enum class Format(val mediaType: String) { JPEG("image/jpeg"), PNG("image/png"), WEBP("image/webp"), GIF("image/gif") }

/** 照开头的几个字节认；核心服务收的只有这四种，别的为空 */
fun formatOf(bytes: ByteBuffer): Format? = when {
    bytes.startsWith(0xFF, 0xD8, 0xFF) -> Format.JPEG
    bytes.startsWith(0x89, 'P'.code, 'N'.code, 'G'.code) -> Format.PNG
    bytes.word(0) == "RIFF" && bytes.word(8) == "WEBP" -> Format.WEBP
    bytes.word(0) == "GIF8" -> Format.GIF
    else -> null
}

/** 去掉以后的，依次接起来就是；结构看不懂时为空，这时要重新压一遍 */
fun bare(bytes: ByteBuffer, format: Format): List<ByteBuffer>? = try {
    when (format) {
        Format.JPEG -> bareJpeg(bytes)
        Format.PNG -> barePng(bytes)
        Format.WEBP -> bareWebp(bytes)
        Format.GIF -> listOf(bytes.slice()) // 存不了位置
    }
} catch (_: IndexOutOfBoundsException) {
    null
}

private fun ByteBuffer.at(i: Int) = get(i).toInt() and 0xFF
private fun ByteBuffer.startsWith(vararg head: Int) = limit() >= head.size && head.indices.all { at(it) == head[it] }
private fun ByteBuffer.word(from: Int) = if (limit() < from + 4) "" else String(CharArray(4) { at(from + it).toChar() })
private fun ByteBuffer.big(i: Int, bytes: Int) = (0 until bytes).fold(0) { n, k -> n shl 8 or at(i + k) }
private fun ByteBuffer.little(i: Int, bytes: Int) = (bytes - 1 downTo 0).fold(0) { n, k -> n shl 8 or at(i + k) }

private fun bareJpeg(bytes: ByteBuffer): List<ByteBuffer>? {
    var turned = 1
    val kept = ArrayList<ByteBuffer>()
    var i = 2
    while (true) {
        if (bytes.at(i) != 0xFF) return null
        val marker = bytes.at(i + 1)
        if (marker == 0xFF) { // 段与段之间可以垫任意个 FF
            i++
            continue
        }
        val size = 2 + bytes.big(i + 2, 2)
        when (marker) {
            0xDA -> break // 画面从这里开始
            0xE1 -> if (bytes.word(i + 4) == "Exif") turned = orientation(bytes, i + 10, i + size)
            // APP0 是 JFIF，APP14 说颜色怎么存的；APP2 里只留色彩描述，另一种指的是附在后面的别的图
            0xE0, 0xEE -> kept += bytes.slice(i, size)
            0xE2 -> if (bytes.word(i + 4) == "ICC_") kept += bytes.slice(i, size)
            in 0xE3..0xED, 0xEF, 0xFE -> {}
            else -> kept += bytes.slice(i, size)
        }
        i += size
    }
    // 画面一直到结尾的标记，它后面的（动态照片的录像、另一张图）不要。画面里的 FF 后面跟的是 00 或 D0–D7；
    // 分几遍存的，两遍之间还有段。
    val from = i
    while (true) {
        i += 2 + bytes.big(i + 2, 2)
        while (bytes.at(i) != 0xFF || bytes.at(i + 1).let { it == 0 || it == 0xFF || it in 0xD0..0xD7 }) i++
        while (bytes.at(i + 1) != 0xDA && bytes.at(i + 1) != 0xD9) i += 2 + bytes.big(i + 2, 2)
        if (bytes.at(i + 1) == 0xD9) break
    }
    return listOf(bytes.slice(0, 2)) + listOfNotNull(exif(turned).takeIf { turned != 1 }) + kept + bytes.slice(from, i + 2 - from)
}

/** Exif 里的朝向，1 到 8；1 是正的，没写也是 1 */
private fun orientation(bytes: ByteBuffer, tiff: Int, end: Int): Int {
    if (tiff + 8 > end) return 1
    val little = bytes.at(tiff) == 'I'.code
    fun read(i: Int, n: Int) = if (little) bytes.little(i, n) else bytes.big(i, n)
    val table = tiff + read(tiff + 4, 4)
    if (table < tiff || table + 2 > end) return 1
    repeat(read(table, 2)) { k ->
        val entry = table + 2 + 12 * k
        if (entry + 12 > end) return 1
        if (read(entry, 2) == 0x112) return read(entry + 8, 2).takeIf { it in 1..8 } ?: 1
    }
    return 1
}

/** 只写着朝向的一段 Exif */
private fun exif(turned: Int): ByteBuffer {
    val body = "Exif\u0000\u0000MM\u0000*".toByteArray(Charsets.ISO_8859_1) +
        byteArrayOf(0, 0, 0, 8, 0, 1, 1, 0x12, 0, 3, 0, 0, 0, 1, 0, turned.toByte(), 0, 0, 0, 0, 0, 0)
    val size = body.size + 2
    return ByteBuffer.wrap(byteArrayOf(0xFF.toByte(), 0xE1.toByte(), (size shr 8).toByte(), size.toByte()) + body)
}

/** 从 [i] 起的一块。长度是文件里写的，坏的可能是负数，照着走会一直转下去 */
private fun ByteBuffer.chunk(i: Int, size: Int) = if (size <= 0) throw IndexOutOfBoundsException() else slice(i, size)

private fun barePng(bytes: ByteBuffer): List<ByteBuffer> {
    val kept = arrayListOf(bytes.slice(0, 8))
    var i = 8
    while (true) {
        val chunk = bytes.chunk(i, 12 + bytes.big(i, 4))
        val name = bytes.word(i + 4)
        if (name !in setOf("eXIf", "tEXt", "zTXt", "iTXt", "tIME")) kept += chunk
        if (name == "IEND") return kept
        i += chunk.limit()
    }
}

private fun bareWebp(bytes: ByteBuffer): List<ByteBuffer> {
    val kept = ArrayList<ByteBuffer>()
    val end = minOf(bytes.limit(), 8 + bytes.little(4, 4))
    var i = 12
    while (i + 8 <= end) {
        val size = 8 + bytes.little(i + 4, 4).let { it + it % 2 }
        val chunk = bytes.chunk(i, minOf(size, end - i))
        when (bytes.word(i)) {
            "EXIF", "XMP " -> {}
            // 总的说明里记着有没有这两块，跟着改
            "VP8X" -> kept += ByteBuffer.wrap(ByteArray(chunk.limit()).also { chunk.get(it) }.also { it[8] = (it[8].toInt() and 0x0C.inv()).toByte() })
            else -> kept += chunk
        }
        i += size
    }
    val head = ByteArray(12) { bytes.get(it) }
    val rest = 4 + kept.sumOf { it.limit() }
    repeat(4) { head[4 + it] = (rest shr 8 * it).toByte() }
    return listOf(ByteBuffer.wrap(head)) + kept
}
