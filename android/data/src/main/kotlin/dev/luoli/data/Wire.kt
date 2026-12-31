package dev.luoli.data

import kotlin.time.Instant
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.longOrNull

// 接口里的样子，说明见核心服务的 src/server/types.ts。只写用得上的字段，别的忽略；
// 能缺的都给默认值，以后加了字段、少了字段都不至于整条读不出来

internal val json = Json {
    ignoreUnknownKeys = true
    coerceInputValues = true
    explicitNulls = false
}

@Serializable
internal data class RowDto(
    val id: String,
    val kind: String = "",
    val title: String? = null,
    val lastAt: String = "",
    val last: LastDto? = null,
    val messages: Int = 0,
    val segments: Int = 0,
    val unread: Int = 0,
    val readSeq: Int = 0,
    val avatar: String? = null,
) {
    val lastSeq get() = last?.seq ?: 0
}

@Serializable
internal data class LastDto(
    val seq: Int = 0,
    val role: String = "",
    val author: String? = null,
    val event: String? = null,
    val text: String = "",
    /** 事件说的任务、worker 的标题 */
    val title: String? = null,
)

@Serializable
internal data class SegmentDto(
    val startSeq: Int = 0,
    val startReason: String = "",
    val startedBy: AuthorDto? = null,
    val createdAt: String = "",
)

@Serializable
internal data class AuthorDto(val id: String? = null, val name: String = "")

@Serializable
internal data class DetailDto(val conversation: RowDto, val segments: List<SegmentDto> = emptyList())

@Serializable
internal data class MessageDto(
    val seq: Int,
    val id: String,
    val role: String = "",
    val createdAt: String = "",
    val message: JsonObject = JsonObject(emptyMap()),
    val tools: Map<String, ToolInfoDto> = emptyMap(),
    /** 文件已经不在了的是 null */
    val images: Map<String, ImageDto?> = emptyMap(),
    val task: TaskDto? = null,
    val workerTitle: String? = null,
)

@Serializable
internal data class ToolInfoDto(
    val title: String? = null,
    val summary: String? = null,
    val durationMs: Double? = null,
    val skipped: SkippedDto? = null,
    /** 结果原来有多长。没有时照手上的算 */
    val chars: Int? = null,
    val truncated: Boolean = false,
)

/** 实时事件里结果的文字。历史里是 output 的原值，长度在 [ToolInfoDto] 里 */
@Serializable
internal data class OutputDto(val text: String = "", val chars: Int? = null, val truncated: Boolean = false)

@Serializable
internal data class SkippedDto(val limit: Int = 0)

@Serializable
internal data class ImageDto(val src: String = "", val width: Int? = null, val height: Int? = null)

@Serializable
internal data class TaskDto(val action: String = "", val scheduleText: String = "", val title: String? = null)

internal class PageDto(val messages: List<MessageDto>, val hasMore: Boolean)

@Serializable
internal data class AvatarDto(val platform: String, val id: String, val src: String? = null)

@Serializable
internal data class LocationDto(val interval: IntervalDto, val places: List<JsonElement>? = null)

@Serializable
internal data class IntervalDto(val minutes: Int, val until: String? = null)

/** 现场里的一个回复。parts 逐个读：不认识的也占一个位置，后面的下标才对得上 */
@Serializable
internal data class LiveReplyDto(
    val conversationId: String,
    val replyId: String? = null,
    val state: String = "",
    val toolName: String? = null,
    val toolTitle: String? = null,
    val waitingSince: String? = null,
    val startedAt: String? = null,
    val again: Boolean = false,
    val parts: List<JsonElement> = emptyList(),
)

@Serializable
internal data class LivePartDto(
    val type: String = "",
    val text: String = "",
    val startedAt: String? = null,
    val endedAt: String? = null,
    val callId: String = "",
    val name: String = "",
    val input: String = "",
    val ok: Boolean? = null,
    val error: String? = null,
    val title: String? = null,
    val summary: String? = null,
    val skipped: SkippedDto? = null,
    val output: OutputDto? = null,
    val images: List<ImageDto> = emptyList(),
)

/** 各种 live 事件的字段合在一起，按 type 取用 */
@Serializable
internal data class LiveEventDto(
    val type: String = "",
    val conversationId: String,
    val replyId: String? = null,
    val at: String = "",
    val state: String? = null,
    val toolName: String? = null,
    val toolTitle: String? = null,
    val again: Boolean = false,
    val part: Int = -1,
    val text: String = "",
    val startedAt: String? = null,
    val callId: String = "",
    val name: String = "",
    val input: String = "",
    val title: String? = null,
    val summary: String? = null,
    val ok: Boolean = false,
    val error: String? = null,
    val skipped: SkippedDto? = null,
    val output: OutputDto? = null,
    val images: List<ImageDto> = emptyList(),
    val keep: Int = 0,
    val outcome: String = "",
    val discarded: Boolean = false,
)

/** 读不出来是 null。异常里带着原文的一截，不往外传 */
internal inline fun <reified T> JsonElement.read(): T? =
    try {
        json.decodeFromJsonElement<T>(this)
    } catch (_: IllegalArgumentException) {
        null
    }

internal fun parse(text: String): JsonElement? =
    try {
        json.parseToJsonElement(text)
    } catch (_: IllegalArgumentException) {
        null
    }

internal fun time(iso: String?): Instant? = iso?.let(Instant::parseOrNull)

internal fun JsonObject.text(key: String): String? =
    (get(key) as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull

internal fun JsonObject.number(key: String): Long? = (get(key) as? JsonPrimitive)?.longOrNull
