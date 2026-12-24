package dev.luoli.app.settings

import androidx.compose.animation.core.Animatable
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import dev.luoli.app.morph.Morph
import dev.luoli.app.morph.clamp
import dev.luoli.app.morph.morphGestures
import dev.luoli.app.ui.IconButton
import dev.luoli.app.ui.Icons
import dev.luoli.app.ui.Ink
import dev.luoli.app.ui.Line
import dev.luoli.app.ui.Springs
import dev.luoli.app.ui.control
import dev.luoli.app.ui.Type
import dev.luoli.app.ui.face
import dev.luoli.app.ui.tap

/** 设置。现在只有连的是哪里、版本号、退出登录 */
@Composable
fun SettingsScreen(address: String, version: String, statusBar: Dp, slide: Morph, onLogout: () -> Unit) {
    LaunchedEffect(slide) { slide.start() }
    var asking by remember { mutableStateOf(false) }
    // 从右边滑进来，往右拖、返回手势照样管着它走
    Column(
        Modifier.fillMaxSize().morphGestures(slide) { false }.graphicsLayer { translationX = size.width * (1f - clamp(slide.p)) }.background(Ink.page).padding(top = statusBar).testTag("settings")) {
        Row(Modifier.fillMaxWidth().height(56.dp).padding(horizontal = 6.dp), Arrangement.spacedBy(4.dp), Alignment.CenterVertically) {
            IconButton(Icons.back, "返回", onClick = slide::close)
            Line("设置", Type.page, Ink.text, Modifier.semantics { heading() })
        }
        Column(Modifier.padding(start = 16.dp, top = 12.dp, end = 16.dp), Arrangement.spacedBy(12.dp)) {
            Column(Modifier.fillMaxWidth().face(Ink.raised, 22.dp)) {
                Fact("核心服务", address)
                Rule()
                Fact("版本", version)
            }
            Box(
                Modifier.fillMaxWidth().height(56.dp).face(Ink.raised, 22.dp).tap(pressed = Ink.selected, radius = 22.dp, onClick = { asking = true }).padding(horizontal = 18.dp),
                Alignment.CenterStart,
            ) { Line("退出登录", Type.body, Ink.text) }
        }
    }
    if (asking) Ask("退出登录？", "尚未发送的内容会被清除，再次使用时须输入密码。", "退出登录", onNo = { asking = false }) {
        asking = false
        onLogout()
    }
}

/** 问一句再做。点外面、按返回都算取消 */
@Composable
private fun Ask(title: String, text: String, yes: String, onNo: () -> Unit, onYes: () -> Unit) {
    val density = LocalDensity.current // 另开的一个窗口里，字号的上限要重新给
    Dialog(onNo) {
        CompositionLocalProvider(LocalDensity provides density) {
            val shown = remember { Animatable(0f) }
            LaunchedEffect(Unit) { shown.animateTo(1f, Springs.soft(.01f)) }
            Column(
                Modifier.widthIn(max = 340.dp).fillMaxWidth().graphicsLayer {
                    alpha = clamp(shown.value)
                    scaleX = .94f + .06f * shown.value
                    scaleY = scaleX
                }.testTag("ask").face(Ink.raised, 26.dp).padding(start = 22.dp, top = 22.dp, end = 22.dp, bottom = 18.dp),
            ) {
                Text(title, Modifier.semantics { heading() }, color = Ink.text, style = Type.title)
                Text(text, Modifier.padding(top = 8.dp, bottom = 20.dp), color = Ink.second, style = Type.second)
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    for ((name, color, act) in listOf(Triple("取消", Ink.text, onNo), Triple(yes, Ink.warn, onYes))) Box(
                        Modifier.weight(1f).height(46.dp).control(23.dp).tap(pressed = Ink.selected, radius = 23.dp, onClick = act), Alignment.Center,
                    ) { Line(name, Type.body, color) }
                }
            }
        }
    }
}

@Composable
private fun Fact(name: String, value: String) =
    Row(Modifier.fillMaxWidth().height(56.dp).padding(horizontal = 18.dp), Arrangement.spacedBy(16.dp), Alignment.CenterVertically) {
        Line(name, Type.body, Ink.text)
        Line(value, Type.second, Ink.second, Modifier.weight(1f), TextAlign.End)
    }

@Composable
private fun Rule() = Box(Modifier.fillMaxWidth().height(1.dp).drawBehind { drawRect(Ink.line, Offset(18.dp.toPx(), 0f), Size(size.width - 36.dp.toPx(), size.height)) })
