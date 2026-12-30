package dev.luoli.app.morph

import kotlin.math.hypot

/*
 * 换屏的几何：进度 → 每样东西在哪。进度 0 是列表里的那一行，1 是整屏的对话。
 * 对话始终按整屏排好、不动，外面有一扇窗：从那一行的框长成整屏。标题栏跟着窗的上边走，输入框跟着下边走，
 * 头像和名字从行里飞到标题栏。所有的数都是 dp，纯函数；每帧只拿它算位移、缩放、透明度和裁剪。
 */

/** 一行的框和里面几样东西的位置。x、y 是整屏里的，头像和名字的是左上角 */
data class RowBox(
    val left: Float,
    val top: Float,
    val right: Float,
    val bottom: Float,
    val avatarX: Float,
    val avatarY: Float,
    val titleX: Float,
    val titleY: Float,
    /** 行自己的底有多实：一行一行的平常是透明的，为 0 */
    val fill: Float = 0f,
    /** 列表里没有这一行（新对话）：窗在起点上淡入淡出，露出底下的搜索框 */
    val loose: Boolean = false,
)

/** 列表露得出来的一段：标题栏的底到搜索框的上边 */
data class Clearing(val top: Float, val bottom: Float)

/** [drift] 是那一行后来往下挪了多少（列表滚了、行换了位置），每帧现读 */
class Geometry(
    val width: Float, val height: Float, val statusBar: Float, private val row: RowBox,
    private val clearing: Clearing = Clearing(0f, height), private val drift: () -> Float = { 0f },
) {
    fun left(p: Float) = mix(row.left, 0f, clamp(p))
    fun top(p: Float) = mix(row.top + drift(), 0f, clamp(p))
    fun right(p: Float) = mix(row.right, width, clamp(p))
    fun bottom(p: Float) = mix(row.bottom + drift(), height, clamp(p))

    // 窗只在这一段里露出来，标题栏和搜索框就像盖在它上面：没有滚动时窗盖着它们多少，滚了也最多盖这么多。收回搜索框的不裁。
    fun seenTop(p: Float) = if (row.loose) 0f else minOf(mix(row.top, 0f, clamp(p)), shrunk(clearing.top, p))
    fun seenBottom(p: Float) = if (row.loose) height else maxOf(mix(row.bottom, height, clamp(p)), shrunk(clearing.bottom, p))
    private fun shrunk(y: Float, p: Float) = height / 2 + (y - height / 2) * listScale(p)

    fun windowAlpha(p: Float) = if (row.loose) clamp(clamp(p) / .1f) else 1f

    // 弹簧冲过头的那一下，头像和名字也跟着过去一点。
    fun avatarX(p: Float) = mix(row.avatarX, HEADER_AVATAR_X, held(p))
    fun avatarY(p: Float) = mix(row.avatarY + drift(), statusBar + 10f, held(p))
    fun avatarScale(p: Float) = mix(1f, HEADER_AVATAR_SCALE, held(p))
    fun titleX(p: Float) = mix(row.titleX, HEADER_TITLE_X, held(p))
    fun titleY(p: Float) = mix(row.titleY + drift(), statusBar + 8f, held(p))

    /** 冲过头的部分按头像挪了多少 dp 算，越往外越挪不动，到不了 [OVERSHOOT]：甩得再快也碰不到下面的预览和上面的状态栏 */
    private fun held(p: Float): Float {
        val over = p - clamp(p)
        if (over == 0f) return p
        val way = hypot(HEADER_AVATAR_X - row.avatarX, statusBar + 10f - row.avatarY - drift())
        return clamp(p) + over / hypot(1f, over * way / OVERSHOOT)
    }

    /** 行里剩下的几样（预览、时间、未读数）：跟着窗的上边走，很快淡掉 */
    fun restY(p: Float) = top(p) + 10f * clamp(p)
    fun restAlpha(p: Float) = clamp(1f - clamp(p) * 3.2f)

    /** 窗的底比平常的底亮一档，走到整屏时消失 */
    fun tint(p: Float) = clamp(p).let { maxOf(row.fill * (1f - it), minOf(1f, it * 6f) * (1f - it)) }
    fun edge(p: Float) = clamp(p).let { minOf(1f, row.fill * .4f + it * 8f) * minOf(1f, (1f - it) * 5f) }

    fun bodyY(p: Float) = top(p) + (1f - p) * 26f
    fun bodyAlpha(p: Float) = clamp((clamp(p) - .28f) / .45f)
    fun headerY(p: Float) = top(p)
    fun headerFill(p: Float) = clamp(clamp(p) / .24f)
    fun headerAlpha(p: Float) = clamp((clamp(p) - .35f) / .4f)
    /** 输入框相对平常位置的位移，向上为负 */
    fun footerY(p: Float) = bottom(p) - height
    fun footerAlpha(p: Float) = clamp((clamp(p) - .12f) / .4f)

    companion object {
        const val RADIUS = 24f
        const val HEADER_AVATAR_X = 56f
        const val HEADER_AVATAR_SCALE = .75f
        const val HEADER_TITLE_X = 102f
        const val OVERSHOOT = 6f

        /** 快收到底时从 0 到 1：窗和列表里的那一行一点点变得一样，接手时才不跳 */
        fun nearing(p: Float) = 1f - clamp(p / .08f)

        /** 后面的列表 */
        fun listScale(p: Float) = 1f - .06f * clamp(p)
        fun listAlpha(p: Float) = if (p >= 1f) 0f else 1f - .8f * clamp(p)
    }
}

/** 手指从 [from] 的进度开始往右拖了 [dx]（占屏宽的几成）以后的进度：拖过屏宽的 72% 就是全程 */
fun dragged(from: Float, dx: Float) = clamp(from - maxOf(0f, dx) / DRAG_SPAN)

/** 松手以后去哪头：走得够远，或者甩得够快就回列表。[velocity] 是进度每秒变多少，往列表去是负的 */
fun settlesClosed(p: Float, velocity: Float) = p < .62f || velocity < -1.6f

const val DRAG_SPAN = .72f

fun clamp(x: Float) = x.coerceIn(0f, 1f)
fun mix(a: Float, b: Float, k: Float) = a + (b - a) * k
