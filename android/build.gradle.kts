// AGP 9 自带 Kotlin 支持，:app 不用另外引 Kotlin 的插件；版本跟着这里的走。
plugins {
    alias(libs.plugins.android.application) apply false
    alias(libs.plugins.kotlin.compose) apply false
    alias(libs.plugins.kotlin.jvm) apply false
    alias(libs.plugins.kotlin.serialization) apply false
}

subprojects {
    // 网页版的测试报告带着 .js 文件，会被仓库根目录的 eslint 扫到；要看结果有 XML 那一份。
    tasks.withType<Test>().configureEach { reports.html.required = false }
}
