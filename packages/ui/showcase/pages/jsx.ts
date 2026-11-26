/* 用法代码里写 JSX 的小帮手：预览右边那一栏窄（卡片里一行放不下 33 个字符左右），一行写得下就写一行，写不下就一个属性一行。
   纯函数，测试在 usage.test.ts。 */

/** 一行最多多宽：右边那一栏的卡片里放得下 33.8 个等宽字符，取 33（量过：254 像素宽，等宽字 7.5 像素） */
export const LINE_MAX = 33;

/** 一行代码占多宽（单位：一个等宽字符）：中日韩的字比等宽字宽，按 1.7 算（12.5 像素字号下约 12.5 像素） */
export function lineWidth(line: string): number {
  let w = 0;
  for (const ch of line) w += ch.charCodeAt(0) > 0x2e7f ? 1.7 : 1;
  return w;
}

/** 一个 JSX 元素：没有子内容时自闭合；一行写得下（不超过 LINE_MAX）就一行，不然属性一个一行 */
export function jsx(name: string, attrs: readonly string[], children?: string): string {
  const head = [name, ...attrs].join(' ');
  const one = children === undefined ? `<${head} />` : `<${head}>${children}</${name}>`;
  if (lineWidth(one) <= LINE_MAX) return one;
  const open = attrs.length > 0 ? [`<${name}`, ...attrs.map((a) => `  ${a}`)] : [`<${name}>`];
  if (children === undefined) return [...open, '/>'].join('\n');
  return [...open, ...(attrs.length > 0 ? ['>'] : []), `  ${children}`, `</${name}>`].join('\n');
}
