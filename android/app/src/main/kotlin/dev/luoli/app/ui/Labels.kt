package dev.luoli.app.ui

import dev.luoli.app.markdown.plainText
import dev.luoli.data.Conversation
import dev.luoli.data.Kind
import dev.luoli.data.LiveReply
import dev.luoli.data.Phase
import dev.luoli.data.Preview
import dev.luoli.data.Step
import dev.luoli.data.ToolResult
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZonedDateTime
import java.time.temporal.ChronoUnit
import java.util.Locale
import kotlin.math.roundToInt
import kotlin.time.Duration
import kotlin.time.DurationUnit
import kotlin.time.Instant
import kotlin.time.toJavaInstant

/* 界面上算出来的字：时间、预览、状态、思考和工具的一行。和面板同一件事用同一个说法。纯函数。 */

const val HER = "洛璃"

fun kindName(kind: Kind) = when (kind) {
    Kind.GROUP -> "群聊"
    Kind.PRIVATE -> "私聊"
    Kind.WEB -> "网页"
    Kind.CLI -> "CLI"
    Kind.OTHER -> "其他"
}

private fun Instant.at(zone: ZoneId): ZonedDateTime = toJavaInstant().atZone(zone)
private fun pad(n: Int) = n.toString().padStart(2, '0')

fun clockTime(at: Instant, zone: ZoneId) = at.at(zone).let { "${it.hour}:${pad(it.minute)}".padStart(5, '0') }

/** 列表右上角的时间：今天写几点，昨天、一周以内写周几，更早写月日，不是今年的带上年 */
fun listTime(at: Instant, now: Instant, zone: ZoneId): String {
    val day = at.at(zone).toLocalDate()
    val today = now.at(zone).toLocalDate()
    return when (ChronoUnit.DAYS.between(day, today)) {
        0L -> clockTime(at, zone)
        1L -> "昨天"
        in 2L..6L -> "周" + "一二三四五六日"[day.dayOfWeek.value - 1]
        else -> monthDay(day, today)
    }
}

/** 带几点的整个时间，写在转发的引用行里：今天只写几点，其余「昨天 10:00」「12-01 10:00」 */
fun fullTime(at: Instant, now: Instant, zone: ZoneId): String =
    if (sameDay(at, now, zone)) clockTime(at, zone) else "${dayLabel(at, now, zone)} ${clockTime(at, zone)}"

/** 对话里换日的那一行 */
fun dayLabel(at: Instant, now: Instant, zone: ZoneId): String {
    val day = at.at(zone).toLocalDate()
    val today = now.at(zone).toLocalDate()
    return when (ChronoUnit.DAYS.between(day, today)) {
        0L -> "今天"
        1L -> "昨天"
        else -> monthDay(day, today)
    }
}

fun sameDay(a: Instant, b: Instant, zone: ZoneId) = a.at(zone).toLocalDate() == b.at(zone).toLocalDate()

private fun monthDay(day: LocalDate, today: LocalDate): String {
    val short = "${pad(day.monthValue)}-${pad(day.dayOfMonth)}"
    return if (day.year == today.year) short else "${day.year}-$short"
}

/** 列表里的一行预览。洛璃说的是 Markdown，去掉符号；人说的照原样。只发了文件、没有字的也不留空。洛璃的名字只在群里写：别的会话里只有她和一个人 */
fun previewText(preview: Preview?, kind: Kind): String {
    if (preview == null) return "尚无消息"
    val text = (if (preview.fromHer) plainText(preview.text) else preview.text).replace(Regex("\\s+"), " ").trim().ifEmpty { "（无文字）" }
    val who = if (preview.fromHer) HER.takeIf { kind == Kind.GROUP } else preview.author?.takeIf { kind == Kind.GROUP }
    return if (who == null) text else "$who：$text"
}

fun rowDescription(c: Conversation, live: LiveReply?): String = listOfNotNull(
    c.title,
    kindName(c.kind),
    "${c.unread} 条未读".takeIf { c.unread > 0 },
    if (live != null && live.phase != Phase.FAILED) phaseText(live) else previewText(c.preview, c.kind),
).joinToString("，")

/** 没有头像时圆里的那个字：跳过开头的数字、空白和标点 */
fun initial(title: String): String {
    val from = title.indexOfFirst { it.isLetter() || it.isHighSurrogate() }.coerceAtLeast(0)
    return if (title.isEmpty()) "" else String(Character.toChars(title.codePointAt(from)))
}

fun phaseText(live: LiveReply): String = when (live.phase) {
    Phase.WAITING -> "等待合并"
    Phase.THINKING -> "思考中"
    Phase.TOOL -> live.toolTitle ?: "调用工具"
    Phase.REPLYING -> "回复中"
    Phase.RETRY -> "重试中"
    Phase.FAILED -> "出错"
}

fun seconds(d: Duration): Int = d.toDouble(DurationUnit.SECONDS).roundToInt().coerceAtLeast(1)

/** 工具用了多久：不到 10 秒的写一位小数 */
fun tookText(d: Duration): String {
    val s = d.toDouble(DurationUnit.SECONDS)
    return when {
        s < 9.95 -> String.format(Locale.ROOT, "%.1f 秒", s)
        s < 59.5 -> "${s.roundToInt()} 秒"
        else -> s.roundToInt().let { "${it / 60} 分 ${it % 60} 秒" }
    }
}

/** 点开的工具里，结果上面那一行 */
fun resultLabel(result: ToolResult): String =
    String.format(Locale.ROOT, "结果 · 共 %,d 字符", result.chars) + if (result.truncated) "，这里只有开头" else ""

/** 收成一行的思考和工具：「思考了 4 秒 · 在线搜索 2 次 · 抓取网页」。没有步骤时为空 */
fun stepsLabel(steps: List<Step>): String? {
    if (steps.isEmpty()) return null
    val thinking = steps.filterIsInstance<Step.Thinking>()
    val took = thinking.mapNotNull { it.took }.takeIf { it.isNotEmpty() }?.reduce(Duration::plus)
    val think = when {
        took != null -> "思考了 ${seconds(took)} 秒"
        thinking.isNotEmpty() -> "思考过程"
        else -> null
    }
    val tools = steps.filterIsInstance<Step.Tool>().groupingBy { it.title }.eachCount()
        .map { (title, n) -> if (n > 1) "$title $n 次" else title }
    return (listOfNotNull(think) + tools).joinToString(" · ")
}

/** 正在做的那一步；已经在回复时为空，改用 [stepsLabel]。[thinkingFor] 是这一次想了多久 */
fun runningLabel(live: LiveReply, thinkingFor: Duration): String? = when (live.phase) {
    Phase.THINKING -> "思考中 ${thinkingFor.inWholeSeconds + 1} 秒"
    Phase.TOOL -> {
        val tool = live.steps.lastOrNull { it is Step.Tool && it.ok == null } as Step.Tool?
        listOfNotNull(tool?.title ?: phaseText(live), tool?.summary?.takeIf { it.isNotBlank() }).joinToString(" · ")
    }
    Phase.RETRY -> "重试中"
    Phase.WAITING, Phase.REPLYING, Phase.FAILED -> null
}
