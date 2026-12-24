package dev.luoli.data

/** 登录的 cookie 存在哪。安卓那边用系统的密钥库加密。它等于登录本身，不要写进日志 */
interface CookieStore {
    suspend fun load(): String?

    /** null 是清掉 */
    suspend fun save(cookie: String?)
}
