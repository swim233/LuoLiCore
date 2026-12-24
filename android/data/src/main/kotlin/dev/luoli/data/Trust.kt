package dev.luoli.data

import java.security.KeyStore
import java.security.cert.CertificateFactory
import javax.net.ssl.SSLContext
import javax.net.ssl.TrustManagerFactory
import javax.net.ssl.X509TrustManager
import okhttp3.OkHttpClient

/**
 * 只信这一张根证书签的，系统自带的一概不认。证书跟着 app 走，不装进系统；用它的连接只连核心服务，所以也只对那一个地址管用。
 * 地址对不对得上、过没过期照常查
 */
internal fun OkHttpClient.Builder.trustOnly(certificate: ByteArray) {
    val root = CertificateFactory.getInstance("X.509").generateCertificate(certificate.inputStream())
    val store = KeyStore.getInstance(KeyStore.getDefaultType()).apply {
        load(null)
        setCertificateEntry("root", root)
    }
    val trust = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm()).apply { init(store) }
        .trustManagers.firstNotNullOf { it as? X509TrustManager }
    val tls = SSLContext.getInstance("TLS").apply { init(null, arrayOf(trust), null) }
    sslSocketFactory(tls.socketFactory, trust)
}
