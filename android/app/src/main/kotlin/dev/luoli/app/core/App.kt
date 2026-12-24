package dev.luoli.app.core

import android.app.Application
import android.net.ConnectivityManager
import dev.luoli.app.AppDeps
import dev.luoli.app.BuildConfig
import dev.luoli.data.ConnectedRepository
import dev.luoli.data.HttpLuoliRepository
import java.util.Base64
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob

/** 数据比界面活得长，放在这里 */
open class App : Application() {
    /** 界面要的东西。用例里换成假的 */
    open val deps: AppDeps by lazy {
        // 地址和根证书构建时从 local.properties 拼进来，没有配时为空
        val root = BuildConfig.CORE_ROOT.takeIf { it.isNotEmpty() }?.let(Base64.getDecoder()::decode)
        val core = if (BuildConfig.CORE_URL.isEmpty()) null
        else HttpLuoliRepository(BuildConfig.CORE_URL, KeystoreCookies(this), CoroutineScope(SupervisorJob() + Dispatchers.Default), root)
        AppDeps(core, Pictures(this, core), BuildConfig.CORE_URL.removePrefix("https://").removeSuffix("/"))
    }

    private val backstage by lazy {
        (deps.repo as? ConnectedRepository)?.let { Backstage(it, deps.pictures, getSystemService(ConnectivityManager::class.java), deps.uptime) }
    }

    /** 界面看得见、看不见了 */
    fun front(on: Boolean) {
        backstage?.front(on)
    }
}
