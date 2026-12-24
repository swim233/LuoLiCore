package dev.luoli.app.list

import dev.luoli.data.Conversation
import dev.luoli.data.Kind

/** 列表里显示哪些、按什么先后：先照分类和搜索的字挑，置顶的在最前，其余照数据给的先后（最后一条消息的时间） */
fun shownConversations(all: List<Conversation>, pinned: Set<String>, kind: Kind?, query: String): List<Conversation> {
    val word = query.trim()
    return all
        .filter { kind == null || it.kind == kind }
        .filter { word.isEmpty() || it.title.contains(word, ignoreCase = true) || it.preview?.text?.contains(word, ignoreCase = true) == true }
        .sortedByDescending { it.id in pinned }
}
