import { describe, expect, it } from 'vitest';
import { tokenize } from './highlight';

const kinds = (line: string) =>
  tokenize(line)
    .filter((t) => t.kind)
    .map((t) => [t.kind, t.text]);

describe('用法代码的着色', () => {
  it('各段拼回去就是原来的那一行', () => {
    for (const line of [
      `import { Button, Chevron } from '@luoli/ui/controls';`,
      '<Button variant="primary" size="lg">',
      '  value={0.32}',
      `await fx.assemble(rect, 950); // 汇聚`,
      '',
      '  发送',
    ]) {
      expect(
        tokenize(line)
          .map((t) => t.text)
          .join(''),
      ).toBe(line);
    }
  });

  it('引入行：关键字和字符串', () => {
    expect(kinds(`import { Meter } from '@luoli/ui/controls';`)).toEqual([
      ['keyword', 'import'],
      ['keyword', 'from'],
      ['string', `'@luoli/ui/controls'`],
    ]);
  });

  it('标签只给名字着色，尖括号和斜杠留给普通的字', () => {
    expect(tokenize('<Button')).toEqual([{ text: '<' }, { text: 'Button', kind: 'tag' }]);
    expect(tokenize('</Button>')).toEqual([
      { text: '</' },
      { text: 'Button', kind: 'tag' },
      { text: '>' },
    ]);
  });

  it('属性名是紧跟着等号的单词，值是字符串或花括号里的数', () => {
    expect(kinds('  variant="danger"')).toEqual([
      ['attr', 'variant'],
      ['string', '"danger"'],
    ]);
    expect(kinds('  value={0.32}')).toEqual([
      ['attr', 'value'],
      ['number', '0.32'],
    ]);
    expect(kinds('  onClick={send}')).toEqual([['attr', 'onClick']]);
  });

  it('数字：整数和小数', () => {
    expect(kinds('fx.burst(x, y, { n: 40, speed: 170 });')).toEqual([
      ['number', '40'],
      ['number', '170'],
    ]);
    expect(kinds('value={1.50}')).toEqual([
      ['attr', 'value'],
      ['number', '1.50'],
    ]);
  });

  it('注释一直到行尾，里面的关键字、数字不再着色', () => {
    expect(kinds(`fx.scatter(rect); // import 40`)).toEqual([['comment', '// import 40']]);
  });

  it('字符串里的关键字、等号不再着色；三种引号都认', () => {
    expect(kinds(`'import a=1'`)).toEqual([['string', `'import a=1'`]]);
    expect(kinds('"x"')).toEqual([['string', '"x"']]);
    expect(kinds('`const`')).toEqual([['string', '`const`']]);
  });

  it('紧跟着等号的单词先认成属性名：type="text" 里的 type 不是关键字', () => {
    expect(kinds('  type="text"')).toEqual([
      ['attr', 'type'],
      ['string', '"text"'],
    ]);
    expect(kinds('  from={x}')).toEqual([['attr', 'from']]);
    // 中间有空格的还是关键字
    expect(kinds('type Foo = Bar;')).toEqual([['keyword', 'type']]);
    expect(kinds(`import type { A } from 'x';`)).toEqual([
      ['keyword', 'import'],
      ['keyword', 'type'],
      ['keyword', 'from'],
      ['string', `'x'`],
    ]);
  });

  it('名字里带着关键字的单词不算关键字', () => {
    expect(kinds('const importer = fromHere;')).toEqual([['keyword', 'const']]);
  });

  it('JSX 里的文字是普通的字', () => {
    expect(tokenize('  发送')).toEqual([{ text: '  发送' }]);
  });
});
