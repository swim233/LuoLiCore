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

/** JS 的字符串字面量（单引号）：转义反斜杠、单引号、换行 */
export function lit(text: string): string {
  return `'${text.replaceAll('\\', '\\\\').replaceAll("'", "\\'").replaceAll('\n', '\\n').replaceAll('\r', '\\r')}'`;
}

/** JSX 的字符串属性：写成 name="…"；里面有双引号、换行、反斜杠时写成 name={'…'} */
export function strAttr(name: string, value: string): string {
  return /["\n\r\\]/.test(value) ? `${name}={${lit(value)}}` : `${name}="${value}"`;
}

/** setter 的名字：set 加首字母大写的名字 */
const setterOf = (name: string) => `set${name[0]!.toUpperCase()}${name.slice(1)}`;

/** 一行 useState：const [text, setText] = useState('…');（init 是写好的 JS 表达式，type 是泛型参数）。
    一行放不下右边那一栏时在等号后面断开；断开以后还放不下（初值很长）就把初值单独放一行 */
export function stateDecl(name: string, init: string, type?: string): string[] {
  const head = `const [${name}, ${setterOf(name)}] =`;
  const call = `useState${type ? `<${type}>` : ''}(${init});`;
  const one = `${head} ${call}`;
  if (lineWidth(one) <= LINE_MAX) return [one];
  const two = [head, `  ${call}`];
  if (two.every((l) => lineWidth(l) <= LINE_MAX)) return two;
  return [head, `  useState${type ? `<${type}>` : ''}(`, `    ${init}`, '  );'];
}

/** 初值占好几行的 useState：每一行（inner）缩进四格，包在 useState( 和 ); 之间，写在等号后面另起的一行 */
export function stateBlock(
  name: string,
  inner: readonly string[],
  open = '(',
  close = ')',
): string[] {
  return [
    `const [${name}, ${setterOf(name)}] =`,
    `  useState${open}`,
    ...inner.map((l) => `    ${l}`),
    `  ${close};`,
  ];
}

/** 多行文字的初值：一行一段字符串，用加号连起来（最后一行不带换行）；没有换行就是一个字符串 */
export function multilineLit(text: string): string[] {
  const lines = text.split('\n');
  if (lines.length === 1) return [lit(text)];
  return lines.map((l, i) => (i < lines.length - 1 ? `${lit(`${l}\n`)} +` : lit(l)));
}

/** 一组文字的 useState：空的写 useState<string[]>([])；一行或两行放得下就这样，放不下每一项一行 */
export function arrayState(name: string, items: readonly string[]): string[] {
  if (items.length === 0) return stateDecl(name, '[]', 'string[]');
  const lines = stateDecl(name, `[${items.map(lit).join(', ')}]`);
  return lines.length <= 2
    ? lines
    : stateBlock(
        name,
        items.map((it) => `${lit(it)},`),
        '([',
        '])',
      );
}
