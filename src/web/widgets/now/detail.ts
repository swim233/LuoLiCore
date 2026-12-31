/* 「此刻」里一步展开的内容：纯逻辑和几个数（画法在 Step.tsx） */

/** 展开时限高几行：思考和工具结果（卡片矮，少几行），参数 */
export const DETAIL_LINES = { card: 6, full: 10 };
export const PARAM_LINES = 4;

/** 工具参数里要显示的值：实时的是 JSON 字符串（能解析就按对象排版，截断了解析不了的原样）。没有参数（空串、空对象、空数组）是 undefined */
export function paramsValue(input: unknown): unknown {
  let v = input;
  if (typeof v === 'string') {
    try {
      v = JSON.parse(v);
    } catch {
      /* 被截断的 JSON：原样 */
    }
  }
  if (v === undefined || v === null || v === '') return undefined;
  if (typeof v === 'object' && Object.keys(v).length === 0) return undefined;
  return v;
}

/** 参数怎么写：顶层是对象时一个键一行（[键, 值]）：字符串原样（不带引号），别的写成一行紧凑的 JSON。不是对象的给整段原文 */
export function paramRows(value: unknown): [string, string][] | string {
  const show = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v));
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return show(value);
  return Object.entries(value).map(([k, v]) => [k, show(v)]);
}
