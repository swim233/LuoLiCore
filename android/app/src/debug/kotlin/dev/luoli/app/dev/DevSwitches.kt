package dev.luoli.app.dev

import android.content.Intent
import dev.luoli.app.Stage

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
