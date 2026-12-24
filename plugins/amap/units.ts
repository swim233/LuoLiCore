// 距离、用时写成给她看的字

/** 不到 1 公里写米，再远写公里、一位小数 */
export function distanceText(meters: number): string {
  const rounded = Math.round(meters);
  return rounded < 1000 ? `${rounded} 米` : `${Number((meters / 1000).toFixed(1))} 公里`;
}

/** 写到分钟，不到 1 分钟的算 1 分钟 */
export function durationText(seconds: number): string {
  const minutes = Math.max(1, Math.round(seconds / 60));
  if (minutes < 60) return `${minutes} 分钟`;
  const rest = minutes % 60;
  return `${Math.floor(minutes / 60)} 小时${rest === 0 ? '' : ` ${rest} 分钟`}`;
}
