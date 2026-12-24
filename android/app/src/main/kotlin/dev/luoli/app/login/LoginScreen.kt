package dev.luoli.app.login

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.background
import androidx.compose.foundation.text.BasicSecureTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.autofill.ContentType
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.contentType
import androidx.compose.ui.semantics.editableText
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import dev.luoli.app.morph.clamp
import dev.luoli.app.ui.Dots
import dev.luoli.app.ui.Glyph
import dev.luoli.app.ui.HER
import dev.luoli.app.ui.HerMark
import dev.luoli.app.ui.Icons
import dev.luoli.app.ui.Ink
import dev.luoli.app.ui.Line
import dev.luoli.app.ui.Springs
import dev.luoli.app.ui.Type
import dev.luoli.app.ui.control
import dev.luoli.app.ui.tap

/** 登录页上的一句话。[alert] 是出错；登录失效这类只是交代一声 */
data class Hint(val text: String, val alert: Boolean = true)

/**
 * 登录页：只有密码。[blocked] 是没有什么可填的时候（没有配地址、没设过密码），只写这一句。[locked] 时还不能登录。
 * 从上往下的位置是定死的，键盘升起来也不挪；屏幕太矮、会被盖住时才往上推。
 */
@Composable
fun LoginScreen(
    password: TextFieldState,
    hint: Hint?,
    blocked: String?,
    busy: Boolean,
    /** 正在登录，月牙换成四角星 */
    star: Boolean,
    locked: Boolean,
    flight: Flight,
    height: Dp,
    keyboard: () -> Float,
    onLogin: () -> Unit,
) {
    val top = height * .27f
    val shown = remember { Animatable(0f) }
    LaunchedEffect(Unit) { shown.animateTo(1f, tween(220)) }
    // 登录成功时：底慢慢退掉，框和字先没，只剩月牙和名字在飞
    val rest = Modifier.graphicsLayer { alpha = clamp(1f - flight.p * 3f) }
    Box(Modifier.fillMaxSize().testTag("login")) {
        Box(Modifier.fillMaxSize().graphicsLayer { alpha = clamp(1f - flight.p * 1.25f) }.background(Ink.page))
        Column(
            Modifier.align(Alignment.TopCenter).graphicsLayer {
                val bottom = (top + 236.dp).toPx()
                translationY = -(bottom - (height.toPx() - keyboard())).coerceAtLeast(0f)
                alpha = shown.value
            }.offset(y = top).padding(horizontal = 28.dp).widthIn(max = 400.dp).fillMaxWidth(),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Box(Modifier.size(56.dp).leaving(flight, flight.mark)) { HerMark(star, 56.dp) }
            Text(HER, Modifier.padding(top = 14.dp, bottom = 34.dp).leaving(flight, flight.name), color = Ink.text, style = Type.page)
            if (blocked != null) Text(blocked, rest, color = Ink.second, style = Type.second, textAlign = TextAlign.Center)
            else {
                Password(password, busy, locked, onLogin, rest)
                Box(rest.fillMaxWidth().padding(top = 14.dp).heightIn(min = 44.dp), Alignment.TopCenter) {
                    if (hint != null) Text(hint.text, color = if (hint.alert) Ink.warn else Ink.second, style = Type.second, textAlign = TextAlign.Center)
                }
            }
        }
    }
}

@Composable
private fun Password(password: TextFieldState, busy: Boolean, locked: Boolean, onLogin: () -> Unit, modifier: Modifier) {
    val written = password.text.isNotEmpty()
    val able = written && !locked
    Row(modifier.fillMaxWidth().control().padding(4.dp), verticalAlignment = Alignment.CenterVertically) {
        BasicSecureTextField(
            password,
            Modifier.weight(1f).height(44.dp).testTag("password").semantics {
                contentDescription = "密码"
                contentType = ContentType.Password
                // 系统给无障碍服务的是原文，换成圆点
                editableText = AnnotatedString("•".repeat(password.text.length))
            },
            enabled = !busy,
            textStyle = Type.body.copy(color = if (busy) Ink.third else Ink.text), cursorBrush = SolidColor(Ink.accentText),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, imeAction = ImeAction.Go),
            onKeyboardAction = { if (password.text.isNotEmpty()) onLogin() },
            decorator = { field ->
                Box(Modifier.padding(horizontal = 18.dp), Alignment.CenterStart) {
                    if (!written) Line("密码", Type.body, Ink.third)
                    field()
                }
            },
        )
        val on = remember { Animatable(if (able) 1f else 0f) }
        LaunchedEffect(able) { on.animateTo(if (able) 1f else 0f, Springs.pop(.01f)) }
        Box(
            Modifier.size(44.dp).tap("登录", enabled = able && !busy, pressed = Color.Transparent, onClick = onLogin).drawBehind {
                val k = on.value.coerceIn(0f, 1.2f)
                drawCircle(if (busy) Ink.selected else Ink.accent, 19.dp.toPx() * (.6f + .4f * k), alpha = k.coerceAtMost(1f))
            },
            Alignment.Center,
        ) {
            if (busy) Dots(Ink.accentText) else Glyph(Icons.forward, 22.dp, lerp(Ink.third, Color.White, on.value.coerceIn(0f, 1f)))
        }
    }
}
