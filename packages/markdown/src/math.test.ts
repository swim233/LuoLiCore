import { describe, expect, it } from 'vitest';
import { lex, type Token } from './index.js';

type Tk = Token & {
  text?: string;
  lang?: string;
  tokens?: Tk[];
  items?: Tk[];
  header?: { tokens: Tk[] }[];
  rows?: { tokens: Tk[] }[][];
};

const math = (src: string) => lex(src, { math: true }) as Tk[];

/** 顶层的块：[类型, 内容]（公式是公式的内容，段落是它的文字，代码块带语言），块之间的空行不算 */
const blocks = (tokens: Tk[]) =>
  tokens
    .filter((t) => t.type !== 'space')
    .map((t) => [t.type === 'code' ? `code:${t.lang ?? ''}` : t.type, t.text ?? t.raw]);

/** 行内词元写成一行：行内公式写成 ⟨内容⟩，加粗、斜体、删除线写成 <b> <i> <s>，行内代码 `…`，链接 [文字](→)，其余原样 */
function inline(tokens: Tk[] = []): string {
  return tokens
    .map((t) => {
      switch (t.type) {
        case 'inlineMath':
          return `⟨${t.text}⟩`;
        case 'strong':
          return `<b>${inline(t.tokens)}</b>`;
        case 'em':
          return `<i>${inline(t.tokens)}</i>`;
        case 'del':
          return `<s>${inline(t.tokens)}</s>`;
        case 'codespan':
          return `\`${t.text}\``;
        case 'link':
          return `[${inline(t.tokens)}](→)`;
        default:
          return t.raw;
      }
    })
    .join('');
}
/** 第一块（段落、标题）的行内词元 */
const line = (src: string) => inline(math(src)[0]!.tokens);
const rawOf = (tokens: Tk[]) => tokens.map((t) => t.raw).join('');

describe('单独成块的公式', () => {
  it('$$ 在同一行、跨几行；\\[…\\]；标成 math 的围栏（不分大小写）：内容原样，去掉首尾空白', () => {
    expect(blocks(math('$$ E = mc^2 $$'))).toEqual([['blockMath', 'E = mc^2']]);
    const body = String.raw`\frac{a}{b} * c_1 & d \\ e_{2}`;
    expect(blocks(math(`$$\n${body}\n$$`))).toEqual([['blockMath', body]]);
    expect(blocks(math(`$$\n  ${body}\n  第二行 *x*\n$$`))).toEqual([
      ['blockMath', `${body}\n  第二行 *x*`],
    ]);
    expect(blocks(math(`\\[ ${body} \\]`))).toEqual([['blockMath', body]]);
    expect(blocks(math(`\\[\n${body}\n\\]`))).toEqual([['blockMath', body]]);
    expect(blocks(math('```math\n' + body + '\n```'))).toEqual([['blockMath', body]]);
    expect(blocks(math('```MATH\nx_1\n```'))).toEqual([['blockMath', 'x_1']]);
    expect(blocks(math('~~~Math\nx_1\n~~~'))).toEqual([['blockMath', 'x_1']]);
  });

  it('第一个公式的结尾写在内容那一行：它到那里为止，不吞后面的正文和下一个公式', () => {
    expect(
      blocks(math('$$\na = 1 $$\n\n中间有一大段正文。\n\n- 还有列表\n\n$$\nb = 2\n$$')),
    ).toEqual([
      ['blockMath', 'a = 1'],
      ['paragraph', '中间有一大段正文。'],
      ['list', '- 还有列表'],
      ['blockMath', 'b = 2'],
    ]);
  });
});

describe('行内的公式', () => {
  it('\\(…\\) 和 $…$；一句里有两个', () => {
    expect(line('行内 \\(a_1\\) 和 $b^2$ 两个')).toBe('行内 ⟨a_1⟩ 和 ⟨b^2⟩ 两个');
    expect(line('前文$x$后文')).toBe('前文⟨x⟩后文');
    expect(line('$a$ 和 $b$')).toBe('⟨a⟩ 和 ⟨b⟩');
    expect(line('\\( \\frac{1}{2} \\)')).toBe('⟨\\frac{1}{2}⟩');
  });

  it('公式里的 *、_、~ 不当成加粗、斜体、删除线；外面包着的照样认', () => {
    expect(line('$a_1$ 和 $b_2$')).toBe('⟨a_1⟩ 和 ⟨b_2⟩');
    expect(line('$a*b*c$ 和 $x_1 * y_2$')).toBe('⟨a*b*c⟩ 和 ⟨x_1 * y_2⟩');
    expect(line('*斜 $a*b$ 体*')).toBe('<i>斜 ⟨a*b⟩ 体</i>');
    expect(line('**粗 $a*b$ 体**')).toBe('<b>粗 ⟨a*b⟩ 体</b>');
    expect(line('**粗 \\(a**b\\) 体**')).toBe('<b>粗 ⟨a**b⟩ 体</b>');
    expect(line('~~删 $a~b$ 除~~')).toBe('<s>删 ⟨a~b⟩ 除</s>');
    expect(line('~~删 $a~~b$ 除~~')).toBe('<s>删 ⟨a~~b⟩ 除</s>');
    expect(line('_斜 $a_b$ 体_')).toBe('<i>斜 ⟨a_b⟩ 体</i>');
  });
});

describe('不算公式的', () => {
  it('钱数、变量名：开头的 $ 后面是空白，或结尾的 $ 前面是空白、后面是数字', () => {
    for (const s of ['这个 $5，那个 $10', '$HOME 和 $PATH', '价格是$5,另一个是$10', '$x$5']) {
      expect(line(s), s).toBe(s);
    }
    expect(line('$ x$ 和 $x $')).toBe('$ x$ 和 $x $');
  });

  it('写了反斜杠的 \\$ 是字面的 $，不是开头也不是结尾', () => {
    expect(line('\\$x\\$ 和 \\$5')).toBe('\\$x\\$ 和 \\$5');
    expect(line('$a\\$b$')).toBe('⟨a\\$b⟩');
  });

  it('行内代码、代码块里的不算', () => {
    expect(line('`$x$` 和 `\\(y\\)`')).toBe('`$x$` 和 `\\(y\\)`');
    expect(blocks(math('```js\nconst a = `$x$`;\n```'))).toEqual([['code:js', 'const a = `$x$`;']]);
    expect(blocks(math('    \\[x\\]'))).toEqual([['code:', '\\[x\\]']]);
  });
});

describe('没闭合的照原样', () => {
  it('只有开头的 $$、\\[、\\(、$', () => {
    expect(line('$$ 没闭合')).toBe('$$ 没闭合');
    expect(line('\\[ 没闭合')).toBe('\\[ 没闭合');
    expect(line('\\( 没闭合')).toBe('\\( 没闭合');
    expect(line('$ 没闭合')).toBe('$ 没闭合');
    expect(line('$$x$')).toBe('$$x$');
    expect(line('a$$b')).toBe('a$$b');
    expect(line('$$x$ 和 a$$b')).toBe('$$x$ 和 a$$b');
  });
});

describe('原文', () => {
  it('打开公式时，顶层词元的 raw 拼起来仍等于原文', () => {
    const docs = [
      '文字\n$$x$$\n后面',
      '第一行\n第二行\n\\[\nx\n\\]\n\n后面的 $y$ 和 \\(z\\)',
      '# 标题 $x$\n\n- 项\n  $$a$$\n- 二\n\n> 引用\n> \\[b\\]\n\n```math\nc\n```\n\n| $d$ | e |\n|---|---|\n| 1 | 2 |',
      '$$ 没闭合\n文字\n\n$$\n没闭合的块',
      '   $$\n   x\n   $$\n文字 $$y$$ 中间\n\n\n$$z$$',
      '$$\\begin{aligned}\na &= b \\\\\n\\end{aligned}$$\n后面\n$$x\n= 1\n$$  \n\n$$a$$ 和 $$b$$',
      '$$\na = 1 $$\n\n正文\n\n- 列表\n\n$$\nb = 2\n$$\n\n$$\nx\n\n$y$\n$$',
    ];
    for (const doc of docs) expect(rawOf(math(doc)), doc).toBe(doc);
  });
});

describe('选项关着', () => {
  it('不含公式的文字（各种块，也有不成公式的 $、\\(）：开着公式分析的结果和关着时一样', () => {
    const CORPUS = [
      '一段普通的话，带 **加粗** 和 `代码`。',
      '**注意：**请先备份，说**「引号」**内容，这是*「斜体」*文字',
      '第一行\n第二行',
      '## 标题 *斜*',
      '标题行\n---',
      '标题行\n===',
      'a\nb\n---',
      'a\nb\n| x | y |\n|---|---|\n| 1 | 2 |',
      '1. 一\n2. 二\n3. 三',
      '1. 一\n\n2. 二\n\n3. 三',
      '- 苹果\n- 香蕉\n  - 嵌套',
      '- [x] 做了\n- [ ] 没做',
      '> 引用的话\n> 第二行',
      '```ts\nconst a = 1;\n\nfunction f() {}\n```',
      '```mathematica\nx\n```',
      '    缩进的代码',
      '| 名字 | 年龄 |\n|:---|---:|\n| 小明 | **12** |',
      '<div>html 块</div>',
      'a < b && c > d, R&D, &amp; &lt; &#38; &#x4F60; &copy; &#0;',
      '价格 $5 和 $10，变量 $HOME，价格是$5,另一个是$10',
      '$ 前后有空格 $ 的不是，$x$5 也不是，\\$转义\\$',
      '\\(没闭合 和 \\[没闭合 和 $$没闭合',
      '[链接](https://example.com) 和 https://example.com/a?b=1 和 example.com',
      '[ref] 用了定义\n\n[ref]: https://example.com/ref',
      '~~删除~~ 和 2*3*4 和 snake_case_name 和 ***都有***',
      '明天 22~28°C，好的~ 明天见~，a~b~c，~~22~28~~，~a~~，x ~~~a~~~ y',
      '**没写完的加粗 和 一个 `没闭合的代码',
      '```python\n没闭合的代码块',
      'emoji 😀 **完成了😀**然后',
      '\\*转义的星号\\* 和 \\_',
      '文字\n$$\n没闭合的块\n\n下一段',
    ];
    const docs = [...CORPUS, CORPUS.join('\n\n'), CORPUS.join('\n')];
    for (const doc of docs) {
      expect(JSON.stringify(math(doc)), doc).toBe(JSON.stringify(lex(doc)));
    }
  });
});
