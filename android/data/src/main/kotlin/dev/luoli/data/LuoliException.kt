package dev.luoli.data

/** Result 里的失败都是它。message 是能直接给人看的一句，不含地址、cookie、密码 */
class LuoliException(val reason: Reason, message: String, internal val status: Int = 0) : Exception(message) {
    enum class Reason {
        /** 没连上，或者连接在半路断了 */
        OFFLINE,
        /** 没有登录，或登录失效了 */
        SIGNED_OUT,
        /** 核心服务说了不行，message 是它的原话 */
        REFUSED,
        /** 核心服务出错，或者回了看不懂的 */
        FAILED,
    }
}
