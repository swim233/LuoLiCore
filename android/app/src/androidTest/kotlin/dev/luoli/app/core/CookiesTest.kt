package dev.luoli.app.core

import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.security.KeyStore
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** 用真的系统密钥库 */
class CookiesTest {
    private val context = InstrumentationRegistry.getInstrumentation().targetContext
    private val name = "login-test"
    private val file = File(context.noBackupFilesDir, name)
    private fun cookies() = KeystoreCookies(context, name)
    private val keys = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    @After fun clean() {
        file.delete()
        keys.deleteEntry(name)
    }

    @Test fun 存了再读出来_文件里没有原文_去掉以后就没有了() = runBlocking {
        assertNull(cookies().load())
        cookies().save("session=SECRET")
        assertEquals("session=SECRET", cookies().load())
        assertTrue(!String(file.readBytes(), Charsets.ISO_8859_1).contains("SECRET"))
        cookies().save("session=OTHER")
        assertEquals("session=OTHER", cookies().load())
        cookies().save(null)
        assertNull(cookies().load())
        assertTrue(!file.exists())
    }

    @Test fun 文件坏了_密钥没了_当成没有登录_还能重新存() = runBlocking {
        cookies().save("session=SECRET")
        val whole = file.readBytes()
        file.writeBytes(whole.copyOf().also { it[it.size - 1] = (it.last() + 1).toByte() })
        assertNull(cookies().load())
        file.writeBytes(byteArrayOf(1, 2, 3))
        assertNull(cookies().load())
        file.writeBytes(whole)
        keys.deleteEntry(name)
        assertNull(cookies().load())
        cookies().save("session=NEW")
        assertEquals("session=NEW", cookies().load())
    }
}
