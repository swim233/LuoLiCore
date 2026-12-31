package dev.luoli.data

import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.nio.file.Files
import java.nio.file.StandardCopyOption.ATOMIC_MOVE
import java.nio.file.StandardCopyOption.REPLACE_EXISTING
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject

/** 要上报的一个点，写法就是接口要的，进出的才有 [placeId]。不是 data class：坐标不能经 toString 跑进日志 */
@Serializable
internal class Point(
    val id: String, val at: String, val latitude: Double, val longitude: Double, val accuracy: Double, val reason: String,
    val placeId: String? = null,
)

/** 标记的地点，和进出看到哪一步了。[places] 为空是还没取到过 */
@Serializable
private class Marks(val places: List<PlaceDto>? = null, val track: Track = Track())

/**
 * 手机上留着的：上报到哪一步，标记的地点和进出看到哪一步，还没被核心服务收下的点。放在一个文件里一起换：分开存，存了一半被
 * 关掉的，进出就会漏报、重报。头一行是上报到哪一步，第二行是地点那些，后面一行一个点。
 * 每次都整个写到旁边、落了盘再换上去，写到一半被关掉时旧的还在；哪一行读不懂就跳过，不连累别的。
 * 自己不管并发
 */
internal class Ledger(folder: File) {
    private val file = File(folder, "reports")
    private val fresh = File(folder, "reports.new")

    var plan = Plan()
        private set
    var places: List<PlaceDto>? = null
        private set
    var track = Track()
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
        lines.firstOrNull { "track" in it || "places" in it }?.read<Marks>()?.let {
            places = it.places
            track = it.track
        }
        points = lines.filter { "id" in it }.mapNotNull { it.read<Point>() }
    }

    /** 存不下（如空间满了）也接着用手上的，下一次再存 */
    fun save(plan: Plan = this.plan, points: List<Point> = this.points, places: List<PlaceDto>? = this.places, track: Track = this.track) {
        if (plan == this.plan && points === this.points && places === this.places && track == this.track) return
        this.plan = plan
        this.places = places
        this.track = track
        this.points = points
        try {
            FileOutputStream(fresh).use { out ->
                val lines = listOf(json.encodeToString(plan), json.encodeToString(Marks(places, track))) + points.map { json.encodeToString(it) }
                out.write(lines.joinToString("\n", postfix = "\n").encodeToByteArray())
                out.fd.sync()
            }
            Files.move(fresh.toPath(), file.toPath(), ATOMIC_MOVE, REPLACE_EXISTING)
        } catch (_: IOException) {
        }
    }
}
