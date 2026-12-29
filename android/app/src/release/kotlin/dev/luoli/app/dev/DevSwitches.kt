package dev.luoli.app.dev

import android.content.Context
import android.content.Intent
import dev.luoli.app.Stage
import kotlin.time.Duration
import kotlin.time.Duration.Companion.minutes

/** 正式版没有开关 */
@Suppress("UNUSED_PARAMETER")
fun stageOf(intent: Intent) = Stage()

@Suppress("UNUSED_PARAMETER")
fun minuteOf(context: Context): Duration = 1.minutes
