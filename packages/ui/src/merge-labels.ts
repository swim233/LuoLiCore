/* 库里写死的话（聊天内容、看图层、资料卡）都是「只写要换的几条，补全成完整的」：用的项目传 Partial，这里合并进默认值。
   值是 undefined 的键当作没写，不盖默认值；不给、或一条也没写时返回 defaults 那个对象本身，用它做 memo 的比较也稳。库内部用，不从入口导出 */
export function mergeLabels<T extends object>(defaults: T, over?: Partial<T>): T {
  if (!over || over === defaults) return defaults;
  const keys = (Object.keys(over) as (keyof T)[]).filter((k) => over[k] !== undefined);
  if (!keys.length) return defaults;
  return { ...defaults, ...Object.fromEntries(keys.map((k) => [k, over[k]])) };
}
