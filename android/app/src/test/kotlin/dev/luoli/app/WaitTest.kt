package dev.luoli.app

import dev.luoli.app.login.waitText
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.seconds
import org.junit.Assert.assertEquals
import org.junit.Test

class WaitTest {
    @Test fun `还要等多久：往上取整，不到 1 分钟写秒`() {
        val texts = listOf(900.seconds, 241.seconds, 240.seconds, 60.seconds, 59_200.milliseconds, 59.seconds, 300.milliseconds).map(::waitText)
        assertEquals(listOf("15 分钟", "5 分钟", "4 分钟", "1 分钟", "1 分钟", "59 秒", "1 秒"), texts)
    }
}
