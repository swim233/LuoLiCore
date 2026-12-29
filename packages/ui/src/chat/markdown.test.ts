import { describe, expect, it } from 'vitest';
import { IncrementalLexer, lexMarkdown, plainPreview } from './markdown';

/* 面板自己的：一行预览、逐字输出时的增量分析。分析的规则（一个回车就换行、中日韩文字旁的加粗和斜体、
   HTML 实体等）的测试在 @luoli/markdown 包里（packages/markdown/src/lex.test.ts） */

/* 一行预览：去掉 Markdown 的符号，只留文字 */
describe('plainPreview', () => {
  it('行内的写法只留文字', () => {
    expect(plainPreview('**加粗** 和 *斜体* 和 ~~删除~~ 和 `代码`')).toBe(
      '加粗 和 斜体 和 删除 和 代码',
    );
    expect(plainPreview('看 [这个链接](https://example.com/a) 吧')).toBe('看 这个链接 吧');
    expect(plainPreview('图 ![一张图](https://example.com/a.png) 在这')).toBe('图 一张图 在这');
  });

  it('原始 HTML 当文字，转义的符号还原', () => {
    expect(plainPreview('a <b>粗</b> c')).toBe('a <b>粗</b> c');
    expect(plainPreview('\\*不是斜体\\*')).toBe('*不是斜体*');
  });
});

/* 逐字输出时的增量分析：每个前缀的结果都和整段重新分析的完全一样 */
describe('IncrementalLexer', () => {
  const DOC = [
    '## 标题',
    '',
    '第一段，**加粗：**后面，带网址 https://example.com/a?b=1 。',
    '第二行',
    '',
    '- 苹果',
    '- 香蕉',
    '',
    '  接在列表项后面的一段',
    '- 橙子',
    '',
    '1. 一',
    '2. 二',
    '',
    '> 引用的话',
    '> 第二行引用',
    '',
    '| 名字 | 年龄 |',
    '|---|---|',
    '| 小明 | 12 |',
    '| 小红 | 13 |',
    '',
    '```ts',
    'const a = 1;',
    '',
    'function f() {}',
    '```',
    '',
    '标题行',
    '---',
    '',
    '[链接][ref] 在前面，定义在后面',
    '',
    '[ref]: https://example.com/ref',
    '',
    '- [x] 做了',
    '- [ ] 没做',
    '',
    '收尾的话 *斜体* ~~删除~~ `代码`',
  ].join('\n');
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

  it('一个字一个字往后加：每个前缀都和整段分析的结果一样', () => {
    for (const step of [1, 3, 7]) {
      const inc = new IncrementalLexer();
      for (let n = step; n <= DOC.length + step; n += step) {
        const text = DOC.slice(0, Math.min(n, DOC.length));
        if (!same(inc.lex(text), lexMarkdown(text)))
          throw new Error(
            `步长 ${step}，前 ${text.length} 个字不一样：${JSON.stringify(text.slice(-30))}`,
          );
      }
    }
  });

  it('块之间的空行不算一块：项之间空一行的有序列表（模型常这样写），一次放出好几个字也和整段分析一样', () => {
    const docs = [
      '1. 一\n\n2. 二\n\n3. 三',
      '先说结论。\n\n1. 一\n\n2. 二\n\n3. 三\n\n收尾。',
      '- 甲\n\n- 乙\n\n- 丙\n\n结尾',
      '> 引用\n\n> 另一个引用\n\n1. 一\n\n2. 二\n\n3. 三\n\n\n收尾',
    ];
    for (const doc of docs)
      for (const step of [1, 2, 4, 5, 7]) {
        const inc = new IncrementalLexer();
        for (let n = step; n <= doc.length + step; n += step) {
          const text = doc.slice(0, Math.min(n, doc.length));
          if (!same(inc.lex(text), lexMarkdown(text)))
            throw new Error(
              `${JSON.stringify(doc.slice(0, 12))}…，步长 ${step}，前 ${text.length} 个字不一样`,
            );
        }
      }
  });

  /* 固定种子的随机对照：松散列表、紧凑列表、引用、代码块（里面有空行）、表格、标题、分隔线、setext 标题、缩进的代码、任务列表拼成的文档，
     随机的步长往后放，每个前缀都和整段分析一样 */
  it('随机拼出的文档、随机的步长：每个前缀都和整段分析一样', () => {
    const FRAGMENTS = [
      '一段普通的话，带 **加粗** 和 `代码`。',
      '第一行\n第二行',
      '## 标题',
      '1. 一\n2. 二\n3. 三',
      '1. 一\n\n2. 二\n\n3. 三',
      '- 苹果\n- 香蕉\n  - 嵌套',
      '- 甲\n\n- 乙\n\n- 丙',
      '- 甲\n\n  接在项后的一段\n- 乙',
      '> 引用的话\n> 第二行',
      '> 引用\n\n> 另一个引用',
      '```ts\nconst a = 1;\n\nfunction f() {}\n```',
      '```\n没有语言\n```',
      '| 名字 | 年龄 |\n|---|---|\n| 小明 | 12 |\n| 小红 | 13 |',
      '---',
      '标题行\n---',
      '- [x] 做了\n- [ ] 没做',
      '    缩进的代码',
      '1. 一\n   - 嵌套\n2. 二',
      '<div>html 块</div>',
      '结尾的话 *斜体* ~~删除~~ https://example.com/a?b=1',
    ];
    // mulberry32：固定种子的伪随机数
    let seed = 20261111;
    const rand = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    for (let k = 0; k < 150; k++) {
      const parts = Array.from(
        { length: 3 + Math.floor(rand() * 6) },
        () => FRAGMENTS[Math.floor(rand() * FRAGMENTS.length)],
      );
      const doc = parts.join(rand() < 0.5 ? '\n\n' : '\n\n\n');
      const maxStep = [1, 3, 8, 17][k % 4];
      const inc = new IncrementalLexer();
      for (let at = 0; at < doc.length;) {
        at = Math.min(doc.length, at + 1 + Math.floor(rand() * maxStep));
        const text = doc.slice(0, at);
        if (!same(inc.lex(text), lexMarkdown(text)))
          throw new Error(`第 ${k} 篇，前 ${at} 个字不一样：${JSON.stringify(text.slice(-40))}`);
      }
    }
  });

  it('不是接着往后写的（换了一段文字、变短）整段重来', () => {
    const inc = new IncrementalLexer();
    inc.lex('第一段\n\n第二段\n\n第三段');
    expect(
      same(inc.lex('完全不同的\n\n文字\n\n三块'), lexMarkdown('完全不同的\n\n文字\n\n三块')),
    ).toBe(true);
    expect(same(inc.lex('完全'), lexMarkdown('完全'))).toBe(true);
  });
});
