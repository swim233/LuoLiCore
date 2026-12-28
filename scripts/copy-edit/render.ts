/* 文案编辑器：从底稿和改动表算出写回的全文，排版，再核对一遍。不读不写源文件。 */
import * as prettier from 'prettier';
import type { Part } from '../../src/web/dev/copy/api.js';
import { SyntaxProblem, canon, parse, partsOf } from './scan.js';
import type { Gap, Parsed, Slot } from './scan.js';

/** 新的字不合格，没有写；message 给用户看 */
export class Invalid extends Error {}

export type Edits = ReadonlyMap<number, readonly Part[]>;

/* ---------- 新的字怎么写成源代码 ---------- */

/** 看不见的字符：控制字符，和 ESLint 不许直接写在代码里的几种空白 */
const HIDDEN =
  // eslint-disable-next-line no-control-regex
  /[\x00-\x1f\x7f-\xa0\u1680\u180e\u2000-\u200b\u2028\u2029\u202f\u205f\u3000\ufeff]/;
const NAMED: Record<string, string> = { '\n': '\\n', '\r': '\\r', '\t': '\\t' };
const escapeHidden = (t: string) =>
  t.replace(
    new RegExp(HIDDEN, 'g'),
    (c) => NAMED[c] ?? `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );

const quoted = (t: string) => `'${escapeHidden(t.replace(/[\\']/g, '\\$&'))}'`;

/** 在 JSX 里能不能不加引号直接写。连着的空格 prettier 会并成一个，也不行 */
const plainInJsx = (t: string) => !/[{}<>&\\]| {2}/.test(t) && !HIDDEN.test(t);

const attrText = (t: string) =>
  plainInJsx(t) && !/["']|^ | $/.test(t) ? `"${t}"` : `{${quoted(t)}}`;

function templateText(t: string, rawBreaks: boolean): string {
  const safe = t.replace(/\\|`|\$(?=\{)/g, '\\$&');
  return rawBreaks ? safe.split('\n').map(escapeHidden).join('\n') : escapeHidden(safe);
}

/** JSX 一句里的一段字：换行和注释照原来的留着，折行交给 prettier。mark：没有字时写 {''} */
function jsxText(old: string, comments: readonly string[], t: string, mark: boolean): string {
  const head = /^\s*\n\s*/.exec(old)?.[0] ?? '';
  const tail = /\s*\n\s*$/.exec(old.slice(head.length))?.[0] ?? '';
  const note = comments.map((c) => (t.startsWith(' ') ? c : `${c}\n`)).join('');
  if (t === '') return head + note + (mark ? "{''}" : '') + tail;
  if (!plainInJsx(t)) return `${head}${note}{${quoted(t)}}${tail}`;
  // 首尾的空格挨着换行会被 JSX 折掉，那一头就不留换行
  return (t.startsWith(' ') && !note ? '' : head) + note + t + (t.endsWith(' ') ? '' : tail);
}

/* ---------- 全文 ---------- */

/** 把字和变量交替的一串拆成变量之间的各段字，比变量多一段 */
function gapTexts(parts: readonly Part[]): string[] {
  const out = [''];
  for (const p of parts) {
    if (typeof p === 'string') out[out.length - 1] += p;
    else out.push('');
  }
  return out;
}

/** 只换改了的位那几段，别的照抄；还没有排版 */
export function render(p: Parsed, edits: Edits): string {
  const source = (a: { start: number; end: number }) => p.text.slice(a.start, a.end);
  const copy = (start: number, end: number, from: number): string => {
    let out = '';
    let at = start;
    for (let i = from; i < p.slots.length; i++) {
      const s = p.slots[i]!;
      if (s.start < at) continue;
      if (s.start >= end) break;
      out += p.text.slice(at, s.start) + write(s);
      at = s.end;
    }
    return out + p.text.slice(at, end);
  };
  const write = (s: Slot): string => {
    const parts = edits.get(s.n) ?? partsOf(s);
    const texts = gapTexts(parts);
    const vars = parts.flatMap((x) => (typeof x === 'string' ? [] : [s.vars[x.v]!]));
    const rawBreaks = s.kind === 'template' && s.gaps.some((g) => source(g).includes('\n'));
    // JSX 的一句里一个字都不剩了：在原来头一段有字的那里留一个 {''}，它才仍是一个位
    const mark = texts.every((t) => t === '') ? s.gaps.find((g) => g.text !== '') : undefined;
    const gap = (old: Gap, t: string): string => {
      if (old.text === t) return source(old);
      if (s.kind === 'template') return templateText(t, rawBreaks);
      if (s.kind === 'jsx') return jsxText(source(old), old.comments, t, old === mark);
      if (s.kind === 'attr') return attrText(t);
      const tick = source(old).startsWith('`');
      return tick ? `\`${templateText(t, source(old).includes('\n'))}\`` : quoted(t);
    };
    let out = '';
    texts.forEach((t, i) => {
      out += gap(s.gaps[i]!, t);
      const v = vars[i];
      if (!v) return;
      const code = copy(v.start, v.end, s.n + 1);
      out += s.kind === 'template' ? `\${${code}}` : code;
    });
    return s.kind === 'template' ? `\`${out}\`` : out;
  };
  return copy(0, p.text.length, 0);
}

/** 写回的全文；order 的第 i 项：写回的全文里第 i 个位，是底稿里的第几个 */
export interface Built {
  now: Parsed;
  order: number[];
}

/**
 * 算出写回的全文并核对：重新读一遍，位的个数、次序、每个位的字，和除此以外的语法树，都要和预期一样，
 * 不一样就抛 Invalid。path 是文件的绝对路径，用来找 prettier 的配置
 */
export async function build(base: Parsed, edits: Edits, path: string): Promise<Built> {
  if (edits.size === 0) return { now: base, order: base.slots.map((s) => s.n) };
  const want = canon(base, edits);
  let now: Parsed;
  try {
    const config = await prettier.resolveConfig(path, { editorconfig: true });
    const text = await prettier.format(render(base, edits), { ...config, filepath: path });
    // 写到磁盘上再读回来的样子：落单的半个字符会变
    now = parse(base.file, Buffer.from(text, 'utf8').toString('utf8'));
  } catch (e) {
    // prettier 报语法错误时也是 SyntaxError
    if (e instanceof SyntaxProblem || e instanceof SyntaxError) throw new Invalid(REFUSED);
    throw e;
  }
  const got = canon(now);
  if (got.tree !== want.tree || got.order.length !== want.order.length) throw new Invalid(REFUSED);
  return { now, order: want.order };
}

const REFUSED = '写回后的代码与预期不符，未保存。';

/** 用户交来的一句：合并挨着的字、去掉空的字，检查变量正好各出现一次；labels 是各个变量在输入框里的写法。
    没有变量、只有空白的算空的，回 [] */
export function checkParts(input: unknown, labels: readonly string[]): Part[] {
  const parts: Part[] = [];
  const seen = labels.map(() => 0);
  if (!Array.isArray(input)) throw new Invalid('请求内容无效');
  for (const p of input as unknown[]) {
    if (typeof p === 'string') {
      const last = parts.length - 1;
      if (typeof parts[last] === 'string') parts[last] += p;
      else if (p !== '') parts.push(p);
      continue;
    }
    const v = (p as { v?: unknown } | null)?.v;
    if (typeof v !== 'number' || seen[v] === undefined) throw new Invalid('请求内容无效');
    seen[v]++;
    parts.push({ v });
  }
  const lost = seen.indexOf(0);
  if (lost >= 0) throw new Invalid(`缺少变量 ${labels[lost]}`);
  const twice = seen.findIndex((n) => n > 1);
  if (twice >= 0) throw new Invalid(`变量 ${labels[twice]} 重复`);
  return parts.some((p) => typeof p === 'object' || p.trim() !== '') ? parts : [];
}

const NBSP = '\u00a0';

/**
 * 原文里挨着变量、在一句开头结尾的不换行空格，新文的同一个位置写成了普通空格，就换回来。
 * 两种空格在输入框里看不出区别，整句重打就变成普通的，在标签里挨着变量时不显示
 */
export function keepNbsp(parts: readonly Part[], original: readonly Part[]): Part[] {
  /** 原文里挨着这个变量的字；没有变量就是一句的开头、结尾。side：1 是它后面的，-1 是它前面的 */
  const hadBeside = (near: Part | undefined, side: 1 | -1): string => {
    const v = typeof near === 'object' ? near.v : undefined;
    const at = original.findIndex((p) => typeof p === 'object' && p.v === v);
    const had = v === undefined ? original.at(side === 1 ? 0 : -1) : original[at + side];
    return typeof had === 'string' ? had : '';
  };
  return parts.map((p, i) => {
    if (typeof p === 'object') return p;
    const head = /^[ \u00a0]*/.exec(hadBeside(parts[i - 1], 1))![0];
    const tail = /[ \u00a0]*$/.exec(hadBeside(parts[i + 1], -1))![0];
    return p
      .replace(/^[ \u00a0]+/, (run) =>
        run.replace(/ /g, (c, k: number) => (head[k] === NBSP ? NBSP : c)),
      )
      .replace(/[ \u00a0]+$/, (run) =>
        run.replace(/ /g, (c, k: number) => (tail.at(k - run.length) === NBSP ? NBSP : c)),
      );
  });
}
