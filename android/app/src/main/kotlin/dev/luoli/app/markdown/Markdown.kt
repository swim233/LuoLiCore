package dev.luoli.app.markdown

/*
 * 她的回复按 Markdown 显示。这里把文字拆成一块一块，画成什么样在 MarkdownView.kt。纯函数。
 * 规矩和面板的 @luoli/markdown 一致：一个回车就换行；挨着中文和全角标点的 ** 也算加粗；只有两个波浪线是删除线；
 * 文字下面跟 --- 是分隔线不是标题；没闭合的写法、原始 HTML 当普通文字；链接只认 http、https。
 * 表格还没有做，照原文一行一行显示。
 */

sealed interface Block {
    data class Paragraph(val text: Rich) : Block
    data class Heading(val level: Int, val text: Rich) : Block
    data class Items(val items: List<Item>) : Block
    data class Quote(val blocks: List<Block>) : Block
    data class Code(val lang: String, val text: String) : Block
    data object Rule : Block
}

/** 列表里的一项。[marker] 是要画的编号，圆点的为空 */
data class Item(val marker: String?, val blocks: List<Block>)

/** 一段带样式的字，符号已经去掉 */
data class Rich(val text: String, val spans: List<Span> = emptyList())
data class Span(val start: Int, val end: Int, val mark: Mark)

sealed interface Mark {
    data object Bold : Mark
    data object Italic : Mark
    data object Strike : Mark
    data object Code : Mark
    /** 网址还没写完时为空：画成链接的颜色，不能点 */
    data class Link(val url: String?) : Mark
}

/**
 * 解析出错、一层套一层太深时照原文显示：一条读不懂的消息不能让整个 app 崩掉。[live] 是还在逐字输出，
 * 没写完的写法先按写完的样子，见 [settleMarkdown]。
 */
fun parseMarkdown(text: String, live: Boolean = false): List<Block> = try {
    parseLines((if (live) settleMarkdown(text) else text).replace("\r\n", "\n").split('\n'), 0)
} catch (_: Exception) {
    listOf(Block.Paragraph(Rich(text)))
} catch (_: StackOverflowError) {
    listOf(Block.Paragraph(Rich(text)))
}

/** 列表、引用最多套几层。再深屏幕上已经没有地方排字，排版也会套得太深 */
private const val DEEPEST = 10

private class TooDeep : Exception()

private val FENCE = Regex("^( {0,3})(`{3,}|~{3,})(.*)$")
private val HEADING = Regex("^ {0,3}(#{1,6})(?:[ \\t]+(.*?))?[ \\t]*#*[ \\t]*$")
private val QUOTE = Regex("^ {0,3}>[ \\t]?(.*)$")
private val ITEM = Regex("^( *)([-*+]|\\d{1,9}[.)])(?:([ \\t]+)(.*))?$")

/** 分隔线：至少三个同样的 `-`、`*`、`_`，中间可以有空。不用正则：一行很长时它会一层层套进去，把栈用完 */
internal fun isRule(line: String): Boolean {
    if (indentOf(line) > 3) return false
    val marks = line.filterNot { it == ' ' || it == '\t' }
    return marks.length >= 3 && marks[0] in "-*_" && marks.all { it == marks[0] }
}

private class Marker(val indent: Int, val bullet: String, val space: String, val rest: String) {
    val ordered = bullet.length > 1
    /** 这一项的内容从第几列开始 */
    val content = indent + bullet.length + (if (space.length in 1..4) space.length else 1)
}

private fun marker(line: String): Marker? =
    if (isRule(line)) null else ITEM.matchEntire(line)?.destructured?.let { (i, b, s, r) -> Marker(i.length, b, s, r) }

/** 能不能打断一段正在写的文字。编号列表只有从 1 开始的才算，免得「……一共\n12. 5 元」变成列表 */
private fun breaksParagraph(line: String): Boolean {
    if (FENCE.matches(line) || HEADING.matches(line) || isRule(line) || QUOTE.matches(line)) return true
    val m = marker(line) ?: return false
    return m.rest.isNotBlank() && m.indent < 4 && (!m.ordered || m.bullet.dropLast(1).toInt() == 1)
}

private fun indentOf(line: String) = line.length - line.trimStart(' ').length

private fun parseLines(lines: List<String>, depth: Int): List<Block> {
    if (depth > DEEPEST) throw TooDeep()
    val out = ArrayList<Block>()
    var i = 0
    while (i < lines.size) {
        val line = lines[i]
        if (line.isBlank()) {
            i++
            continue
        }
        val fence = FENCE.matchEntire(line)?.takeUnless { it.groupValues[2][0] == '`' && '`' in it.groupValues[3] }
        if (fence != null) {
            val (indent, mark, info) = fence.destructured
            val body = ArrayList<String>()
            i++
            while (i < lines.size && !closes(lines[i], mark)) body += lines[i++].let { it.drop(minOf(indent.length, indentOf(it))) }
            // 没写完的代码块，最后一个换行后面还没有字，不多画一个空行。
            if (i == lines.size && body.lastOrNull() == "") body.removeLast()
            i++
            out += Block.Code(info.trim().substringBefore(' '), body.joinToString("\n"))
            continue
        }
        if (isRule(line)) {
            out += Block.Rule
            i++
            continue
        }
        val heading = HEADING.matchEntire(line)
        if (heading != null) {
            out += Block.Heading(heading.groupValues[1].length, parseInline(heading.groupValues[2]))
            i++
            continue
        }
        if (QUOTE.matches(line)) {
            val body = ArrayList<String>()
            while (i < lines.size) body += (QUOTE.matchEntire(lines[i]) ?: break).groupValues[1].also { i++ }
            out += Block.Quote(parseLines(body, depth + 1))
            continue
        }
        val first = marker(line)
        if (first != null) {
            i = parseList(lines, i, first, out, depth)
            continue
        }
        val body = arrayListOf(line)
        i++
        while (i < lines.size && lines[i].isNotBlank() && !breaksParagraph(lines[i])) body += lines[i++]
        out += Block.Paragraph(parseInline(body.joinToString("\n") { it.trim() }))
    }
    return out
}

private fun closes(line: String, open: String): Boolean {
    val run = line.trim()
    return indentOf(line) <= 3 && run.length >= open.length && run.all { it == open[0] }
}

private fun parseList(lines: List<String>, from: Int, first: Marker, out: MutableList<Block>, depth: Int): Int {
    val items = ArrayList<Item>()
    var i = from
    var head: Marker = first
    var number = if (first.ordered) first.bullet.dropLast(1).toInt() else 0
    while (true) {
        val body = arrayListOf(head.rest)
        i++
        var blank = false
        while (i < lines.size) {
            val line = lines[i]
            if (line.isBlank()) {
                blank = true
                body += ""
                i++
                continue
            }
            val inside = indentOf(line) >= head.content
            // 没有缩进、紧接着写的一行，算这一项里那段话的下一行。
            val lazy = !blank && marker(line) == null && !breaksParagraph(line)
            if (!inside && !lazy) break
            blank = false
            body += line.drop(minOf(head.content, indentOf(line)))
            i++
        }
        items += Item(if (head.ordered) "${number++}." else null, parseLines(body, depth + 1))
        val next = lines.getOrNull(i)?.let(::marker) ?: break
        // 换了一种标记，或者比这个列表缩进得更浅，就不是同一个列表。
        if (next.ordered != first.ordered || next.indent < first.indent) break
        head = next
    }
    out += Block.Items(items)
    return i
}

// ---- 行内 ----

private const val ESCAPABLE = "\\`*_{}[]()#+-.!|~<>\""

fun parseInline(source: String): Rich {
    val text = StringBuilder()
    val spans = ArrayList<Span>()
    inline(source, text, spans)
    return Rich(text.toString(), spans.sortedWith(compareBy({ it.start }, { -it.end })))
}

private fun inline(s: String, out: StringBuilder, spans: MutableList<Span>, linked: Boolean = false) {
    var i = 0
    fun wrap(inner: String, vararg marks: Mark) {
        val start = out.length
        inline(inner, out, spans, linked || marks.any { it is Mark.Link })
        if (out.length > start) marks.forEach { spans += Span(start, out.length, it) }
    }
    while (i < s.length) {
        val c = s[i]
        when {
            c == '\\' && i + 1 < s.length && s[i + 1] in ESCAPABLE -> {
                out.append(s[i + 1])
                i += 2
            }
            c == '`' -> {
                val run = run(s, i)
                val end = findRun(s, i + run, '`', run)
                if (end < 0) {
                    out.append(s, i, i + run)
                    i += run
                } else {
                    val start = out.length
                    out.append(s.substring(i + run, end).replace('\n', ' ').let(::unpad))
                    if (out.length > start) spans += Span(start, out.length, Mark.Code)
                    i = end + run
                }
            }
            c == '*' || c == '_' || c == '~' -> {
                val run = run(s, i)
                val end = if (opens(s, i, run)) closer(s, i, run) else -1
                if (end < 0) {
                    out.append(s, i, i + run)
                } else {
                    val inner = s.substring(i + run, end)
                    when {
                        c == '~' -> wrap(inner, Mark.Strike)
                        run == 3 -> wrap(inner, Mark.Bold, Mark.Italic)
                        run == 2 -> wrap(inner, Mark.Bold)
                        else -> wrap(inner, Mark.Italic)
                    }
                }
                i = (if (end < 0) i else end) + run
            }
            c == '[' && !linked || c == '!' && !linked && s.getOrNull(i + 1) == '[' -> {
                val open = if (c == '!') i + 1 else i
                val link = link(s, open)
                if (link == null) {
                    out.append(s, i, open + 1)
                    i = open + 1
                } else {
                    val (label, url, end) = link
                    if (url == PENDING || isWeb(url)) wrap(label.ifEmpty { url }, Mark.Link(url.takeIf { it != PENDING }))
                    else out.append(s, i, end)
                    i = end
                }
            }
            !linked && c == 'h' && (i == 0 || !s[i - 1].isAsciiWord()) && WEB.matchesAt(s, i) -> {
                val url = WEB.matchAt(s, i)!!.value.trimEnd('.', ',', ':', ';', '!', '?', '\'', '"', '*', '_', '~')
                    .let { if (it.endsWith(')') && '(' !in it) it.dropLast(1) else it }
                spans += Span(out.length, out.length + url.length, Mark.Link(url))
                out.append(url)
                i += url.length
            }
            else -> {
                out.append(c)
                i++
            }
        }
    }
}

private val WEB = Regex("https?://[\\x21-\\x7E]+")
private fun isWeb(url: String) = WEB.matches(url)
private fun Char.isAsciiWord() = this in 'a'..'z' || this in 'A'..'Z' || this in '0'..'9'
private fun unpad(code: String) =
    if (code.length > 2 && code.startsWith(' ') && code.endsWith(' ') && code.isNotBlank()) code.substring(1, code.length - 1) else code

internal fun run(s: String, at: Int): Int {
    var end = at
    while (end < s.length && s[end] == s[at]) end++
    return end - at
}

/** 从 [from] 起找正好 [length] 个连着的 [c]，没有是 -1 */
internal fun findRun(s: String, from: Int, c: Char, length: Int): Int {
    var i = from
    while (i < s.length) {
        if (s[i] != c) {
            i++
            continue
        }
        val run = run(s, i)
        if (run == length) return i
        i += run
    }
    return -1
}

private fun opens(s: String, at: Int, run: Int): Boolean {
    val next = s.getOrNull(at + run)
    if (next == null || next.isWhitespace()) return false
    return when (s[at]) {
        '~' -> run == 2
        '_' -> run <= 3 && s.getOrNull(at - 1)?.isLetterOrDigit() != true
        else -> run <= 3
    }
}

/** 和 [at] 处的符号配对的结尾：跳过行内代码和转义，中间套着的别的符号不管 */
private fun closer(s: String, at: Int, run: Int): Int {
    val c = s[at]
    var i = at + run
    while (i < s.length) {
        when (s[i]) {
            '\\' -> i += 2
            '`' -> {
                val ticks = run(s, i)
                val end = findRun(s, i + ticks, '`', ticks)
                i = (if (end < 0) i else end) + ticks
            }
            c -> {
                val here = run(s, i)
                val closes = here == run && !s[i - 1].isWhitespace() && (c != '_' || s.getOrNull(i + here)?.isLetterOrDigit() != true)
                if (closes) return i
                i += here
            }
            else -> i++
        }
    }
    return -1
}

/** `[文字](网址)`：文字、网址、整个写法后面的位置 */
private fun link(s: String, open: Int): Triple<String, String, Int>? {
    var depth = 0
    var i = open
    while (i < s.length) {
        when (s[i]) {
            '\\' -> i++
            '[' -> depth++
            ']' -> if (--depth == 0) break
        }
        i++
    }
    if (i >= s.length || s.getOrNull(i + 1) != '(') return null
    val end = parenEnd(s, i + 1)
    if (end < 0) return null
    return Triple(s.substring(open + 1, i), s.substring(i + 2, end).trim().substringBefore(' '), end + 1)
}

/** [at] 处是左括号：配对的右括号在哪，没有是 -1 */
internal fun parenEnd(s: String, at: Int): Int {
    var depth = 0
    var i = at
    while (i < s.length) {
        when (s[i]) {
            '\\' -> i++
            '(' -> depth++
            ')' -> if (--depth == 0) return i
        }
        i++
    }
    return -1
}

/** 只要字、不要符号，块和块之间空一格。列表里的预览用；[source] 可能是截断的，没有收尾的标记也去掉 */
fun plainText(source: String): String {
    fun words(blocks: List<Block>): String = blocks.joinToString(" ") { block ->
        when (block) {
            is Block.Paragraph -> block.text.text
            is Block.Heading -> block.text.text
            is Block.Items -> block.items.joinToString(" ") { words(it.blocks) }
            is Block.Quote -> words(block.blocks)
            is Block.Code -> block.text
            Block.Rule -> ""
        }
    }
    return words(parseMarkdown(source, live = true)).replace(PENDING, "")
}
