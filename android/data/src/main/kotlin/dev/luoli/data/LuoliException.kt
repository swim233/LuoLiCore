package dev.luoli.data

/** Result 里的失败都是它。message 是能直接给人看的一句，不含地址、cookie、密码 */
class LuoliException(
    val reason: Reason,
    message: String,
    internal val status: Int = 0,
    /** 没够着核心服务：没连上，或者回话的不是它（反向代理的 502）。别的都是它自己回了错 */
    val unreached: Boolean = reason == Reason.OFFLINE,
    /** 核心服务给的代号，说明是哪一种不行 */
    internal val code: String? = null,
) : Exception(message) {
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
