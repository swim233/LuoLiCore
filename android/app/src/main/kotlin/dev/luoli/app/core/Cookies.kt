package dev.luoli.app.core

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import dev.luoli.data.CookieStore
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * 登录的 cookie，加密以后存在 app 自己的目录里。密钥在系统的密钥库里，拿不出来；放的是不进备份的那个目录。
 * 密钥没了、文件坏了，解不开的都当成没有登录
 */
class KeystoreCookies(context: Context, private val name: String = "login") : CookieStore {
    private val file = AtomicFile(File(context.noBackupFilesDir, name))
    private val keys by lazy { KeyStore.getInstance(STORE).apply { load(null) } }

    override suspend fun load(): String? = withContext(Dispatchers.IO) {
        try {
            val stored = file.readFully()
            val key = keys.getKey(name, null) as SecretKey
            val cipher = Cipher.getInstance(CIPHER).apply { init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, stored, 0, IV)) }
            cipher.doFinal(stored, IV, stored.size - IV).decodeToString()
        } catch (_: Exception) {
            null
        }
    }

    override suspend fun save(cookie: String?) = withContext(Dispatchers.IO) {
        if (cookie == null) return@withContext file.delete()
        // 旧的密钥要是用不了了（系统更新、换过锁屏后偶尔会有），换一把再来
        val sealed = try {
            seal(cookie)
        } catch (_: Exception) {
            keys.deleteEntry(name)
            seal(cookie)
        }
        val out = file.startWrite()
        try {
            out.write(sealed)
            file.finishWrite(out)
        } catch (e: Exception) {
            file.failWrite(out)
            throw e
        }
    }

    /** 开头是随机的 12 个字节，后面是密文 */
    private fun seal(cookie: String): ByteArray {
        val cipher = Cipher.getInstance(CIPHER).apply { init(Cipher.ENCRYPT_MODE, keys.getKey(name, null) as SecretKey? ?: newKey()) }
        return cipher.iv + cipher.doFinal(cookie.encodeToByteArray())
    }

    private fun newKey(): SecretKey = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, STORE).run {
        init(
            KeyGenParameterSpec.Builder(name, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build(),
        )
        generateKey()
    }

    private companion object {
        const val STORE = "AndroidKeyStore"
        const val CIPHER = "AES/GCM/NoPadding"
        const val IV = 12
    }
}
