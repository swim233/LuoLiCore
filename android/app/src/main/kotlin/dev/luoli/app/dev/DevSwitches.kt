package dev.luoli.app.dev

import android.content.Intent
import dev.luoli.app.Stage
import dev.luoli.app.fake.FakeRepository
import kotlin.time.Duration
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * 开发版从外面拨的几样，截图、和样图逐帧对时用。只认调试版：
 * `adb shell am start -n dev.luoli.app/.MainActivity --es open ride --ef hold 0.4 --es warning 14:02 --ei top 8`
 * - open：打开哪个会话；hold：换屏停在这个进度（0 到 1）；
 * - warning：位置上报中断的提示条，写上次是几点；
 * - top：把状态栏的高当成这么多，并藏起系统的栏（样图里是 8）；
 * - quiet：不会自己来新消息；offline：连接中断；
 * - arrive：过 after 秒来几条新消息，如 `--es arrive market:40 --ei after 8`；带 `--ez fresh true` 时手上的历史整个换成最新的一批；
 * - link：过 after 秒断开或连上，`--es link off`、`--es link on --ei after 8`；
 * - slow：以后取最新的一批、取更早的都要这么多秒，如 `--ei slow 5`；-1 是一直取不到，0 是恢复。
 *
 * 再发一次 `am start` 时 app 会先停一下再恢复：没写 after 的消息正好落在停着的时候，算看不见时来的。要当着面来，写 `--ei after 1`。
 */
fun stageOf(intent: Intent) = Stage(
    open = intent.getStringExtra("open"),
    hold = intent.getFloatExtra("hold", -1f).takeIf { it in 0f..1f },
    warning = intent.getStringExtra("warning")?.let { "位置上报已中断，上次为 $it" },
    statusBar = intent.getIntExtra("top", -1).takeIf { it >= 0 },
)

/** 推一下假的核心服务：来消息、断开和连上、取得慢 */
fun FakeRepository.nudge(intent: Intent, scope: CoroutineScope) {
    if (intent.hasExtra("slow")) slow = intent.getIntExtra("slow", 0).let { if (it < 0) Duration.INFINITE else it.seconds }
    val news = intent.getStringExtra("arrive")?.split(':')
    val on = intent.getStringExtra("link")?.let { it == "on" }
    if (news == null && on == null) return
    scope.launch {
        delay(intent.getIntExtra("after", 0).seconds)
        on?.let(::connect)
        news?.let { (id, count) -> arrive(id, count.toInt(), intent.getBooleanExtra("fresh", false)) }
    }
}
