import java.io.StringReader
import java.util.Base64
import java.util.Properties

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
}

// 核心服务的地址和它的根证书不进仓库，写在 android/local.properties 里：
//   luoli.url        正式的地址，要 https
//   luoli.ca         根证书的文件（PEM、DER 都行），相对 android/。地址用的是公开的证书时不用写
//   luoli.debug.url、luoli.debug.ca   只给调试版，模拟器连测试服务用；没写时和正式的一样
// 都没写也能构建，打开后写明没有配置。
val local = Properties().apply {
    providers.fileContents(rootProject.layout.projectDirectory.file("local.properties")).asText.orNull?.let { load(StringReader(it)) }
}

fun com.android.build.api.dsl.VariantDimension.core(prefix: String) {
    val url = local.getProperty("$prefix.url").orEmpty().trim()
    require(url.isEmpty() || url.startsWith("https://")) { "local.properties 的 $prefix.url 要以 https:// 开头" }
    val root = local.getProperty("$prefix.ca")?.trim()?.takeIf { url.isNotEmpty() && it.isNotEmpty() }?.let {
        requireNotNull(providers.fileContents(rootProject.layout.projectDirectory.file(it)).asBytes.orNull) { "找不到 local.properties 的 $prefix.ca 写的文件" }
    }
    buildConfigField("String", "CORE_URL", "\"${if (url.isEmpty() || url.endsWith("/")) url else "$url/"}\"")
    buildConfigField("String", "CORE_ROOT", "\"${root?.let(Base64.getEncoder()::encodeToString).orEmpty()}\"")
}

android {
    namespace = "dev.luoli.app"
    compileSdk = 37

    defaultConfig {
        applicationId = "dev.luoli.app"
        minSdk = 36
        targetSdk = 37
        versionCode = 3
        versionName = "0.3"
        testInstrumentationRunner = "dev.luoli.app.fake.FakeRunner"
    }

    // 根目录里那句对这里不管用：安卓插件会再打开，得在它自己的入口上关。
    testOptions.unitTests.all { it.reports.html.required = false }
    buildFeatures {
        compose = true
        buildConfig = true // 核心服务的地址和根证书
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_21
        targetCompatibility = JavaVersion.VERSION_21
    }

    buildTypes {
        // 只在这台电脑上装，用本机的调试签名就够。
        debug { core(if (local.getProperty("luoli.debug.url").isNullOrBlank()) "luoli" else "luoli.debug") }
        release {
            core("luoli")
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName("debug")
        }
    }

    // 只在这台电脑上构建，不上架，跳过发布前的 lint。
    lint { checkReleaseBuilds = false }
}

dependencies {
    implementation(project(":data"))
    implementation(platform(libs.compose.bom))
    implementation(libs.compose.material3)
    implementation(libs.activity.compose)
    implementation(libs.coroutines.android)
    implementation(libs.coil.compose)
    implementation(libs.play.services.location)

    testImplementation(libs.junit)
    testImplementation(libs.coroutines.test)

    androidTestImplementation(platform(libs.compose.bom))
    androidTestImplementation(libs.compose.ui.test.junit4)
    androidTestImplementation(libs.espresso.core)
    debugImplementation(platform(libs.compose.bom))
    debugImplementation(libs.compose.ui.test.manifest)
}
