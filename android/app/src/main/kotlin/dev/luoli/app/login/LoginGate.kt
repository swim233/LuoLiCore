package dev.luoli.app.login

import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.clearText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.unit.Dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import dev.luoli.data.Link
import dev.luoli.data.LoginResult
import dev.luoli.data.LuoliRepository
import dev.luoli.data.Refusal
import kotlin.time.Duration
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** 被挡住了，到开机后的 [until] 为止不能登录 */
private data class Lock(val refused: LoginResult.Rejected, val until: Duration)

/**
 * 没有登录时：填密码、登录、说出错在哪。[repo] 为空是没有配置地址；[out] 为空是已经登录上了，正在离开。
 * 密码只在内存里，不跟着界面的状态存下去
 */
@Composable
fun LoginGate(repo: LuoliRepository?, out: Link.SignedOut?, uptime: () -> Duration, flight: Flight, height: Dp) {
    val scope = rememberCoroutineScope()
    val focus = LocalFocusManager.current
    val owner = LocalLifecycleOwner.current
    val password = remember { TextFieldState() }
    var busy by remember { mutableStateOf(false) }
    var hint by remember { mutableStateOf(if (out?.expired == true) Hint("登录已失效，请重新登录", alert = false) else null) }
    /** 核心服务还没设过密码时，写明原因的那一句 */
    var unset by remember { mutableStateOf<String?>(null) }
    var lock by remember { mutableStateOf<Lock?>(null) }
    var left by remember { mutableStateOf(Duration.ZERO) }

    // 每次回到前台都重新问一次：可能刚在服务器上设好
    if (repo != null) LaunchedEffect(repo, owner) {
        owner.repeatOnLifecycle(Lifecycle.State.STARTED) { repo.passwordSet()?.let { unset = if (it) null else UNSET } }
    }
    // 数字跟着走。每一秒照钟重新算，不靠数了多少次：在后台时这里是停着的
    LaunchedEffect(lock, owner) {
        val until = lock?.until ?: return@LaunchedEffect
        owner.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (lock != null) {
                left = until - uptime()
                if (left <= Duration.ZERO) lock = null else delay(1.seconds)
            }
        }
    }

    val density = LocalDensity.current
    val ime = WindowInsets.ime
    LoginScreen(
        password, hint = lock?.let { Hint(lockText(it.refused, left)) } ?: hint,
        blocked = if (repo == null) "尚未配置核心服务的地址" else unset, busy, star = busy && out != null, locked = lock != null, flight, height,
        keyboard = { ime.getBottom(density).toFloat() },
    ) {
        val written = password.text.toString()
        if (repo == null || out == null || busy || lock != null || written.isEmpty()) return@LoginScreen
        busy = true
        hint = null
        scope.launch {
            when (val result = repo.login(written)) {
                LoginResult.Ok -> return@launch focus.clearFocus() // 框就这么暗着退掉
                is LoginResult.Rejected -> {
                    val wait = result.retryAfter
                    when {
                        result.why == Refusal.UNSET -> unset = result.message
                        wait != null -> {
                            left = wait
                            lock = Lock(result, uptime() + wait)
                        }
                        else -> hint = Hint(result.message)
                    }
                    if (result.why == Refusal.WRONG) password.clearText()
                }
                is LoginResult.Unreachable -> hint = Hint(result.message)
            }
            busy = false
        }
    }
}

private const val UNSET = "尚未设置密码，请在服务器上运行 pnpm passwd"

/** 写着还要等多久的那一句。认不出的原因照核心服务的原话 */
private fun lockText(refused: LoginResult.Rejected, left: Duration) = when (refused.why) {
    Refusal.LOCKED -> "尝试次数过多，请在 ${waitText(left)}后再试"
    Refusal.PAUSED -> "密码登录已暂停，请在 ${waitText(left)}后再试"
    else -> refused.message
}

/** 还要等多久：不到 1 分钟写秒，往上取整 */
internal fun waitText(left: Duration): String {
    val seconds = (left.inWholeMilliseconds + 999) / 1000
    return if (seconds < 60) "${seconds.coerceAtLeast(1)} 秒" else "${(seconds + 59) / 60} 分钟"
}
