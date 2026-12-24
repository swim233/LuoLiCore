package dev.luoli.app.markdown

/* 代码着色：注释、字符串、关键字、数字四种，够看清结构就行，不按每种语言的语法来。纯函数。 */

enum class Tone { COMMENT, STRING, KEYWORD, NUMBER }
data class Toned(val start: Int, val end: Int, val tone: Tone)

private val HASH_COMMENTS = setOf("py", "python", "sh", "bash", "shell", "zsh", "yaml", "yml", "toml", "rb", "ruby", "ini", "conf", "dockerfile", "makefile")
private val DASH_COMMENTS = setOf("sql", "lua", "hs", "haskell")
private val PLAIN = setOf("", "text", "txt", "plain", "log", "md", "markdown", "diff")

private val KEYWORDS = (
    "abstract as async await break case catch class const continue crate def default defer del do elif else enum except export extends " +
        "false False finally fn for from fun func function go if impl implements import in interface internal is lambda let match mod mut new nil None not " +
        "null object of open or and override package pass private protected pub public raise return select sealed self static struct super suspend switch " +
        "this throw throws trait true True try type typeof union until use using val var void when where while with yield " +
        "then fi done echo local SELECT FROM WHERE INSERT INTO VALUES UPDATE SET DELETE CREATE TABLE JOIN LEFT ON GROUP ORDER BY LIMIT AND OR NOT NULL AS"
    ).split(' ').toSet()

private val WORDS = Regex("[A-Za-z_$][A-Za-z0-9_$]*|\\d[\\d_]*(?:\\.\\d+)?")

fun highlight(code: String, lang: String): List<Toned> {
    val name = lang.lowercase()
    if (name in PLAIN) return emptyList()
    val line = when (name) {
        in HASH_COMMENTS -> "#"
        in DASH_COMMENTS -> "--"
        else -> "//"
    }
    val block = line == "//"
    val out = ArrayList<Toned>()
    var i = 0
    while (i < code.length) {
        val c = code[i]
        val end: Int
        when {
            code.startsWith(line, i) && (line != "#" || i == 0 || code[i - 1].isWhitespace()) -> {
                end = code.indexOf('\n', i).let { if (it < 0) code.length else it }
                out += Toned(i, end, Tone.COMMENT)
            }
            block && code.startsWith("/*", i) -> {
                end = code.indexOf("*/", i + 2).let { if (it < 0) code.length else it + 2 }
                out += Toned(i, end, Tone.COMMENT)
            }
            c == '"' || c == '\'' || c == '`' -> {
                end = stringEnd(code, i)
                if (end > i + 1) out += Toned(i, end, Tone.STRING)
            }
            else -> {
                val word = WORDS.matchAt(code, i)
                end = i + (word?.value?.length ?: 1)
                if (word != null && c.isDigit()) out += Toned(i, end, Tone.NUMBER)
                else if (word != null && word.value in KEYWORDS) out += Toned(i, end, Tone.KEYWORD)
            }
        }
        i = end
    }
    return out
}

/** 字符串的结尾。除了反引号的，到行尾都没闭合就不算字符串（英文里的撇号、写到一半的） */
private fun stringEnd(code: String, at: Int): Int {
    var i = at + 1
    while (i < code.length) {
        when (code[i]) {
            '\\' -> i++
            '\n' -> if (code[at] != '`') return at + 1
            code[at] -> return i + 1
        }
        i++
    }
    return if (code[at] == '`') code.length else at + 1
}
