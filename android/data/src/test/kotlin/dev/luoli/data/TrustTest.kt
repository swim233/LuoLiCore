package dev.luoli.data

import java.io.File
import java.security.KeyStore
import javax.net.ssl.KeyManagerFactory
import javax.net.ssl.SSLContext
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/** 只信给的那一张根证书。证书用 JDK 自带的 keytool 现做 */
class TrustTest {
    @get:Rule val folder = TemporaryFolder()

    private fun keytool(vararg args: String): ByteArray {
        val run = ProcessBuilder(File(System.getProperty("java.home"), "bin/keytool").path, *args, "-storepass", "changeit")
            .redirectError(ProcessBuilder.Redirect.DISCARD).start()
        run.outputStream.close()
        return run.inputStream.readBytes().also { check(run.waitFor() == 0) { args.joinToString(" ") } }
    }

    private fun store(name: String) = File(folder.root, "$name.p12").path

    /** 一张自己签自己的根证书 */
    private fun root(name: String): ByteArray {
        keytool("-genkeypair", "-keystore", store(name), "-alias", "root", "-keyalg", "EC", "-dname", "CN=$name", "-ext", "bc:c", "-validity", "30")
        return keytool("-exportcert", "-rfc", "-keystore", store(name), "-alias", "root")
    }

    /** [by] 签的、给 [address] 用的一张，装进核心服务要用的样子 */
    private fun server(by: String, address: String, start: String = "-1d"): SSLContext {
        val name = "server-$by-$address-$start"
        keytool("-genkeypair", "-keystore", store(name), "-alias", "key", "-keyalg", "EC", "-dname", "CN=server")
        val request = File(folder.root, "$name.csr").apply { writeBytes(keytool("-certreq", "-keystore", store(name), "-alias", "key")) }
        val signed = File(folder.root, "$name.crt").apply {
            writeBytes(
                keytool(
                    "-gencert", "-rfc", "-infile", request.path, "-keystore", store(by), "-alias", "root",
                    "-ext", "san=ip:$address", "-startdate", start, "-validity", "3",
                ),
            )
        }
        val top = File(folder.root, "$name-root.crt").apply { writeBytes(keytool("-exportcert", "-rfc", "-keystore", store(by), "-alias", "root")) }
        keytool("-importcert", "-noprompt", "-keystore", store(name), "-alias", "root", "-file", top.path)
        keytool("-importcert", "-noprompt", "-keystore", store(name), "-alias", "key", "-file", signed.path)
        val keys = KeyStore.getInstance("PKCS12").apply { File(store(name)).inputStream().use { load(it, "changeit".toCharArray()) } }
        val managers = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm()).apply { init(keys, "changeit".toCharArray()) }
        return SSLContext.getInstance("TLS").apply { init(managers.keyManagers, null, null) }
    }

    @Test
    fun `只信给的那一张：别的根证书、过期的、别的地址的、没给时，都连不上`() {
        val ours = root("ours")
        val other = root("other")
        fun login(tls: SSLContext, trusted: ByteArray?): LoginResult {
            val core = FakeCore()
            core.web.useHttps(tls.socketFactory)
            core.web.start(java.net.InetAddress.getByName("127.0.0.1"), 0)
            val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
            return try {
                val repo = HttpLuoliRepository("https://127.0.0.1:${core.web.port}/", MemoryCookies(), scope, trusted)
                runBlocking { kotlinx.coroutines.withTimeout(10.seconds) { repo.login(FakeCore.PASSWORD) } }
            } finally {
                scope.cancel()
                core.close()
            }
        }
        val right = server("ours", "127.0.0.1")
        val no = LoginResult.Unreachable("无法连接核心服务")
        assertEquals(LoginResult.Ok, login(right, ours))
        assertEquals(no, login(right, other))
        assertEquals(no, login(right, null))
        assertEquals(no, login(server("other", "127.0.0.1"), ours))
        assertEquals(no, login(server("ours", "127.0.0.1", start = "-10d"), ours))
        assertEquals(no, login(server("ours", "127.0.0.2"), ours))
    }
}
