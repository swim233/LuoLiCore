package dev.luoli.app.list

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

/**
 * 列表里一行的样子。行怎么画、换屏从哪里长出来，都从这一个值取，换一种样子只换它。
 * 现在只有「一行一行」这一种。
 */
data class RowStyle(
    val height: Dp,
    /** 行和行之间 */
    val gap: Dp,
    /** 行的左右边离屏幕多远 */
    val inset: Dp,
    /** 按下时亮起的那块底：圆角，和离行边多远 */
    val radius: Dp,
    val pressInset: Dp,
    /** 平常的底，一行一行的没有 */
    val fill: Color,
    /** 以下离行的左边、右边 */
    val avatarStart: Dp,
    val textStart: Dp,
    val end: Dp,
) {
    val pitch get() = height + gap

    companion object {
        val Lines = RowStyle(
            height = 70.dp, gap = 0.dp, inset = 0.dp, radius = 18.dp, pressInset = 8.dp, fill = Color.Transparent,
            avatarStart = 20.dp, textStart = 80.dp, end = 20.dp,
        )

        // 行里几样东西的上边和大小，两种样子都一样。
        val AvatarTop = 11.dp
        val AvatarSize = 48.dp
        val TitleTop = 11.dp
        /** 名字右边给时间留的 */
        val TitleRoom = 66.dp
    }
}
