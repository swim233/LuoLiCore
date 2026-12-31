package dev.luoli.app.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.InputTransformation
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import dev.luoli.app.morph.Morph
import dev.luoli.app.ui.Glyph
import dev.luoli.app.ui.Icons
import dev.luoli.app.ui.Ink
import dev.luoli.app.ui.Knob
import dev.luoli.app.ui.Line
import dev.luoli.app.ui.Type
import dev.luoli.app.ui.face
import dev.luoli.app.ui.tap
import dev.luoli.data.Trouble
import kotlinx.coroutines.flow.first

/** 核心服务收的名称最多多少个字 */
private const val LONGEST = 30

/** 标记的地点：标记此刻的位置，改已有的。只写名称，不写在哪、现在在不在那里 */
@Composable
fun PlacesScreen(state: PlacesState, statusBar: Dp, bottomGap: Dp, slide: Morph) {
    LaunchedEffect(Unit) { state.opened() }
    val on by state.on.collectAsState()
    val all by state.all.collectAsState()
    Page("标记的地点", "places", statusBar, bottomGap, slide) {
        Group {
            if (on) Entry("标记当前位置", onClick = state::mark) { Glyph(Icons.plus, 20.dp, Ink.accentText) }
            else Entry("标记当前位置", modifier = Modifier.alpha(.45f).semantics(mergeDescendants = true) { disabled() }) { Line("须先开启位置上报", Type.second, Ink.second) }
        }
        val places = all
        when {
            !places.isNullOrEmpty() -> Group {
                places.forEachIndexed { at, place ->
                    if (at > 0) Rule()
                    Entry(place.name, onClick = { state.edit(place) }) { Glyph(Icons.chevron, 18.dp, Ink.third) }
                }
            }
            places != null -> Group { Entry("尚未标记地点", color = Ink.third) }
            // 手机上还没有存过
            state.unreached -> Group { Entry("无法连接核心服务", color = Ink.third) }
        }
    }
    val form = state.form ?: return
    if (form.removing) Ask(
        "删除「${form.place?.name}」？", "删除后不再判断进出此地点，已上报的位置保留不变。", "删除",
        onNo = { form.trouble = null; form.removing = false }, said = form.trouble?.let { said(it, "删除失败") }, busy = form.busy, onYes = state::remove,
    ) else Form(state, form)
}

private fun said(trouble: Trouble, other: String) = when (trouble) {
    Trouble.DUPLICATE -> "已有同名的地点"
    Trouble.FULL -> "标记的地点已达上限（100 个）"
    Trouble.OFFLINE -> "无法连接核心服务"
    Trouble.OTHER -> other
}

@Composable
private fun Form(state: PlacesState, form: PlaceForm) = Sheet("place", state::close) {
    Text(if (form.place == null) "标记当前位置" else "编辑地点", Modifier.semantics { heading() }, color = Ink.text, style = Type.title)
    Name(form.name, focus = form.place == null, onDone = state::save)
    val trouble = form.trouble
    Notice(
        when {
            trouble != null -> Said(said(trouble, "保存失败"), Ink.warn)
            form.place != null -> null
            form.finding -> Said("正在获取位置…", Ink.second)
            form.here == null -> Said("无法获取当前位置", Ink.warn, again = true)
            form.rough -> Said("位置精度较低，建议到窗边重新获取", Ink.warn, again = true)
            else -> null
        },
        onAgain = state::locate,
    )
    form.wifi.forEach { (name, on) -> Wifi(name, on) { form.use(name) } }
    if (form.wifi.isNotEmpty()) Text("多处同名或可随身携带的 Wi-Fi（如校园网、手机热点）请勿使用", Modifier.padding(top = 4.dp, end = 56.dp), color = Ink.third, style = Type.small)
    if (form.place != null) {
        Box(Modifier.padding(top = 18.dp)) { Rule(0.dp) }
        Box(
            Modifier.fillMaxWidth().height(56.dp).tap(enabled = !form.busy, pressed = Ink.selected, radius = 14.dp, inset = (-10).dp) { form.removing = true },
            Alignment.CenterStart,
        ) { Line("删除此地点", Type.body, Ink.warn) }
    }
    Row(Modifier.padding(top = if (form.place != null) 6.dp else 22.dp), Arrangement.spacedBy(10.dp)) {
        Choice("取消", onClick = state::close)
        Choice("保存", main = true, enabled = form.ready || form.busy, busy = form.busy, onClick = state::save)
    }
}

@Composable
private fun Name(name: TextFieldState, focus: Boolean, onDone: () -> Unit) {
    val here = remember { FocusRequester() }
    val window = LocalWindowInfo.current
    // 框是另一个窗口，它接上键盘以后再要光标，键盘才出得来
    if (focus) LaunchedEffect(Unit) {
        snapshotFlow { window.isWindowFocused }.first { it }
        here.requestFocus()
    }
    BasicTextField(
        name,
        Modifier.padding(top = 14.dp).fillMaxWidth().height(48.dp).face(Ink.control, 16.dp, Color.Transparent, Ink.lit).focusRequester(here).testTag("name")
            .semantics { contentDescription = "名称" },
        inputTransformation = InputTransformation { if (asCharSequence().let { Character.codePointCount(it, 0, it.length) } > LONGEST) revertAllChanges() },
        textStyle = Type.body.copy(color = Ink.text), cursorBrush = SolidColor(Ink.accentText), lineLimits = TextFieldLineLimits.SingleLine,
        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done), onKeyboardAction = { onDone() },
        decorator = { field ->
            Box(Modifier.padding(horizontal = 16.dp), Alignment.CenterStart) {
                if (name.text.isEmpty()) Line("名称", Type.body, Ink.third, Modifier.padding(start = 3.dp)) // 让开光标
                field()
            }
        },
    )
}

/** 名称放不下时只截名称 */
@Composable
private fun Wifi(name: String, on: Boolean, onChange: () -> Unit) =
    Row(
        Modifier.padding(top = 16.dp).fillMaxWidth().height(26.dp).tap("使用 Wi-Fi「$name」判断进出", pressed = Color.Transparent, floating = true, on = on, onClick = onChange),
        Arrangement.spacedBy(12.dp), Alignment.CenterVertically,
    ) {
        BoxWithConstraints(Modifier.weight(1f).clearAndSetSemantics {}) {
            val measurer = rememberTextMeasurer(0)
            // 量着截，不用三段拼：截短了的那一段会占满给它的宽，后面空出一块
            val text = remember(name, constraints.maxWidth, measurer) {
                val whole = name.codePoints().toArray()
                (whole.size downTo 0).asSequence().map { "使用 Wi-Fi「${String(whole, 0, it)}${if (it < whole.size) "…" else ""}」判断进出" }
                    .firstOrNull { measurer.measure(it, Type.body, softWrap = false).size.width <= constraints.maxWidth } ?: name
            }
            Line(text, Type.body, Ink.text)
        }
        Knob(on)
    }
