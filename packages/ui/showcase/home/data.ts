/* 首页上演示用的假数据：三组问答、数字滚动的几个数、下拉选择里的假模型名 */

/** 小明的三句问话 */
export const ASKS: readonly string[] = [
  'nori 明早会下雨吗',
  'nori 周报写到哪了',
  'nori 现在有天气预警吗',
];

/** 洛璃对应的三段回复（Markdown） */
export const REPLIES: readonly string[] = [
  '明早 **7 点前后**有小雨，出门带伞。\n\n- 上午：小雨，12°\n- 下午：转多云，16°',
  '还差「本周数据」一节。前面的讨论我都记着，要不要先列个提纲？',
  '刚查过，目前**没有生效的预警**。有新的我会在群里说一声。',
];

/** 「数字滚动与能量槽」那一格里轮流出现的数 */
export const FIGURES: readonly number[] = [1284, 5021, 318, 2760, 4410];
/** 能量槽满格对应的数 */
export const FIGURE_MAX = 6000;

export const MODELS = [
  { value: 'demo-chat', label: 'demo-chat' },
  { value: 'demo-chat-fast', label: 'demo-chat-fast', hint: '快' },
  { value: 'demo-reason', label: 'demo-reason', hint: '会想' },
  { value: 'demo-vision', label: 'demo-vision' },
] as const;
