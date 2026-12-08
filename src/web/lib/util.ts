/* 面板自己的时间说法（带中文措辞：刚刚、几分钟前、上次回复在……）。消息、列表里的时刻写法是库的（@luoli/ui/controls 的 formatTime、formatTimeAt）；通用的小工具（随机、哈希……）在 @luoli/ui/util */
export function relTime(ms: number, now = Date.now()) {
  const s = (now - ms) / 1000;
  if (s < 50) return '刚刚';
  if (s < 3600) return Math.max(1, Math.round(s / 60)) + ' 分钟前';
  if (s < 86400) return Math.round(s / 3600) + ' 小时前';
  return Math.round(s / 86400) + ' 天前';
}
/** 上次回复的说法：1 分钟内「刚刚回复过」，其余「上次回复在 X 前」 */
export const recentReply = (ms: number, now = Date.now()) => now - ms < 60e3;
export const lastReplyText = (ms: number, now = Date.now()) =>
  recentReply(ms, now) ? '刚刚回复过' : '上次回复在 ' + relTime(ms, now);
