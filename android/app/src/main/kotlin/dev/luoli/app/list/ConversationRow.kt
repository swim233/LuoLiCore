package dev.luoli.app.list

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import dev.luoli.app.ui.Avatar
import dev.luoli.app.ui.Dots
import dev.luoli.app.ui.Glyph
import dev.luoli.app.ui.Icons
import dev.luoli.app.ui.Ink
import dev.luoli.app.ui.Line
import dev.luoli.app.ui.NameLine
import dev.luoli.app.ui.Type
import dev.luoli.app.ui.face
import dev.luoli.app.ui.phaseText
import dev.luoli.app.ui.previewText
import dev.luoli.app.ui.rowDescription
import dev.luoli.app.ui.tap
import dev.luoli.data.Conversation
import dev.luoli.data.LiveReply
import dev.luoli.data.Phase

/** 一行要画的东西 */
data class RowContent(val conversation: Conversation, val live: LiveReply?, val pinned: Boolean, val time: String)

@Composable
fun ConversationRow(row: RowContent, style: RowStyle, onClick: () -> Unit, modifier: Modifier = Modifier) {
    val c = row.conversation
    Box(
        modifier.fillMaxWidth().padding(horizontal = style.inset).height(style.height)
            .then(if (style.fill == Color.Transparent) Modifier else Modifier.face(style.fill, style.radius))
            .tap(radius = style.radius, inset = style.pressInset, onClick = onClick)
            .clearAndSetSemantics {
                contentDescription = rowDescription(c, row.live)
                role = Role.Button
                onClick { onClick(); true }
            },
    ) {
        Avatar(
            c.title, c.avatarUrl, RowStyle.AvatarSize, Modifier.offset(style.avatarStart, RowStyle.AvatarTop),
            moon = row.pinned, style = Type.title.copy(fontSize = Type.title.fontSize * 1.125f),
        )
        val new = c.unread > 0
        NameLine(
            c.title, c.kind, if (new) Type.titleNew else Type.title, { if (new) Ink.text else Ink.textRead },
            Modifier.padding(start = style.textStart, top = RowStyle.TitleTop, end = style.end + RowStyle.TitleRoom).fillMaxWidth().height(24.dp),
        )
        RowRest(row, style)
    }
}

/** 一行里除了头像和名字以外的：预览、时间、未读数或置顶。换屏时窗里也画一份，很快淡掉 */
@Composable
fun RowRest(row: RowContent, style: RowStyle, modifier: Modifier = Modifier) {
    val c = row.conversation
    val new = c.unread > 0
    val busy = row.live != null && row.live.phase != Phase.FAILED
    Box(modifier.fillMaxWidth().height(style.height)) {
        Row(
            Modifier.padding(start = style.textStart, top = 36.dp, end = style.end + if (new) 52.dp else if (row.pinned) 32.dp else 4.dp).height(22.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            val color = if (busy) Ink.accentText else if (new) Ink.second else Ink.third
            Line(
                if (busy) phaseText(row.live) else previewText(c.preview, c.kind), Type.second, color,
                // 字号大时不裁，同 NameLine
                Modifier.weight(1f, fill = false).wrapContentHeight(unbounded = true),
            )
            if (busy) Dots(color, Modifier.padding(start = 5.dp))
        }
        val corner = Modifier.align(Alignment.TopEnd).padding(end = style.end)
        Line(row.time, Type.small.copy(lineHeight = Type.second.lineHeight), if (new) Ink.accentText else Ink.third, corner.padding(top = 12.dp))
        if (new) UnreadBadge(c.unread, corner.padding(top = 37.dp))
        else if (row.pinned) Glyph(Icons.pin, 16.dp, Color(0xFF565969), corner.padding(top = 39.dp))
    }
}

@Composable
fun UnreadBadge(count: Int, modifier: Modifier = Modifier) {
    Box(modifier.height(20.dp).widthIn(min = 20.dp).face(Ink.accent, 10.dp, lit = Color.Transparent, rim = Color.Transparent), Alignment.Center) {
        Text(
            if (count > 999) "999+" else "$count", Modifier.padding(horizontal = 6.dp),
            color = Color.White, style = Type.small.copy(fontWeight = Type.title.fontWeight), textAlign = TextAlign.Center, maxLines = 1,
        )
    }
}
