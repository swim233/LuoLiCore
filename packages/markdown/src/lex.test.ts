import { Lexer } from 'marked';
import type { Token } from 'marked';
import { describe, expect, it } from 'vitest';
import { lex } from './index.js';

/* 分析的规则（不认公式时；认公式和不认公式的结果对得上由 math.test.ts 查） */
describe('lex', () => {
  it('一个回车就换行（不把相邻的两行并成一段）', () => {
    const [p] = lex('第一行\n第二行');
    expect(p.type).toBe('paragraph');
    const kinds = (p as { tokens: { type: string }[] }).tokens.map((t) => t.type);
    expect(kinds).toEqual(['text', 'br', 'text']);
  });
});

/* 不认 setext 标题、段落后面直接跟 --- */
describe('setext 标题与分隔线', () => {
  type Tk = Token & { tokens?: Tk[]; depth?: number; ordered?: boolean };
  const blocks = (tokens: Tk[]): string[] =>
    tokens
      .filter((t) => t.type !== 'space')
      .map((t) =>
        t.type === 'heading'
          ? `h${t.depth}`
          : t.type === 'list'
            ? t.ordered
              ? 'ol'
              : 'ul'
            : t.type,
      );

  it('setext 关掉：标题行下面的 --- 是段落加分隔线，=== 是普通文字', () => {
    expect(blocks(lex('标题\n---') as Tk[])).toEqual(['paragraph', 'hr']);
    expect(blocks(lex('标题\n===') as Tk[])).toEqual(['paragraph']);
    expect(blocks(lex('标题\n-') as Tk[])).toEqual(['paragraph']);
    expect(blocks(lex('# 标题\n正文') as Tk[])).toEqual(['h1', 'paragraph']);
    // 多行段落后面直接跟 ---：一个段落（两行）加一条分隔线，第二行不自成一段
    const t = lex('a\nb\n---') as Tk[];
    expect(blocks(t)).toEqual(['paragraph', 'hr']);
    expect(t[0].tokens?.map((x) => x.type)).toEqual(['text', 'br', 'text']);
    // 真的表格（分隔行有 | 或 :）照旧打断段落
    expect(blocks(lex('a\nb\n| x | y |\n|---|---|\n| 1 | 2 |') as Tk[])).toEqual([
      'paragraph',
      'table',
    ]);
    // 一个回车就换行的段落：=== 是段落里的一行
    const p = lex('标题\n===')[0] as Tk;
    expect(p.tokens?.map((x) => x.type)).toEqual(['text', 'br', 'text']);
  });
});

/* 把行内词元写成 <b>粗</b> <i>斜</i> <s>删</s> 的样子，其余原样（raw），方便比对 */
function shape(tokens: Token[]): string {
  return tokens
    .map((t) => {
      const inner = (t as { tokens?: Token[] }).tokens ?? [];
      if (t.type === 'strong') return `<b>${shape(inner)}</b>`;
      if (t.type === 'em') return `<i>${shape(inner)}</i>`;
      if (t.type === 'del') return `<s>${shape(inner)}</s>`;
      return t.raw;
    })
    .join('');
}
const inline = (src: string) => shape((lex(src)[0] as { tokens: Token[] }).tokens);

/* 中文里的加粗、斜体：CommonMark 的左右侧规则在标点和中日韩文字相邻时不认（**注意：**请…），这里放宽 */
describe('中日韩文字旁的加粗、斜体', () => {
  it('加粗最后是标点、后面紧贴文字', () => {
    expect(inline('**注意：**请先备份')).toBe('<b>注意：</b>请先备份');
    expect(inline('**「引号」**内容')).toBe('<b>「引号」</b>内容');
    expect(inline('**完成了（真的）**然后')).toBe('<b>完成了（真的）</b>然后');
    expect(inline('**好了！**下一步')).toBe('<b>好了！</b>下一步');
  });

  it('前文紧贴开头、开头是标点', () => {
    expect(inline('前文**加粗**后文')).toBe('前文<b>加粗</b>后文');
    expect(inline('说**「引号」**内容')).toBe('说<b>「引号」</b>内容');
    expect(inline('这是*「斜体」*文字')).toBe('这是<i>「斜体」</i>文字');
    expect(inline('前文*斜体*后文')).toBe('前文<i>斜体</i>后文');
  });

  it('没有中日韩文字的文字，结果和 marked 自己的完全一样', () => {
    const samples = [
      '2*3*4',
      'a*b*c',
      'snake_case_name and __init__ and _em_',
      '**Note:**text and **Note:** text',
      '**bold**, *em*, ***both***, ****x****',
      '*a **b** c* and **a *b* c**',
      '5 * 3 = 15, 2 ** 3',
      '"**quoted**" and (**paren**) and **(paren)**',
      '**`code`** and *[link](https://example.com)* and **~~del~~**',
      '- **item:**value\n- *x*y',
      '| **a** | *b:*c |\n|---|---|\n| 1 | 2 |',
      '**a** *b* **c',
      'emoji **fine😀**text',
      'a**b**c and a_b_c',
    ];
    for (const s of samples) {
      const stock = new Lexer({ gfm: true, breaks: true }).lex(s);
      expect(JSON.stringify(lex(s)), s).toBe(JSON.stringify(stock));
    }
  });
});

/* 删除线只认两个波浪线：marked 照 GitHub 的规则，成对的单个 ~ 也算删除线，中文里写范围、拖长语气的 ~ 被划掉 */
describe('删除线只认两个波浪线', () => {
  it('单个 ~ 是普通的字：范围、语气，跨行的两个也不配对', () => {
    const reply = '后面几天\n・明天 多云 22~28°C\n・后天 可能还有阵雨，21~27°C';
    expect(inline(reply)).toBe(reply);
    for (const s of ['好的~ 明天见~', 'a~b~c', '~单个~', '气温 22~28°C，湿度 60~80%']) {
      expect(inline(s), s).toBe(s);
    }
  });

  it('~~删除~~ 照旧；删除线里的单个 ~ 是普通的字', () => {
    expect(inline('~~删除~~')).toBe('<s>删除</s>');
    expect(inline('~~22~28~~')).toBe('<s>22~28</s>');
    expect(inline('~~a~b~c~~')).toBe('<s>a~b~c</s>');
    expect(inline('~~a~~ ~b~ ~~c~~')).toBe('<s>a</s> ~b~ <s>c</s>');
    expect(inline('明天 22~28°C，~~周五有雨~~')).toBe('明天 22~28°C，<s>周五有雨</s>');
    expect(inline('**粗 ~~删~~**')).toBe('<b>粗 <s>删</s></b>');
  });
});

/* 符号和 HTML 实体：文字片段里是人看到的样子（用的地方不输出 HTML，不会二次转义） */
describe('符号与 HTML 实体', () => {
  const lines = (src: string) => {
    const [first] = lex(src) as unknown as { text: string; tokens?: { text: string }[] }[];
    return first.tokens ? first.tokens.map((t) => t.text).join('') : first.text;
  };

  it('普通的 & < > 在正文、行内代码、代码块里都和输入一样', () => {
    expect(lines('a < b && c > d, R&D, AT&T')).toBe('a < b && c > d, R&D, AT&T');
    expect(lines('`x < y && z > w`')).toBe('x < y && z > w');
    expect(lines('```\nif (a < b && c > d) {}\n```')).toBe('if (a < b && c > d) {}');
  });

  it('同一段文字里有数字写法的实体时，单独的 & 不被改成 &amp;', () => {
    expect(lines('a && b &#38; c &#60; d')).toBe('a && b & c < d');
    expect(lines('R&D &#38; AT&T')).toBe('R&D & AT&T');
  });
});
