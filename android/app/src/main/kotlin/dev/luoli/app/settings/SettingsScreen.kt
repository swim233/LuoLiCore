package dev.luoli.app.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import dev.luoli.app.morph.Morph
import dev.luoli.app.ui.Glyph
import dev.luoli.app.ui.Icons
import dev.luoli.app.ui.Ink
import dev.luoli.app.ui.Line
import dev.luoli.app.ui.SwitchRow
import dev.luoli.app.ui.Type
import dev.luoli.app.ui.tap

/** 设置：位置上报、标记的地点、连的是哪里、版本号、退出登录 */
@Composable
fun SettingsScreen(
    address: String, version: String, report: ReportState?, statusBar: Dp, bottomGap: Dp, slide: Morph, onPlaces: () -> Unit, onLogout: () -> Unit, modifier: Modifier = Modifier,
) {
    var asking by remember { mutableStateOf(false) }
    Page("设置", "settings", statusBar, bottomGap, slide, modifier) {
        if (report != null) Group {
            val on by report.on.collectAsState()
            SwitchRow("位置上报", on, "未授予位置权限".takeIf { on && !report.has.location }, report::permit, report::toggle)
            Rule()
            Entry("标记的地点", onClick = onPlaces) { Glyph(Icons.chevron, 18.dp, Ink.third) }
            Rule()
            ClearRow(report.clearing, report::clear)
        }
        Group {
            Fact("核心服务", address)
            Rule()
            Fact("版本", version)
        }
        Group { Entry("退出登录", onClick = { asking = true }) }
    }
    if (asking) Ask("退出登录？", "尚未发送的内容会被清除，再次使用时须输入密码。", "退出登录", onNo = { asking = false }) {
        asking = false
        onLogout()
    }
    val no = { report?.answer(false) ?: Unit }
    val yes = { report?.answer(true) ?: Unit }
    when (report?.question) {
        Question.PERMIT -> Ask(
            "须始终允许访问位置信息", "请在系统设置中将位置权限设为「始终允许」，并开启「使用精确位置」，否则无法在后台上报。", "前往设置", no, Ink.text, onYes = yes,
        )
        Question.CLOSE -> Ask("关闭位置上报？", "关闭后不再上报新的位置，已上报的位置保留不变。", "关闭", no, onYes = yes)
        Question.CLEAR -> Ask(
            "清空位置记录？",
            "将删除手机上报的全部位置和全部历史位置，删除后无法恢复。标记的地点和上报间隔保留不变。聊天记录中已出现的位置，以及已有的备份，不会随之删除。",
            "清空", no, onYes = yes,
        )
        null -> {}
    }
}

/** 清空位置记录。清得怎么样写在右边，读屏软件跟着念 */
@Composable
private fun ClearRow(state: Clearing, onClick: () -> Unit) =
    Row(
        Modifier.fillMaxWidth().height(56.dp).tap(enabled = state != Clearing.BUSY, pressed = Ink.selected, onClick = onClick)
            .semantics { liveRegion = LiveRegionMode.Polite }.padding(horizontal = 18.dp),
        Arrangement.spacedBy(12.dp), Alignment.CenterVertically,
    ) {
        Line("清空位置记录", Type.body, Ink.text)
        val (said, color) = when (state) {
            Clearing.IDLE -> return@Row
            Clearing.BUSY -> "清空中…" to Ink.second
            Clearing.DONE -> "已清空" to Ink.second
            Clearing.UNREACHED -> "清空失败：无法连接核心服务" to Ink.warn
            Clearing.FAILED -> "清空失败" to Ink.warn
        }
        Line(said, Type.second, color, Modifier.weight(1f), TextAlign.End)
    }

@Composable
private fun Fact(name: String, value: String) =
    Row(Modifier.fillMaxWidth().height(56.dp).padding(horizontal = 18.dp), Arrangement.spacedBy(16.dp), Alignment.CenterVertically) {
        Line(name, Type.body, Ink.text)
        Line(value, Type.second, Ink.second, Modifier.weight(1f), TextAlign.End)
    }
