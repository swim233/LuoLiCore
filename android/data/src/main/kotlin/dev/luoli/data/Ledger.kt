package dev.luoli.data

import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.nio.file.Files
import java.nio.file.StandardCopyOption.ATOMIC_MOVE
import java.nio.file.StandardCopyOption.REPLACE_EXISTING
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject

/** 要上报的一个点，写法就是接口要的。不是 data class：坐标不能经 toString 跑进日志 */
@Serializable
internal class Point(
    val id: String, val at: String, val latitude: Double, val longitude: Double, val accuracy: Double, val reason: String,
)

/**
 * 手机上留着的：上报到哪一步，和还没被核心服务收下的点。一个文件，头一行是前者，后面一行一个点。
 * 每次都整个写到旁边、落了盘再换上去，写到一半被关掉时旧的还在；哪一行读不懂就跳过，不连累别的。
 * 自己不管并发
 */
internal class Ledger(folder: File) {
    private val file = File(folder, "reports")
    private val fresh = File(folder, "reports.new")

    var plan = Plan()
        private set
    var points: List<Point> = emptyList()
        private set

    init {
        val lines = try {
            file.readLines()
        } catch (_: IOException) {
            emptyList()
        }.mapNotNull { parse(it) as? JsonObject }
        lines.firstOrNull { "id" !in it }?.read<Plan>()?.let { plan = it }
        points = lines.filter { "id" in it }.mapNotNull { it.read<Point>() }
    }

    /** 存不下（如空间满了）也接着用手上的，下一次再存 */
    fun save(plan: Plan = this.plan, points: List<Point> = this.points) {
        if (plan == this.plan && points === this.points) return
        this.plan = plan
        this.points = points
        try {
            FileOutputStream(fresh).use { out ->
                val lines = listOf(json.encodeToString(plan)) + points.map { json.encodeToString(it) }
                out.write(lines.joinToString("\n", postfix = "\n").encodeToByteArray())
                out.fd.sync()
            }
            Files.move(fresh.toPath(), file.toPath(), ATOMIC_MOVE, REPLACE_EXISTING)
        } catch (_: IOException) {
        }
    }
}
