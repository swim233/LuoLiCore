/* 用法代码的着色：一行代码切成几段，每段是哪一类。只认几种东西（注释、字符串、标签名、关键字、数字、属性名），
   不碰 DOM、不依赖别的库；画成元素是 shell/CodeBlock.tsx 的事。 */
export type TokenKind = 'comment' | 'string' | 'tag' | 'keyword' | 'number' | 'attr';
export interface Token {
  text: string;
  /** 不写就是普通的字 */
  kind?: TokenKind;
}

/* 一个正则，按先后次序认：行内注释；字符串（单引号、双引号、反引号）；标签名（<Button、</Button，只着色名字）；
   属性名（紧跟着 = 的单词）；关键字；数字。字符串、注释在前，里面的关键字、数字不会被另外着色；
   属性名排在关键字前面：type="text" 里的 type 是属性名，而 type Foo = … 里的 type（中间有空格）还是关键字 */
const RULES =
  /(\/\/.*$)|('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`)|(<\/?)([A-Za-z][\w.]*)|([A-Za-z][\w-]*)(?==)|\b(import|from|const|await|new|type|return)\b|\b(\d+(?:\.\d+)?)\b/g;
/** 正则里各个分组对应的类别（分组 3、4 是标签的 < 和名字，单独处理） */
const KIND_OF_GROUP: Readonly<Record<number, TokenKind>> = {
  1: 'comment',
  2: 'string',
  5: 'attr',
  6: 'keyword',
  7: 'number',
};

export function tokenize(line: string): Token[] {
  const out: Token[] = [];
  let last = 0;
  for (const m of line.matchAll(RULES)) {
    const at = m.index;
    if (at > last) out.push({ text: line.slice(last, at) });
    if (m[3] !== undefined) {
      out.push({ text: m[3] }, { text: m[4]!, kind: 'tag' });
    } else {
      const group = Object.keys(KIND_OF_GROUP)
        .map(Number)
        .find((g) => m[g] !== undefined)!;
      out.push({ text: m[0], kind: KIND_OF_GROUP[group] });
    }
    last = at + m[0].length;
  }
  if (last < line.length) out.push({ text: line.slice(last) });
  return out;
}
