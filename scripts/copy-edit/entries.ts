/* 文案编辑器：哪些位列给用户、哪些锁住、变量在输入框里怎么写，和别处有没有一样的字。只有纯函数。 */
import ts from 'typescript';
import type { Entry, Part } from '../../src/web/dev/copy/api.js';
import { HAN, isLiteral, partsOf } from './scan.js';
import type { Parsed, Slot, Var } from './scan.js';

/* ---------- 锁住 ---------- */

export const LOCKED = '代码按此文字判断，不可修改。';

/** 拿参数去比较、查找的方法 */
const MATCHERS = new Set([
  'startsWith',
  'endsWith',
  'includes',
  'indexOf',
  'lastIndexOf',
  'split',
  'replace',
  'replaceAll',
  'match',
  'matchAll',
  'search',
  'test',
]);
/** 参数是 CSS 选择器的方法 */
const SELECTORS = new Set(['closest', 'matches', 'querySelector', 'querySelectorAll']);

/** 括号、as、三元的两支往外找，到真正用这个值的地方 */
function usedIn(node: ts.Node): { n: ts.Node; p: ts.Node } {
  let n = node;
  let p = n.parent;
  while (
    ts.isParenthesizedExpression(p) ||
    ts.isAsExpression(p) ||
    ts.isSatisfiesExpression(p) ||
    ts.isNonNullExpression(p) ||
    (ts.isConditionalExpression(p) && p.condition !== n)
  ) {
    n = p;
    p = p.parent;
  }
  return { n, p };
}

/** new RegExp('…') 的参数 */
const isPattern = (p: ts.Node): boolean =>
  (ts.isCallExpression(p) || ts.isNewExpression(p)) &&
  ts.isIdentifier(p.expression) &&
  p.expression.text === 'RegExp';

const methodOf = (p: ts.Node, n: ts.Node): string | undefined =>
  ts.isCallExpression(p) &&
  p.arguments.some((a) => a === n) &&
  ts.isPropertyAccessExpression(p.expression)
    ? p.expression.name.text
    : undefined;

/** 代码拿它比较、判断 */
function judged(s: Slot): boolean {
  if (s.kind === 'key') return true;
  if (s.kind === 'attr' || s.kind === 'jsx') return false;
  const { n, p } = usedIn(s.node);
  if (ts.isBinaryExpression(p))
    return [
      ts.SyntaxKind.EqualsEqualsToken,
      ts.SyntaxKind.EqualsEqualsEqualsToken,
      ts.SyntaxKind.ExclamationEqualsToken,
      ts.SyntaxKind.ExclamationEqualsEqualsToken,
      ts.SyntaxKind.InKeyword,
    ].includes(p.operatorToken.kind);
  if (ts.isCaseClause(p) || ts.isComputedPropertyName(p)) return true;
  // '日一二三'[i]、'…'.length；x['键']
  if (ts.isElementAccessExpression(p) || ts.isPropertyAccessExpression(p)) return true;
  // ['甲', '乙'].includes(x)
  if (ts.isArrayLiteralExpression(p) && ts.isPropertyAccessExpression(p.parent))
    return MATCHERS.has(p.parent.name.text);
  if (isPattern(p)) return true;
  const method = methodOf(p, n);
  return method !== undefined && (MATCHERS.has(method) || SELECTORS.has(method));
}

/** 整句就是这几个词的也锁住：代码照这几个词判断。选择器里取属性的值，如 [aria-label="详情"] 的「详情」 */
export function judgedWords(files: Iterable<Parsed>): Set<string> {
  const words = new Set<string>();
  for (const f of files)
    for (const s of f.slots) {
      if (s.vars.length > 0 || !judged(s)) continue;
      const word = s.gaps[0]!.text;
      words.add(word);
      const { n, p } = usedIn(s.node);
      if (SELECTORS.has(methodOf(p, n) ?? ''))
        for (const m of word.matchAll(/=\s*(["'])(.*?)\1/g)) words.add(m[2]!);
    }
  return words;
}

export const isLocked = (s: Slot, words: ReadonlySet<string>): boolean =>
  judged(s) || (s.vars.length === 0 && words.has(s.gaps[0]!.text));

/* ---------- 列给用户的 ---------- */

const COPY_NAMES = new Set([
  'label',
  'title',
  'desc',
  'description',
  'blurb',
  'note',
  'unit',
  'placeholder',
  'hint',
  'aria-label',
  'alt',
]);

/** 是 label、title 这类属性、对象键的值（含三元、?? 的一支） */
function isNamedCopy(s: Slot): boolean {
  if (ts.isJsxAttribute(s.node)) return COPY_NAMES.has(s.node.name.getText());
  let { n, p } = usedIn(s.node);
  while (
    (ts.isBinaryExpression(p) &&
      [
        ts.SyntaxKind.QuestionQuestionToken,
        ts.SyntaxKind.BarBarToken,
        ts.SyntaxKind.AmpersandAmpersandToken,
      ].includes(p.operatorToken.kind)) ||
    ts.isJsxExpression(p)
  )
    ({ n, p } = usedIn(p));
  if (ts.isJsxAttribute(p)) return COPY_NAMES.has(p.name.getText());
  if (!ts.isPropertyAssignment(p) || p.initializer !== n) return false;
  return COPY_NAMES.has(isLiteral(p.name) ? p.name.text : p.name.getText());
}

export function isListed(s: Slot): boolean {
  // 正则不是给人看的字
  if (isPattern(usedIn(s.node).p)) return false;
  if (s.gaps.some((g) => HAN.test(g.text))) return true;
  if (!s.gaps.some((g) => /\p{L}/u.test(g.text))) return false;
  return s.kind === 'jsx' || isNamedCopy(s);
}

/* ---------- 变量、所在的代码 ---------- */

const codeOf = (p: Parsed, v: Var): string => {
  const code = p.text.slice(v.start, v.end).trim();
  return v.element || !ts.isJsxExpression(v.node) ? code : code.slice(1, -1).trim();
};

/** 能照原样写进输入框的源代码：短，不带花括号，也不带字（带了的话用户会直接去改里面的字） */
const isPlain = (code: string) => code.length <= 20 && !/[{}\n'"`]/.test(code) && !HAN.test(code);

/** 变量在输入框里的写法：不重名，也不和这一句原有的字撞上 */
export function labelsOf(p: Parsed, s: Slot): string[] {
  const shown = s.gaps.map((g) => g.text);
  const used = new Set<string>();
  const taken = (l: string) => used.has(l) || shown.some((t) => t.includes(l));
  return s.vars.map((v) => {
    const code = codeOf(p, v);
    let label = `{${code}}`;
    if (v.element || !isPlain(code) || taken(label)) {
      let i = 1;
      while (taken(`{变量 ${i}}`)) i++;
      label = `{变量 ${i}}`;
    }
    used.add(label);
    return label;
  });
}

/** labels 照底稿的变量排，code 取现在的源代码；parts 是现在的字 */
export function varsOf(
  labels: readonly string[],
  now: Parsed,
  slot: Slot,
  parts: readonly Part[],
): Entry['vars'] {
  const order = parts.flatMap((x) => (typeof x === 'string' ? [] : [x.v]));
  return labels.map((label, v) => ({ label, code: codeOf(now, slot.vars[order.indexOf(v)]!) }));
}

const CONTEXT_LINES = 16;

/** 这一句所在的几行，去掉共同的缩进 */
export function whereIs(p: Parsed, s: Slot): { line: number; context: string } {
  const lineAt = (at: number) => p.sf.getLineAndCharacterOfPosition(at).line;
  const from = lineAt(s.node.getStart(p.sf));
  const to = lineAt(s.node.end);
  const starts = p.sf.getLineStarts();
  const lines = p.text
    .slice(starts[from], starts[to + 1])
    .trimEnd()
    .split('\n');
  const indent = Math.min(
    ...lines.filter((l) => l.trim() !== '').map((l) => l.length - l.trimStart().length),
  );
  const shown = lines.slice(0, CONTEXT_LINES).map((l) => l.slice(indent));
  if (lines.length > CONTEXT_LINES) shown.push('…');
  // 行号指到字的那一行，不是标签的那一行
  const text = s.gaps.find((g) => g.text.trim() !== '') ?? s.gaps[0]!;
  const skip = p.text.slice(text.start, text.end).search(/\S/);
  return { line: lineAt(text.start + Math.max(skip, 0)) + 1, context: shown.join('\n') };
}

/* ---------- 一样的字 ---------- */

/** 只看字、不看变量是什么 */
export const textKey = (parts: readonly Part[]): string =>
  parts.map((p) => (typeof p === 'string' ? p : '\0')).join('');

const LONG = 4;
const long = (t: string) => [...t.replaceAll('\0', '').trim()].length >= LONG;

/** 核心服务里的字 → 在哪几个文件 */
export function serviceIndex(files: Iterable<Parsed>): (parts: readonly Part[]) => string[] {
  const at = new Map<string, Set<string>>();
  for (const f of files)
    for (const s of f.slots) {
      const key = textKey(partsOf(s));
      if (!long(key)) continue;
      const set = at.get(key) ?? new Set();
      at.set(key, set.add(f.file));
    }
  return (parts) => [...(at.get(textKey(parts)) ?? [])];
}

/** 是用例的标题 */
function isTestTitle(s: Slot): boolean {
  const p = s.node.parent;
  return (
    !!p &&
    ts.isCallExpression(p) &&
    p.arguments[0] === s.node &&
    /^(it|describe|test)\b/.test(p.expression.getText())
  );
}

/** 测试里提到这一句的地方：一模一样的，或者有 4 个字以上的一段包含在测试的字里 */
export function testIndex(files: Iterable<Parsed>): (parts: readonly Part[]) => Entry['tests'] {
  const literals: { key: string; texts: string[]; file: string; line: number }[] = [];
  for (const f of files)
    for (const s of f.slots) {
      if (isTestTitle(s)) continue;
      const parts = partsOf(s);
      const texts = parts.filter((p) => typeof p === 'string');
      const line = f.sf.getLineAndCharacterOfPosition(s.node.getStart(f.sf)).line + 1;
      if (texts.length > 0) literals.push({ key: textKey(parts), texts, file: f.file, line });
    }
  const found = new Map<string, Entry['tests']>();
  return (parts) => {
    const key = textKey(parts);
    const known = found.get(key);
    if (known) return known;
    const segments = parts.flatMap((p) => (typeof p === 'string' && long(p) ? [p.trim()] : []));
    const hits = new Map<string, Entry['tests'][number]>();
    for (const l of literals)
      if (l.key === key || segments.some((g) => l.texts.some((t) => t.includes(g))))
        hits.set(`${l.file}:${l.line}`, { file: l.file, line: l.line });
    const out = [...hits.values()];
    found.set(key, out);
    return out;
  };
}
