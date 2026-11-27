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

/** 每一行前面加几个空格（嵌在别的元素里的元素用） */
export function indentLines(lines: readonly string[], indent: number): string[] {
  return lines.map((l) => ' '.repeat(indent) + l);
}

/** 一个 JSX 元素：没有子内容时自闭合；一行写得下（不超过 LINE_MAX）就一行，不然属性一个一行。
    indent 是整个元素缩进几格：返回的每一行都已经缩进，放得下与否也按缩进以后算 */
export function jsx(name: string, attrs: readonly string[], children?: string, indent = 0): string {
  const head = [name, ...attrs].join(' ');
  const one = children === undefined ? `<${head} />` : `<${head}>${children}</${name}>`;
  if (lineWidth(one) <= LINE_MAX - indent) return indentLines([one], indent).join('\n');
  const open = attrs.length > 0 ? [`<${name}`, ...attrs.map((a) => `  ${a}`)] : [`<${name}>`];
  const lines =
    children === undefined
      ? [...open, '/>']
      : [...open, ...(attrs.length > 0 ? ['>'] : []), `  ${children}`, `</${name}>`];
  return indentLines(lines, indent).join('\n');
}

/** 一个元素的开头标签（有子内容的元素）：一行写得下就一行，不然标签名一行、属性一个一行、`>` 另起一行。
    返回写好的几行（indent 同 jsx） */
export function jsxOpen(name: string, attrs: readonly string[], indent = 0): string[] {
  const one = `<${[name, ...attrs].join(' ')}>`;
  if (lineWidth(one) <= LINE_MAX - indent) return indentLines([one], indent);
  return indentLines([`<${name}`, ...attrs.map((a) => `  ${a}`), '>'], indent);
}
