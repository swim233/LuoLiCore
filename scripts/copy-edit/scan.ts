/* 文案编辑器：从一个源文件里找出所有的「位」（能单独改的一句字），和比较两份代码的语法树。只有纯函数，不读文件。

   位按在文件里出现的先后编号，外层的一句在前、它的变量里面的在后。编号不看字的内容（对象的键名除外，那是锁住的），
   所以只改了字以后，每个位的编号只会因为变量换了次序而变（见 canon 的 order）。 */
import ts from 'typescript';
import type { Part } from '../../src/web/dev/copy/api.js';

/** 两个变量之间（或头尾）的一段字；text 是显示出来的样子，可以是空的 */
export interface Gap {
  start: number;
  end: number;
  text: string;
  /** 这一段里 JSX 注释（花括号里只有注释）的源代码 */
  comments: string[];
}

export interface Var {
  /** 源代码的范围：模板的是 ${ 和 } 之间，JSX 的是整个 {表达式} 或子元素 */
  start: number;
  end: number;
  node: ts.Node;
  element: boolean;
}

export interface Slot {
  n: number;
  /** string：字符串、不带变量的模板；attr：JSX 属性的字；template：带变量的模板；jsx：JSX 的一句；key：对象的键名 */
  kind: 'string' | 'attr' | 'template' | 'jsx' | 'key';
  start: number;
  end: number;
  node: ts.Node;
  /** 比 vars 多一个 */
  gaps: Gap[];
  vars: Var[];
}

export interface Parsed {
  file: string;
  text: string;
  sf: ts.SourceFile;
  slots: Slot[];
  slotOf: Map<ts.Node, Slot>;
}

export const HAN = /\p{Script=Han}/u;

type Literal = ts.StringLiteral | ts.NoSubstitutionTemplateLiteral;
export const isLiteral = (n: ts.Node | undefined): n is Literal =>
  !!n && (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n));

/** JSX 的字里的实体（&nbsp; 等）。名目表用 TypeScript 自己的：让它编译一小段，再读出来 */
function decodeEntities(raw: string): string {
  return raw.replace(/&(?:#\d+|#x[\da-f]+|\w+);/gi, (m) => {
    const js = ts.transpileModule(`<a b="${m}" />`, {
      fileName: 'x.tsx',
      compilerOptions: { jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ESNext },
    }).outputText;
    const lit = /\{ b: (".*") \}/.exec(js);
    return lit ? (JSON.parse(lit[1]!) as string) : m;
  });
}

/** JSX 文字显示的样子：带换行的首尾空白、空行去掉，行与行之间并成一个空格 */
function jsxText(raw: string): string {
  const lines = raw.split(/\r\n|[\n\r\u2028\u2029]/);
  if (lines.length === 1) return decodeEntities(raw);
  const shown = lines
    .map((l, i) => (i === 0 ? l.trimEnd() : i === lines.length - 1 ? l.trimStart() : l.trim()))
    .filter((l) => l.trim() !== '');
  return decodeEntities(shown.join(' '));
}

/** 花括号里只有一个字面量（没有注释）时是那个字面量 */
function soleLiteral(n: ts.Node | undefined, sf: ts.SourceFile): Literal | undefined {
  if (!n || !ts.isJsxExpression(n) || !isLiteral(n.expression)) return undefined;
  const inner = n.getText(sf).slice(1, -1).trim();
  return inner === n.expression.getText(sf) ? n.expression : undefined;
}

/** 是对象、类、枚举里的键名 */
export function isKeyName(n: ts.Node): boolean {
  const p = n.parent;
  if (!p) return false;
  if (ts.isBindingElement(p)) return p.propertyName === n;
  return (
    (ts.isObjectLiteralElement(p) || ts.isClassElement(p) || ts.isEnumMember(p)) && p.name === n
  );
}

/** 里面的字面量都不算位的几种：类型、引用别的模块 */
const skipped = (n: ts.Node): boolean =>
  ts.isTypeNode(n) ||
  ts.isInterfaceDeclaration(n) ||
  ts.isTypeAliasDeclaration(n) ||
  ts.isImportDeclaration(n) ||
  ts.isExportDeclaration(n) ||
  ts.isImportEqualsDeclaration(n) ||
  ts.isModuleDeclaration(n) ||
  (ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword);

export class SyntaxProblem extends Error {}

/** 读一个文件，找出所有的位；有语法错误就抛 SyntaxProblem */
export function parse(file: string, text: string): Parsed {
  const sf = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const bad = (sf as unknown as { parseDiagnostics: ts.Diagnostic[] }).parseDiagnostics[0];
  if (bad) {
    const { line } = sf.getLineAndCharacterOfPosition(bad.start ?? 0);
    throw new SyntaxProblem(
      `${file}:${line + 1} ${ts.flattenDiagnosticMessageText(bad.messageText, ' ')}`,
    );
  }

  const slots: Slot[] = [];
  const slotOf = new Map<ts.Node, Slot>();
  const add = (
    kind: Slot['kind'],
    node: ts.Node,
    range: { start: number; end: number },
    gaps: Gap[],
    vars: Var[] = [],
  ) => {
    const slot: Slot = { n: slots.length, kind, node, ...range, gaps, vars };
    slots.push(slot);
    slotOf.set(node, slot);
  };
  const whole = (n: ts.Node, shown: string): [{ start: number; end: number }, Gap[]] => {
    const range = { start: n.getStart(sf), end: n.end };
    return [range, [{ ...range, text: shown, comments: [] }]];
  };

  const template = (n: ts.TemplateExpression) => {
    const gaps: Gap[] = [];
    const vars: Var[] = [];
    let start = n.getStart(sf) + 1;
    let shown = n.head.text;
    let varStart = n.head.end;
    for (const span of n.templateSpans) {
      gaps.push({ start, end: varStart - 2, text: shown, comments: [] });
      const close = span.literal.getStart(sf);
      vars.push({ start: varStart, end: close, node: span.expression, element: false });
      start = close + 1;
      shown = span.literal.text;
      varStart = span.literal.end;
    }
    gaps.push({ start, end: n.end - 1, text: shown, comments: [] });
    add('template', n, { start: n.getStart(sf), end: n.end }, gaps, vars);
    n.templateSpans.forEach((s) => visit(s.expression));
  };

  /** 一个元素里的内容：至少有一段字，或者写着 {''}，才是一个位。改空了的一句写成 {''}，
      它还得算一个位，不然后面的编号就错开了 */
  const children = (n: ts.JsxElement | ts.JsxFragment) => {
    const gaps: Gap[] = [];
    const vars: Var[] = [];
    const inner: ts.Node[] = [];
    let gap: Gap = { start: n.children.pos, end: 0, text: '', comments: [] };
    let found = false;
    for (const c of n.children) {
      const lit = soleLiteral(c, sf);
      if (lit) found = true;
      if (ts.isJsxText(c)) gap.text += jsxText(text.slice(c.pos, c.end));
      else if (lit) gap.text += lit.text;
      else if (ts.isJsxExpression(c) && !c.expression)
        gap.comments.push(text.slice(c.getStart(sf), c.end));
      else {
        gaps.push({ ...gap, end: c.pos });
        vars.push({ start: c.pos, end: c.end, node: c, element: !ts.isJsxExpression(c) });
        inner.push(c);
        gap = { start: c.end, end: 0, text: '', comments: [] };
      }
    }
    gaps.push({ ...gap, end: n.children.end });
    if (found || gaps.some((g) => g.text !== ''))
      add('jsx', n, { start: n.children.pos, end: n.children.end }, gaps, vars);
    inner.forEach(visit);
  };

  const visit = (n: ts.Node): void => {
    if (skipped(n)) return;
    if (ts.isJsxAttribute(n)) {
      const init = n.initializer;
      const lit = init && ts.isStringLiteral(init) ? init : soleLiteral(init, sf);
      if (!lit) return void (init && visit(init));
      return add('attr', n, ...whole(init!, lit === init ? decodeEntities(lit.text) : lit.text));
    }
    if (ts.isTaggedTemplateExpression(n)) {
      visit(n.tag);
      if (ts.isTemplateExpression(n.template))
        n.template.templateSpans.forEach((s) => visit(s.expression));
      return;
    }
    if (isLiteral(n)) {
      const key = isKeyName(n);
      // 不含中文的键名不编号：prettier 会按需要去掉、加上它的引号
      if (key && !HAN.test(n.text)) return;
      return add(key ? 'key' : 'string', n, ...whole(n, n.text));
    }
    if (ts.isTemplateExpression(n)) return template(n);
    if (ts.isJsxElement(n) || ts.isJsxFragment(n)) {
      visit(ts.isJsxElement(n) ? n.openingElement : n.openingFragment);
      return children(n);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return { file, text, sf, slots, slotOf };
}

/** 一个位现在的字：字和变量交替，去掉空的字 */
export const partsOf = (s: Slot): Part[] =>
  s.gaps
    .flatMap((g, i): Part[] => (i < s.vars.length ? [g.text, { v: i }] : [g.text]))
    .filter((p) => p !== '');

export const sameParts = (a: readonly Part[], b: readonly Part[]): boolean =>
  a.length === b.length &&
  a.every((p, i) => {
    const q = b[i]!;
    return typeof p === 'string' || typeof q === 'string' ? p === q : p.v === q.v;
  });

/** 不在子节点里、又影响意思的几样 */
const SCALARS = [
  'operator',
  'token',
  'keywordToken',
  'isTypeOnly',
  'isTypeOf',
  'isExportEquals',
  'phaseModifier',
] as const;

/**
 * 把语法树写成一串字，去掉排版的差别（括号、尾逗号、引号、字面量写在 JSX 里的哪种样子）。
 * next 里有的位按新的字写，变量按新的次序写。两份代码写出来一样，就是除了改的字以外都一样，每个位读出来的字也一样。
 * order 的第 i 项：按 next 写回以后的第 i 个位，是这一份里的第几个
 */
export function canon(
  p: Parsed,
  next?: ReadonlyMap<number, readonly Part[]>,
): { tree: string; order: number[] } {
  const out: string[] = [];
  const order: number[] = [];
  const emit = (s: Slot) => {
    order.push(s.n);
    out.push('⟦');
    for (const part of next?.get(s.n) ?? partsOf(s)) {
      if (typeof part === 'string') out.push(JSON.stringify(part));
      else walk(s.vars[part.v]!.node);
    }
    out.push('⟧');
  };
  const walk = (n: ts.Node): void => {
    if (ts.isParenthesizedExpression(n)) return walk(n.expression);
    if (ts.isParenthesizedTypeNode(n)) return walk(n.type);
    const slot = p.slotOf.get(n);
    if (ts.isJsxElement(n) || ts.isJsxFragment(n)) {
      out.push('<');
      walk(ts.isJsxElement(n) ? n.openingElement : n.openingFragment);
      if (slot) emit(slot);
      else
        for (const c of n.children)
          if (!ts.isJsxText(c) && !(ts.isJsxExpression(c) && !c.expression)) walk(c);
      out.push('>');
      return;
    }
    if (ts.isJsxAttribute(n)) {
      out.push('@', n.name.getText(p.sf));
      if (slot) emit(slot);
      else if (n.initializer) walk(n.initializer);
      return;
    }
    if (slot) return emit(slot);
    if (isKeyName(n) && (isLiteral(n) || ts.isIdentifier(n))) {
      out.push(`key ${n.text}`);
      return;
    }
    out.push(`(${n.kind}`);
    const own = n as unknown as Record<string, unknown>;
    for (const k of SCALARS) if (own[k] !== undefined) out.push(String(own[k]));
    if (ts.isVariableDeclarationList(n)) out.push(String(n.flags & ts.NodeFlags.BlockScoped));
    const raw = own.rawText ?? own.text;
    if (typeof raw === 'string' && !ts.isSourceFile(n)) out.push(JSON.stringify(raw));
    ts.forEachChild(n, walk);
    out.push(')');
  };
  walk(p.sf);
  return { tree: out.join(' '), order };
}
