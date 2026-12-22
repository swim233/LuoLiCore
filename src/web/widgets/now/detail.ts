/* 「此刻」终端里思考行、工具行展开的内容：纯逻辑和几个数（画法在 TermDetail.tsx） */

/** 展开时限高几行：思考和工具结果按终端放在哪（小窗、全屏），参数一律这么多 */
export const DETAIL_LINES = { pane: 6, col: 10 } as const;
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
