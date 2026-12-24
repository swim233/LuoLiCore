package dev.luoli.app.markdown

/*
 * 逐字输出时的排版，照面板的 stream-md.ts。每来几个字就按「还没写完」重新排一次的话，下一个字到了会变样：
 * 加粗闭合时符号突然消失，`-` 先当普通的字再变成列表，网址写到右括号时整段不见。
 * 办法是把已经到的文字先改一遍再拆块，让已经显示出来的不再变小、变回别的样子。只动最后一行：
 * - 行首还看不出是什么的符号（`-`、`1.`、`#`、`>`、一两个反引号……）先不显示，等后面的字定了再出现；
 * - 没写完的加粗、删除线、行内代码、链接，在行尾补上结尾的符号，一出现就是最终的样子；开头的符号后面还没有字的不显示；
 * - 代码块里最后一行只有一两个反引号的，可能是结尾，先不显示；
 * - 单个 `*`、`_` 的斜体不提前变（`*` 常当乘号）。到这一行结束都没闭合的，变回原样的文字。
 * 回复结束以后用原文，不再经过这里。
 */

/** 链接还没写完时代替网址的占位 */
internal const val PENDING = "luoli:pending"

private val FENCE_OPEN = Regex("^[ \\t]*(?:(?:>|[-+*]|\\d{1,9}[.)])[ \\t]+|>)*(`{3,}|~{3,})(.*)$")
private val FENCE_RUN = Regex("^[ \\t]*(?:>[ \\t]*)*(`+|~+)[ \\t]*$")
private val CONTAINERS = Regex("^(?:[ \\t]*(?:>[ \\t]?|[-+*][ \\t]+|\\d{1,9}[.)][ \\t]+))*")
private val UNDECIDED = Regex("^(?:[-+]|--|(?:[*_][ \\t]*)+|\\d{1,9}[.)]?|#{1,6}|>|`{1,2}|~{1,2})[ \\t]*$")
private val WRITTEN_RULE = Regex("^[ \\t]{0,3}-(?:[ \\t]*-){2,}[ \\t]*$")

private fun openFence(line: String): String? {
    val (mark, info) = (FENCE_OPEN.matchEntire(line) ?: return null).destructured
    return mark.takeUnless { mark[0] == '`' && '`' in info }
}

private fun fenceRun(line: String): String? = FENCE_RUN.matchEntire(line)?.groupValues?.get(1)

/** [text] 是到现在为止的文字，返回拿去拆块的文字 */
fun settleMarkdown(text: String): String {
    val head = text.substring(0, text.lastIndexOf('\n') + 1) // 含最后的换行
    val last = text.substring(head.length)
    val lines = if (head.isEmpty()) emptyList() else head.dropLast(1).split('\n')
    val without = head.dropLast(1)

    var fence: String? = null
    for (line in lines) {
        val open = fence
        fence = if (open == null) openFence(line) else open.takeUnless { fenceRun(line)?.let { it[0] == open[0] && it.length >= open.length } == true }
    }
    if (fence != null) {
        val run = fenceRun(last)
        return if (run != null && run[0] == fence[0] && run.length < fence.length) without else text
    }
    if (openFence(last) != null || last.isBlank() || WRITTEN_RULE.matches(last)) return text

    val fixed = fixInline(last)
    val rest = fixed.substring(CONTAINERS.find(fixed)!!.value.length).trimStart()
    return if (rest.isEmpty() || UNDECIDED.matches(rest)) without else head + fixed
}

private class Opener(val mark: String, val at: Int) {
    /** 链接里右方括号的位置，读到了才有 */
    var bracket = -1
}

private const val LINK = "["

internal fun fixInline(line: String): String {
    val open = ArrayDeque<Opener>()
    var cut = line.length // 这一行只留前这么多个字
    var code: Opener? = null
    var i = 0
    scan@ while (i < line.length) {
        val c = line[i]
        when (c) {
            '\\' -> i += 2
            '`' -> {
                val run = run(line, i)
                val end = findRun(line, i + run, '`', run)
                if (end < 0) {
                    code = Opener("`".repeat(run), i)
                    break@scan
                }
                i = end + run
            }
            '*', '~' -> {
                val run = run(line, i)
                val next = line.getOrNull(i + run)
                val mark = c.toString().repeat(run)
                if (run == 2 || run == 3 && c == '*') {
                    if (open.lastOrNull()?.mark == mark && !line[i - 1].isWhitespace()) {
                        open.removeLast()
                    } else if (next == null) {
                        cut = i // 行尾刚到的，后面还没有字
                        break@scan
                    } else if (!next.isWhitespace() && open.none { it.mark == mark }) {
                        open.addLast(Opener(mark, i))
                    }
                } else if (run == 1 && next == null) {
                    cut = i // 还分不清是一个还是两个
                    break@scan
                }
                i += run
            }
            '!' -> {
                if (i == line.lastIndex) {
                    cut = i // 可能是图片写法的前一半
                    break@scan
                }
                i++
            }
            '[' -> {
                if (open.none { it.mark == LINK }) open.addLast(Opener(LINK, i))
                i++
            }
            ']' -> {
                val top = open.lastOrNull()
                if (top?.mark == LINK) {
                    val end = if (line.getOrNull(i + 1) == '(') parenEnd(line, i + 1) else -1
                    if (i == line.lastIndex || line[i + 1] == '(' && end < 0) {
                        top.bracket = i
                        break@scan
                    }
                    open.removeLast()
                    if (end >= 0) i = end
                }
                i++
            }
            else -> i++
        }
    }
    if (code != null && line.substring(code.at + code.mark.length).isBlank()) {
        cut = code.at
        code = null
    }
    // 开头的符号后面还没有字：不显示，连同它外面同样没有字的。
    while (open.isNotEmpty()) {
        val top = open.last()
        if (top.bracket >= 0) cut = minOf(cut, top.bracket)
        val from = top.at + top.mark.length
        if (from < cut && line.substring(from, cut).isNotBlank()) break
        cut = minOf(cut, if (top.mark == LINK && top.at > 0 && line[top.at - 1] == '!') top.at - 1 else top.at)
        open.removeLast()
    }
    val tail = (code?.mark ?: "") + open.reversed().joinToString("") { if (it.mark == LINK) "]($PENDING)" else it.mark }
    val body = line.substring(0, cut)
    if (tail.isEmpty()) return body
    // 结尾的符号要紧贴最后一个字，空白放到它后面。
    val solid = body.trimEnd()
    return solid + tail + body.substring(solid.length)
}
