package dev.luoli.app

import dev.luoli.app.markdown.Block
import dev.luoli.app.markdown.Mark
import dev.luoli.app.markdown.Rich
import dev.luoli.app.markdown.Tone
import dev.luoli.app.markdown.highlight
import dev.luoli.app.markdown.isRule
import dev.luoli.app.markdown.parseInline
import dev.luoli.app.markdown.parseMarkdown
import dev.luoli.app.markdown.plainText
import dev.luoli.app.markdown.settleMarkdown
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class MarkdownTest {
    /** 块写成一行字，方便对：样式用尖括号标出来 */
    private fun show(blocks: List<Block>): String = blocks.joinToString(" | ") { b ->
        when (b) {
            is Block.Paragraph -> "p:" + show(b.text)
            is Block.Heading -> "h${b.level}:" + show(b.text)
            is Block.Items -> "list(" + b.items.joinToString("; ") { (it.marker ?: "•") + " " + show(it.blocks) } + ")"
            is Block.Quote -> "quote(" + show(b.blocks) + ")"
            is Block.Code -> "code[${b.lang}]:" + b.text.replace("\n", "⏎")
            Block.Rule -> "hr"
        }
    }

    private fun show(rich: Rich): String {
        val open = rich.spans.groupBy { it.start }
        val close = rich.spans.groupBy { it.end }
        return buildString {
            for (i in 0..rich.text.length) {
                close[i]?.forEach { _ -> append('>') }
                open[i]?.forEach { append(name(it.mark)).append('<') }
                rich.text.getOrNull(i)?.let(::append)
            }
        }.replace("\n", "⏎")
    }

    private fun name(mark: Mark) = when (mark) {
        Mark.Bold -> "b"
        Mark.Italic -> "i"
        Mark.Strike -> "s"
        Mark.Code -> "c"
        is Mark.Link -> "a(${mark.url})"
    }

    private fun check(expected: String, source: String) = assertEquals(expected, show(parseMarkdown(source)))
    private fun inline(expected: String, source: String) = assertEquals(expected, show(parseInline(source)))

    @Test fun `段落、标题、分隔线、引用`() {
        check("p:一⏎二 | p:三", "一\n二\n\n三")
        check("h2:标题 | p:正文", "## 标题\n正文")
        check("p:上面 | hr | p:下面", "上面\n---\n下面")
        check("quote(p:引⏎用) | p:外", "> 引\n> 用\n\n外")
        check("p:#不是标题", "#不是标题")
    }

    @Test fun `列表：编号接着数，隔了空行还是一个，能套、能带代码块`() {
        check("list(1. p:一; 2. p:二; 3. p:三)", "1. 一\n2. 二\n\n3. 三")
        check("list(4. p:四; 5. p:五)", "4. 四\n4. 五")
        check("p:有两样 | list(• p:甲; • p:乙⏎接着)", "有两样\n- 甲\n- 乙\n接着")
        check("list(• p:外 | list(• p:里); • p:外二)", "- 外\n  - 里\n- 外二")
        check("list(1. p:先跑 | code[sh]:ls; 2. p:再看)", "1. 先跑\n   ```sh\n   ls\n   ```\n2. 再看")
        check("p:一共⏎12. 5 元", "一共\n12. 5 元")
    }

    @Test fun `代码块原样留着，没写完的到头为止`() {
        check("code[ts]:a **b**⏎⏎  c | p:后", "```ts\na **b**\n\n  c\n```\n后")
        check("code[]:x", "```\nx")
        check("code[]:x", "```\nx\n")
        check("code[md]:```⏎x⏎```", "````md\n```\nx\n```\n````")
    }

    @Test fun `行内的样式`() {
        inline("b<注意：>请先备份", "**注意：**请先备份")
        inline("说b<「引号」>内容", "说**「引号」**内容")
        inline("用c<a*b>和i<斜>", "用`a*b`和*斜*")
        inline("b<i<重>>", "***重***")
        inline("b<外 i<里> 外>", "**外 *里* 外**")
        inline("22~28°C，s<划掉>", "22~28°C，~~划掉~~")
        inline("a**b 没闭合 `c", "a**b 没闭合 `c")
        inline("a * b * c", "a * b * c")
        inline("snake_case_name", "snake_case_name")
        inline("*星*", "\\*星\\*")
    }

    @Test fun `链接只认网页的`() {
        inline("见a(https://a.example/x_(y))<这里>。", "见[这里](https://a.example/x_(y))。")
        inline("[坏](javascript:alert)", "[坏](javascript:alert)")
        inline("a(https://a.example/b)<https://a.example/b>。", "https://a.example/b。")
        inline("[不是链接] 后面", "[不是链接] 后面")
    }

    @Test fun `没写完的先按写完的样子`() {
        fun live(source: String) = show(parseMarkdown(settleMarkdown(source)))
        assertEquals("p:能b<加粗>", live("能**加粗"))
        assertEquals("p:能b<加粗>", live("能**加粗*"))
        assertEquals("p:能", live("能**"))
        assertEquals("p:用c<cod>", live("用`cod"))
        assertEquals("p:看a(null)<文档>", live("看[文档](https://a.exam"))
        assertEquals("p:上", live("上\n\n-"))
        assertEquals("p:上", live("上\n\n1."))
        assertEquals("p:上 | list(1. p:一)", live("上\n\n1. 一"))
        assertEquals("p:上 | code[t]:", live("上\n```t"))
        assertEquals("code[]:x", live("```\nx\n``"))
        // 换了行还没闭合，就是普通的字。
        assertEquals("p:a**b⏎c", live("a**b\nc"))
    }

    /** 逐字输出不闪：每多一个字，已经显示的字一个不少、不变样，块只在末尾长出新的 */
    @Test fun `一个字一个字地来，已经显示的不变回去`() {
        val samples = listOf(
            "能，但要快：**17:00 停止入场**，走过去大约八分钟。\n\n1. 走北侧的台阶，南侧在修。\n2. 塔顶风大，**帽子**先收好。\n\n好。",
            "写好了，默认试三次。\n\n```ts\n// 出错时等一会儿\nexport function f() {\n  return `a${'$'}{1}`;\n}\n```\n\n- 只有抛错才会重试，`null` 不算。\n- 原样抛出，见[说明](https://a.example/x)。\n\n完",
            "# 标题\n正文 ~~删掉~~ 和 ***都要***。\n> 引用一句\n\n---\n\n- 外\n  - 里 `x`\n- 外二",
        )
        for (full in samples) {
            var before = emptyList<Pair<String, String>>()
            for (n in 1..full.length) {
                val now = flat(parseMarkdown(settleMarkdown(full.take(n))))
                val at = "「${full.take(n).takeLast(12)}」"
                assertTrue("$at 少了一块：$before → $now", now.size >= before.size)
                before.forEachIndexed { i, (kind, text) ->
                    assertEquals("$at 第 $i 块换了种类", kind, now[i].first)
                    if (i < before.lastIndex) assertEquals("$at 前面的块变了", text, now[i].second)
                    else assertTrue("$at 显示过的字变了：$text → ${now[i].second}", now[i].second.startsWith(text))
                }
                before = now
            }
            assertEquals("写完时和原文排出来的一样", flat(parseMarkdown(full)), before)
        }
    }

    @Test fun `套得太深、一行很长都不出错，照原文显示`() {
        val raw = { s: String -> listOf(Block.Paragraph(Rich(s))) }
        fun nested(mark: String, depth: Int) = mark.repeat(depth) + "字"
        assertEquals("五百个「- 」是一条分隔线", listOf(Block.Rule), parseMarkdown("- ".repeat(500)))
        for (s in listOf(nested("- ", 500), nested("> ", 500), nested(">", 5000), nested("- ", 11))) assertEquals(raw(s), parseMarkdown(s))
        assertTrue("平常的几层照画", parseMarkdown(nested("- ", 6)).single() is Block.Items)
        // 逐字时、列表的预览里走的是同一个入口。
        for (s in listOf("- ".repeat(5000), nested("> ", 5000), "*_".repeat(5000), "[".repeat(5000), "`".repeat(5000), "**a ".repeat(3000))) {
            parseMarkdown(s)
            parseMarkdown(s, live = true)
            plainText(s)
        }
    }

    @Test fun `分隔线`() {
        for (s in listOf("---", "* * *", "  ___", "- - -  ", "-\t-\t-")) assertTrue(s, isRule(s))
        for (s in listOf("--", "-*-", "    ---", "--- a", "", "   ")) assertFalse(s, isRule(s))
    }

    /** 摊平成（种类，带样式的字）。样式的结尾符号去掉：还在长的那段，结尾总在最后 */
    private fun flat(blocks: List<Block>, depth: Int = 0): List<Pair<String, String>> = blocks.flatMap { b ->
        when (b) {
            is Block.Items -> b.items.flatMap { item -> listOf("$depth${item.marker ?: "•"}" to "") + flat(item.blocks, depth + 1) }
            is Block.Quote -> listOf("$depth>" to "") + flat(b.blocks, depth + 1)
            is Block.Code -> listOf("${depth}code" to b.text)
            is Block.Paragraph -> listOf("${depth}p" to styled(b.text))
            is Block.Heading -> listOf("${depth}h${b.level}" to styled(b.text))
            Block.Rule -> listOf("${depth}hr" to "")
        }
    }

    /** 每个字后面带上它的样式，网址不算（写到右括号时才知道） */
    private fun styled(rich: Rich) = rich.text.withIndex().joinToString("") { (i, c) ->
        c + rich.spans.filter { i in it.start until it.end }.joinToString("") { name(it.mark).take(1) }
    }

    @Test fun `代码着色`() {
        fun tones(code: String, lang: String) = highlight(code, lang).map { code.substring(it.start, it.end) to it.tone }
        assertEquals(
            listOf("const" to Tone.KEYWORD, "'b // c'" to Tone.STRING, "500" to Tone.NUMBER, "// 注" to Tone.COMMENT),
            tones("const a1 = 'b // c' + 500; // 注", "ts"),
        )
        assertEquals(listOf("# 注" to Tone.COMMENT, "echo" to Tone.KEYWORD), tones("# 注\necho a#b", "sh"))
        assertEquals(emptyList<Any>(), tones("don't stop", "text"))
        assertEquals(emptyList<Any>(), tones("it's fine", "ts"))
    }
}
