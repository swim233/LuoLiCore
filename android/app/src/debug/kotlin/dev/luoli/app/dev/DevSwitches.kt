package dev.luoli.app.dev

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import dev.luoli.app.Stage
import dev.luoli.app.core.App
import dev.luoli.data.Wake
import kotlin.time.Duration
import kotlin.time.Duration.Companion.milliseconds
import kotlinx.coroutines.runBlocking

/**
 * 开发版从外面拨的几样，截图、和样图逐帧对时用。这个文件只在调试版里，正式版的那一份什么都不认：
 * `adb shell am start -n dev.luoli.app/.MainActivity --es open <会话 id> --ef hold 0.4 --ei top 8`
 * - open：打开哪个会话；hold：换屏停在这个进度（0 到 1）；
 * - top：把状态栏的高当成这么多，并藏起系统的栏（样图里是 8）。
 */
fun stageOf(intent: Intent) = Stage(
    open = intent.getStringExtra("open"),
    hold = intent.getFloatExtra("hold", -1f).takeIf { it in 0f..1f },
    statusBar = intent.getIntExtra("top", -1).takeIf { it >= 0 },
)

/** 位置上报的一分钟当成多长 */
fun minuteOf(context: Context): Duration = switches(context).getInt("minute", 60_000).milliseconds

private fun switches(context: Context) = context.getSharedPreferences("dev", Context.MODE_PRIVATE)

/**
 * 拨位置上报的开关，结果写在广播的回应里：
 * `adb shell am broadcast -n dev.luoli.app/.dev.ReportSwitch --es do <on|off|clear|look> [--ei minute 1000]`
 * - minute：上报的一分钟当成多少毫秒。1000 是每 60 秒报一次
 */
class ReportSwitch : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val app = context.applicationContext as App
        val reporter = app.reporter ?: return setResultData("没有配置地址")
        intent.getIntExtra("minute", 0).takeIf { it > 0 }?.let { switches(app).edit().putInt("minute", it).commit() }
        val said = runBlocking {
            when (intent.getStringExtra("do")) {
                "on" -> reporter.turn(true)
                "off" -> reporter.turn(false)
                "clear" -> return@runBlocking reporter.clear().exceptionOrNull()?.message ?: "清空了"
                else -> reporter.look(Wake.OPEN)
            }
            if (reporter.on.value) "开着" else "关着"
        }
        setResultData(said)
    }
}
