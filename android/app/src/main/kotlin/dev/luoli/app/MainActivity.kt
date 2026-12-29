package dev.luoli.app

import android.content.Intent
import android.graphics.Color
import android.os.Bundle
import android.view.WindowInsets
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import dev.luoli.app.core.App
import dev.luoli.app.dev.stageOf
import dev.luoli.data.Wake

class MainActivity : ComponentActivity() {
    private var stage by mutableStateOf(Stage())
    private val app get() = application as App

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge(SystemBarStyle.dark(Color.TRANSPARENT), SystemBarStyle.dark(Color.TRANSPARENT))
        read(intent)
        setContent { LuoliApp(app.deps, stage) }
    }

    override fun onStart() {
        super.onStart()
        app.front(true)
    }

    override fun onResume() {
        super.onResume()
        // 不只是从后台回来：系统问权限的框盖在上面时没有到后台
        app.woken(Wake.OPEN)
    }

    override fun onStop() {
        super.onStop()
        app.front(false)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        read(intent)
    }

    private fun read(intent: Intent) {
        stage = stageOf(intent)
        // 窗口接上以后才藏得掉。
        if (stage.statusBar != null) window.decorView.post { window.insetsController?.hide(WindowInsets.Type.systemBars()) }
    }
}
