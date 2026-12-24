package dev.luoli.app.ui

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.addPathNodes
import androidx.compose.ui.unit.dp

/** 图标都是自己画的线条，24 的格子，线宽 1.75 */
object Icons {
    val back = icon("M15 5l-7 7 7 7")
    val more = icon("M5 12h.01M12 12h.01M19 12h.01", width = 2.6f)
    val settings = icon("M4 8h9M19 8h1M4 16h1M11 16h9" + ring(16f, 8f, 2.6f) + ring(8f, 16f, 2.6f))
    val search = icon(ring(11f, 11f, 6.5f) + "M16 16l4 4")
    val plus = icon("M12 5v14M5 12h14")
    val send = icon("M12 19V6M6.5 11.5L12 6l5.5 5.5")
    val picture = icon(
        "M7.5 5H16.500A3.500 3.500 0 0 1 20 8.500V15.500A3.500 3.500 0 0 1 16.500 19H7.500A3.500 3.500 0 0 1 4 15.500V8.500A3.500 3.500 0 0 1 7.500 5Z" +
            ring(9f, 10f, 1.3f) + "M5 17l4.500-4 3 2.500 3-3 4 3.500",
    )
    val chevron = icon("M9 6l6 6-6 6")
    val down = icon("M6 10l6 6 6-6")
    val file = icon("M7 4.500H13.500L18 9V18A1.500 1.500 0 0 1 16.500 19.500H7.500A1.500 1.500 0 0 1 6 18V6A1.500 1.500 0 0 1 7 4.500ZM13.500 4.500V9H18")
    val copy = icon("M10.500 8H16.500A2.500 2.500 0 0 1 19 10.500V16.500A2.500 2.500 0 0 1 16.500 19H10.500A2.500 2.500 0 0 1 8 16.500V10.500A2.500 2.500 0 0 1 10.500 8ZM5 15V7a2 2 0 0 1 2-2h8")
    val done = icon("M5 12.500l4.500 4.500L19 7.500")
    val pin = icon("M9 4h6l-1 6 3 3H7l3-3zM12 13v7")
    val place = icon("M12 21c4-4.500 6.500-7.800 6.500-11a6.500 6.500 0 0 0-13 0c0 3.200 2.500 6.500 6.500 11zM12 7.500v3.500M12 13.500h.01")
    val think = icon("M12 4c.6 4.700 3.300 7.400 8 8-4.700.6-7.400 3.300-8 8-.6-4.700-3.300-7.400-8-8 4.700-.6 7.400-3.300 8-8z")

    private const val MOON = "M26.42 22.64A35.84 35.84 0 1 1 -14.11 -30.04A33.60 33.60 0 0 0 26.42 22.64Z"
    private const val STAR = "M0-42C3-14 14-3 42 0C14 3 3 14 0 42C-3 14-14 3-42 0C-14-3-3-14 0-42Z"
    /** 面板的徽记：空闲是弯月，回复时是四角星 */
    val moon = glyph(MOON, 50f)
    val star = glyph(STAR, 50f)
    /** 当头像时四周留得多 */
    val moonFace = glyph(MOON, 88f)

    private fun ring(x: Float, y: Float, r: Float) = "M${x - r} ${y}a$r $r 0 1 0 ${2 * r} 0a$r $r 0 1 0 ${-2 * r} 0"

    private fun icon(path: String, width: Float = 1.75f) =
        ImageVector.Builder(defaultWidth = 24.dp, defaultHeight = 24.dp, viewportWidth = 24f, viewportHeight = 24f)
            .addPath(
                addPathNodes(path), stroke = SolidColor(Color.White), strokeLineWidth = width,
                strokeLineCap = StrokeCap.Round, strokeLineJoin = StrokeJoin.Round,
            ).build()

    private fun glyph(path: String, half: Float) =
        ImageVector.Builder(defaultWidth = 24.dp, defaultHeight = 24.dp, viewportWidth = 2 * half, viewportHeight = 2 * half)
            .addGroup(translationX = half, translationY = half)
            .addPath(addPathNodes(path), fill = SolidColor(Color.White))
            .clearGroup().build()
}
