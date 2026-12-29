package dev.luoli.data

import java.io.File
import java.io.IOException
import java.time.LocalDate
import java.time.ZoneId
import kotlin.time.Duration.Companion.days
import kotlin.time.Duration.Companion.minutes
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** 多久没动静才记 */
private val QUIET = 10.minutes.inWholeMilliseconds
/** 点、调数的记录都只留这么久 */
internal val KEPT = 30.days

/**
 * 留给以后调数的记录，只有次数和时长（毫秒）：没有坐标、地点，也不写几点。一天一个文件，名字里的日子只用来算该不该删。
 * [folder] 为空就不记；写不了也不碍事。自己不管并发
 */
internal class Diary(private val folder: File?, private val pulse: File) {
    private var last: Pulse? = null

    /** 上一次有动静的时刻，和那时处理器一共醒过多久。存着，进程被关掉的那一段也量得到 */
    private class Pulse(val at: Stamp, val awake: Long)

    fun add(now: Stamp, kind: String, vararg fields: Pair<String, Any?>) {
        val into = folder ?: return
        val values = fields.mapNotNull { (name, value) ->
            when (value) {
                is Number -> JsonPrimitive(value)
                is Boolean -> JsonPrimitive(value)
                is String -> JsonPrimitive(value)
                else -> null
            }?.let { name to it }
        }
        val today = java.time.Instant.ofEpochMilli(now.wall).atZone(ZoneId.systemDefault()).toLocalDate()
        try {
            into.mkdirs()
            val file = File(into, "$today.jsonl")
            if (!file.exists()) prune(into, today)
            file.appendText("${JsonObject(mapOf("kind" to JsonPrimitive(kind)) + values)}\n")
        } catch (_: IOException) {
        }
    }

    private fun prune(folder: File, today: LocalDate) = folder.listFiles().orEmpty().forEach { file ->
        val day = runCatching { LocalDate.parse(file.name.removeSuffix(".jsonl")) }.getOrNull()
        if (day != null && day < today.minusDays(KEPT.inWholeDays)) file.delete()
    }

    /**
     * 有动静了。隔得太久就记一条：一共多久，其中处理器醒着多久（手机睡着的时候没有动静是应该的，醒着却没有才是被停住了），
     * 是不是进程没了、重启过
     */
    fun beat(now: Stamp, awake: Long) {
        val before = last ?: stored()
        val quiet = before?.let { since(it.at, now) } ?: 0
        if (before != null && quiet > QUIET) {
            val rebooted = before.at.boot != now.boot
            add(now, "quiet", "ms" to quiet, "awake" to (awake - before.awake).takeIf { !rebooted }, "killed" to (last == null), "rebooted" to rebooted)
        }
        last = Pulse(now, awake)
        try {
            pulse.writeText("${now.boot} ${now.up} ${now.wall} $awake")
        } catch (_: IOException) {
        }
    }

    /** 不上报了，之后没有动静是应该的 */
    fun stop() {
        last = null
        pulse.delete()
    }

    private fun stored(): Pulse? = try {
        val (boot, up, wall, awake) = pulse.readText().split(' ').map(String::toLong)
        Pulse(Stamp(boot.toInt(), up, wall), awake)
    } catch (_: Exception) {
        null
    }
}
