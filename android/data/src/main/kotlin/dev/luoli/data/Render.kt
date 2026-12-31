package dev.luoli.data

import kotlin.time.Duration
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Instant
import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull

// 把接口的样子变成界面要的样子

private const val fileScheme = "luoli-file:"
private const val sentFilesType = "luoli-sent-files"
private val blanks = Regex("\\s+")

private fun oneLine(text: String) = text.replace(blanks, " ").trim()

// ---- 会话 ----

private val defaultTitles = mapOf(
    Kind.GROUP to "群聊", Kind.PRIVATE to "私聊", Kind.CLI to "CLI 会话", Kind.WEB to "网页会话", Kind.OTHER to "会话",
)
private val privateTitle = Regex("^与 (.+) 的私聊$")

internal fun kindOf(kind: String) = when (kind) {
    "group" -> Kind.GROUP
    "private" -> Kind.PRIVATE
    "web" -> Kind.WEB
    "cli" -> Kind.CLI
    else -> Kind.OTHER
}

internal fun conversationOf(row: RowDto, absolute: (String) -> String): Conversation {
    val kind = kindOf(row.kind)
    val title = row.title?.ifBlank { null } ?: defaultTitles.getValue(kind)
    return Conversation(
        id = row.id,
        kind = kind,
        title = if (kind == Kind.PRIVATE) privateTitle.find(title)?.groupValues?.get(1) ?: title else title,
        avatarUrl = row.avatar?.let(absolute),
        lastAt = time(row.lastAt) ?: Instant.DISTANT_PAST,
        preview = row.last?.let { previewOf(it, kind) },
        unread = row.unread,
        readSeq = row.readSeq,
    )
}

private fun previewOf(last: LastDto, kind: Kind): Preview {
    if (last.event != null) return Preview(null, false, eventLine(last.event, last.text, title = last.title))
    val hers = last.role == "assistant"
    // 她的是 Markdown，去符号要看得见换行，留给界面做
    val text = (if (hers) last.text.trim() else oneLine(last.text)).ifEmpty { "（无文字）" }
    return Preview(last.author.takeIf { !hers && kind == Kind.GROUP }, hers, text)
}

// ---- 消息 ----

/** 一条消息，画法已经定了；发言人的头像、是不是自己发的要看别处，画的时候再填（见 [Message.show]） */
internal data class Message(val item: ThreadItem, val authorId: String? = null) {
    val id get() = item.id
    val seq get() = item.seq

    fun show(mine: Boolean, avatar: (String) -> String?): ThreadItem =
        if (item is ThreadItem.Person) item.copy(mine = mine, avatarUrl = authorId?.let(avatar)) else item
}

private fun JsonObject.child(key: String) = get(key) as? JsonObject
private fun JsonObject.array(key: String) = (get(key) as? JsonArray).orEmpty()
private fun JsonObject.objects(key: String) = array(key).filterIsInstance<JsonObject>()
private fun JsonObject.flag(key: String) = (get(key) as? JsonPrimitive)?.booleanOrNull == true

private fun MessageDto.parts() = message.objects("parts")
private fun List<JsonObject>.texts() =
    filter { it.text("type") == "text" }.mapNotNull { it.text("text") }.filter { it.isNotBlank() }

internal fun MessageDto.metadata() = message.child("metadata")
internal fun MessageDto.eventType() = metadata()?.child("event")?.let { it.text("type") ?: "" }
/** 人发的一条里的文字、图片的地址（luoli-file:…），认自己刚发的那条用 */
internal fun MessageDto.plainText() = parts().texts().joinToString("\n")
internal fun MessageDto.fileRefs() = parts().filter { it.text("type") == "file" }.mapNotNull { it.text("url") }

internal fun messageOf(dto: MessageDto, absolute: (String) -> String): Message {
    val at = time(dto.createdAt) ?: Instant.DISTANT_PAST
    val event = dto.eventType()
    if (event != null) {
        return Message(ThreadItem.Note(dto.id, dto.seq, at, eventLine(event, dto.plainText(), dto.task, dto.workerTitle)))
    }
    if (dto.role == "assistant") return Message(hers(dto, at, absolute))
    val author = dto.metadata()?.child("author")
    val images = dto.fileRefs().map { imageOf(dto.images[it], absolute) }
    val person = ThreadItem.Person(
        id = dto.id, seq = dto.seq, at = at,
        mine = false, author = author?.text("name").orEmpty(), avatarUrl = null,
        text = dto.plainText(), images = images, quotes = dto.metadata()?.let(::quotesOf).orEmpty(),
    )
    return Message(person, author?.text("id"))
}

/** 转发在上、回复在下，同面板的 quotesOf。原文核心存的时候已经压成一行、截到 100 个字 */
private fun quotesOf(metadata: JsonObject): List<Quote> = listOfNotNull(
    metadata.child("forward")?.let { Quote(true, it.text("name")?.ifBlank { null }, null, time(it.text("createdAt"))) },
    metadata.child("replyTo")?.let {
        val who = if (it.flag("assistant")) "洛璃" else it.text("name")?.ifBlank { null }
        Quote(false, if (it.flag("external")) "${who.orEmpty()}（其他聊天）" else who, it.text("text")?.ifBlank { null })
    },
)

/** 图片已经不在了时地址是空串 */
internal fun imageOf(image: ImageDto?, absolute: (String) -> String) =
    if (image == null || image.src.isEmpty()) RemoteImage("", null, null)
    else RemoteImage(absolute(image.src), image.width, image.height)

private fun hers(dto: MessageDto, at: Instant, absolute: (String) -> String): ThreadItem.Her {
    val parts = dto.parts()
    val thought = dto.metadata()?.array("reasoningMs").orEmpty()
    var thoughts = 0
    val steps = parts.mapNotNull { part ->
        val type = part.text("type").orEmpty()
        when {
            type == "reasoning" -> {
                val ms = (thought.getOrNull(thoughts++) as? JsonPrimitive)?.doubleOrNull
                Step.Thinking(part.text("text").orEmpty(), ms?.milliseconds)
            }
            type.startsWith("tool-") || type == "dynamic-tool" -> {
                val id = part.text("toolCallId").orEmpty()
                val info = dto.tools[id]
                val done = part.text("state") == "output-available"
                val output = part["output"].takeIf { done }
                toolStep(
                    id = id,
                    name = if (type == "dynamic-tool") part.text("toolName").orEmpty() else type.removePrefix("tool-"),
                    title = info?.title, summary = info?.summary, input = part["input"],
                    took = info?.durationMs?.milliseconds, ok = done,
                    reason = when {
                        done -> null
                        part.text("state") == "output-error" -> part.text("errorText")
                        else -> "工具调用未完成"
                    },
                    skipped = info?.skipped,
                    output = if (done) OutputDto(outputText(output), info?.chars, info?.truncated == true) else null,
                    images = outputParts(output, "image").map { imageOf(it.text("url")?.let(dto.images::get), absolute) },
                )
            }
            else -> null
        }
    }
    val images = parts.flatMap { part ->
        if (part.text("type") == "file") listOf(imageOf(part.text("url")?.let { dto.images[it] }, absolute))
        else sentUi(part)?.sentFiles().orEmpty().filter(::isPicture).map { sentImage(it, absolute) }
    }
    val metadata = dto.metadata()
    val ending = when {
        metadata?.flag("aborted") == true -> Ending.ABORTED
        metadata?.flag("failed") == true -> Ending.FAILED
        else -> Ending.DONE
    }
    return ThreadItem.Her(dto.id, dto.seq, at, steps, joinTexts(parts.texts()), images, ending, parts.mapNotNull(::sentFilesOf))
}

/** 她用工具发文件的结果里，给界面的那一份（核心服务的 SentFilesUi） */
private fun sentUi(part: JsonObject) =
    (part["output"] as? JsonObject)?.child("ui")?.takeIf { it.text("type") == sentFilesType }

private fun JsonObject.sentFiles() = objects("groups").flatMap { it.objects("files") }

/** 文件存储里的名字；Telegram 会话里的文件没有存，没有 */
private fun stored(file: JsonObject) =
    file.text("file")?.takeIf { it.startsWith(fileScheme) }?.removePrefix(fileScheme)

/** 能当图片画的。没有存的图片取不到，当文件写名字 */
private fun isPicture(file: JsonObject) =
    stored(file) != null && (file.text("kind") == "image" || file.text("kind") == "animation")

private fun sentImage(file: JsonObject, absolute: (String) -> String): RemoteImage {
    fun size(key: String) = (file[key] as? JsonPrimitive)?.doubleOrNull?.toInt()
    return RemoteImage(absolute("/api/files/${stored(file)}"), size("width"), size("height"))
}

/** 图片以外的都在这里；除了图片什么都没有时是 null */
private fun sentFilesOf(part: JsonObject): SentFiles? {
    val ui = sentUi(part) ?: return null
    val files = ui.sentFiles().filterNot(::isPicture).mapNotNull { file ->
        file.text("name")?.let { SentFile(it, file.text("size").orEmpty(), stored(file) != null) }
    }
    val caption = ui.text("caption")?.trim()?.ifEmpty { null }
    val failed = ui.objects("failed").map { FailedFile(it.text("url").orEmpty(), it.text("reason").orEmpty()) }
    if (files.isEmpty() && caption == null && failed.isEmpty()) return null
    return SentFiles(files, caption, failed)
}

/** 她一次回复里的几段文字（中间隔着工具调用）各是一段话。历史和逐字的都用它，换掉时字才不变 */
internal fun joinTexts(texts: List<String>) = texts.filter { it.isNotBlank() }.joinToString("\n\n")

// ---- 工具 ----

/** 历史和进行中的都用它，换掉时点开的才不变 */
internal fun toolStep(
    id: String, name: String, title: String?, summary: String?, input: JsonElement?,
    took: Duration?, ok: Boolean?, reason: String?, skipped: SkippedDto?, output: OutputDto?, images: List<RemoteImage>,
): Step.Tool {
    val what = summary ?: inputLine(input)
    val limit = skipped?.let { "未执行（超出 ${it.limit} 次上限）" }
    val line = listOfNotNull(what.ifEmpty { null }, limit).joinToString(" · ").ifEmpty { null }
    val why = reason?.trim()?.ifEmpty { null }
    return Step.Tool(
        title = title ?: name, summary = line, took = took.takeIf { skipped == null }, ok = ok,
        error = why?.lineSequence()?.first()?.trim()?.let { clip(it, 200) },
        id = id,
        detail = ToolDetail(
            params = paramsOf(input),
            told = (input as? JsonObject)?.values?.singleOrNull()?.string()?.let { line?.contains(it) } == true,
            result = output?.let { ToolResult(if (it.truncated) it.text else indented(it.text), it.chars ?: it.text.length, it.truncated) },
            images = images,
            reason = why,
        ),
    )
}

private fun JsonElement.string() = (this as? JsonPrimitive)?.takeIf { it.isString }?.content

/** 字符串照原样，别的写成一行 JSON */
private fun plain(value: JsonElement) = value.string() ?: value.toString()

/** 历史里的参数没有截过，可能很长 */
private fun paramsOf(input: JsonElement?): List<Param> = when (input) {
    null, JsonNull -> emptyList()
    is JsonObject -> input.map { (key, value) -> Param(key, clip(plain(value), 2000)) }
    is JsonArray -> if (input.isEmpty()) emptyList() else listOf(Param(null, clip(plain(input), 2000)))
    else -> listOfNotNull(plain(input).ifEmpty { null }?.let { Param(null, clip(it, 2000)) })
}

/** 带图片的结果里留下来的几段。同一层的 transient 只给那一次回复里的模型看，ui 是给界面画别的用的，都不读 */
private fun outputParts(output: JsonElement?, type: String): List<JsonObject> =
    (output as? JsonObject)?.takeIf(::hasParts)?.objects("parts").orEmpty().filter { it.text("type") == type }

private fun hasParts(output: JsonObject) = output.text("type") == "luoli-content"

/** 和核心服务的 trimToolOutput 写得一样：实时事件里的就是它写的 */
private fun outputText(output: JsonElement?): String =
    if (output is JsonObject && hasParts(output)) outputParts(output, "text").mapNotNull { it.text("text") }.joinToString("\n")
    else plain(output ?: JsonNull)

@OptIn(ExperimentalSerializationApi::class)
private val spaced = Json {
    prettyPrint = true
    prettyPrintIndent = "  "
}

/** 是对象、数组的排成几行，别的照原样，同面板的 nowOutput */
private fun indented(text: String): String {
    if (text.trimStart().firstOrNull().let { it != '{' && it != '[' }) return text
    return parse(text)?.takeIf(::sound)?.let { spaced.encodeToString(JsonElement.serializer(), it) } ?: text
}

/** 这个库把「[图片无法保存]」也当成数组，里面没有引号的字当成一个值。真的 JSON 里只有数、真假和 null 没有引号 */
private fun sound(value: JsonElement): Boolean = when (value) {
    is JsonObject -> value.values.all(::sound)
    is JsonArray -> value.all(::sound)
    is JsonPrimitive -> value.isString || value is JsonNull || value.booleanOrNull != null || value.doubleOrNull != null
}

/** 没有摘要的工具写参数的开头：第一个字符串原样，其余写成 名=值 */
private fun inputLine(input: JsonElement?): String {
    val text = when (input) {
        is JsonObject -> input.entries.withIndex().joinToString(" ") { (index, entry) ->
            val value = entry.value
            val string = (value as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
            if (index == 0 && string != null) string else "${entry.key}=${string ?: value}"
        }
        is JsonPrimitive -> input.contentOrNull.orEmpty()
        null -> ""
        else -> input.toString()
    }
    return clip(oneLine(text), 70)
}

/** 最多 max 个字符，截了的以「…」结尾；不切开代理对 */
internal fun clip(text: String, max: Int): String {
    if (text.length <= max) return text
    val end = if (text[max - 2].isHighSurrogate()) max - 2 else max - 1
    return text.substring(0, end) + "…"
}
