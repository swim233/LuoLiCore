package dev.luoli.data

// 时间线里居中的一行灰字：事件（核心服务写进会话的、不是人说的话）和段的分隔线。说法和面板的相同，
// 照 src/web/model/events.ts 和 SegView.tsx

private val labels = mapOf(
    "task" to "任务触发",
    "task-missed" to "任务超时",
    "monitor" to "监听触发",
    "monitor-failed" to "监听失败",
    "plugin" to "插件事件",
    "worker" to "worker 已结束",
    "worker-voided" to "worker 已作废",
    "worker-stopped" to "worker 已中止",
)

private fun label(type: String) = labels[type] ?: "事件"

private val sentenceEnd = Regex("[。！？\n]")
// 以前写下的正文是旧的说法，两套都认
private val prefix = Regex("^(任务到点|任务触发|任务超时|监视到点|监听触发|监视查不到|监听失败)[:：]\\s*")
private val pluginPrefix = Regex("^来自插件 (\\S+?)[:：]\\s*")
private val missedNote = Regex("^（(本该|原定|每|周期任务)")
private val instructions = Regex("^工作说明：(.*)$", RegexOption.MULTILINE)

private fun firstSentence(text: String) = text.split(sentenceEnd, limit = 2)[0].trim()

private fun line(head: String, what: String) = if (what.isEmpty()) head else "$head · $what"

/**
 * 事件的一行字。[task] 是它说的那个任务，已经不在了、不是任务的没有；[title] 是任务或 worker 的标题，没有时从正文里找；
 * [body] 是正文，列表的预览里只有开头一截
 */
internal fun eventLine(type: String, body: String, task: TaskDto? = null, title: String? = null): String {
    if (task != null) {
        val every = task.scheduleText.takeIf { type == "task-missed" && it.isNotEmpty() && it != "一次性" }
        return line(label(type), listOfNotNull(every, task.title?.ifBlank { null } ?: task.action).joinToString(" "))
    }
    if (!title.isNullOrBlank()) return line(label(type), title)
    if (type.startsWith("worker")) {
        return line(label(type), firstSentence(instructions.find(body)?.groupValues?.get(1).orEmpty()))
    }
    val head = firstSentence(body)
    if (type == "plugin") {
        val found = pluginPrefix.find(head) ?: return line(label(type), head)
        return line("插件 ${found.groupValues[1]}", head.substring(found.range.last + 1))
    }
    var rest = head.replace(prefix, "")
    // 任务超时的正文在做什么后面跟一句括号里的说明，一行字里不要；预览只有开头一截，括号可能没写完
    if (type == "task-missed") {
        val note = rest.lastIndexOf('（')
        if (note > 0 && missedNote.containsMatchIn(rest.substring(note))) rest = rest.substring(0, note)
    }
    return line(label(type), rest)
}

private val segmentReasons = mapOf(
    "idle" to "空闲 4 小时后开始新的一段",
    "compress" to "上下文太长，压缩后开始新的一段",
    "content-filter" to "内容被拒后压缩",
    "manual" to "手动压缩",
    "clear" to "清空",
)

/** 段的分隔线。会话的第一段前面不画 */
internal fun segmentLine(segment: SegmentDto): String? {
    if (segment.startReason == "first") return null
    return line(segmentReasons[segment.startReason] ?: "新的一段", segment.startedBy?.name.orEmpty())
}
