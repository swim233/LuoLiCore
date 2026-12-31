/* 样式检查的判断逻辑：给一段样式，报出字号、字重、圆角、间距里不在刻度（packages/ui/src/tokens.css 的「刻度」）里的写法；
   再拿报出来的和「基线清单」比：不许比清单多，某一条比清单少了也算不过（提示去更新清单），清单只会变小。
   这里只有纯函数，不读文件、不退出进程；读文件、打印、退出码在 check-css.ts。 */

/** 一处不合：哪个文件第几行、哪个属性、写了什么值、为什么不合 */
export interface Violation {
  file: string;
  line: number;
  prop: string;
  value: string;
  reason: string;
}

/** 基线清单的一条：某个文件里某个属性写了某个值，现有几处；note 写为什么清不掉（改到刻度上会怎样） */
export interface BaselineEntry {
  file: string;
  prop: string;
  value: string;
  count: number;
  note?: string;
}

/* ---------- 刻度 ----------
   间距的档、字重在这里另写了一份，不读 tokens.css：tokens.css 里改了间距的档（--ll-space-…），这里要一起改；
   字重的四档只写在这里。字号、圆角只认变量名（--ll-text-…、--ll-radius-…），不看值 */

/** 间距的档（px），负的也算 */
const SPACE_SCALE = [0, 1, 2, 3, 4, 5, 6, 8, 10, 12, 14, 16, 18, 20, 24, 28, 32, 36, 48];
/** 字重 */
const WEIGHTS = [400, 500, 600, 700];

const SPACING_PROPS = new Set([
  'padding',
  'padding-top',
  'padding-right',
  'padding-bottom',
  'padding-left',
  'padding-block',
  'padding-inline',
  'padding-block-start',
  'padding-block-end',
  'padding-inline-start',
  'padding-inline-end',
  'margin',
  'margin-top',
  'margin-right',
  'margin-bottom',
  'margin-left',
  'margin-block',
  'margin-inline',
  'margin-block-start',
  'margin-block-end',
  'margin-inline-start',
  'margin-inline-end',
  'gap',
  'row-gap',
  'column-gap',
  'grid-gap',
  'grid-row-gap',
  'grid-column-gap',
  'scroll-padding',
  'scroll-padding-top',
  'scroll-padding-right',
  'scroll-padding-bottom',
  'scroll-padding-left',
  'scroll-padding-block',
  'scroll-padding-inline',
  'scroll-padding-block-start',
  'scroll-padding-block-end',
  'scroll-padding-inline-start',
  'scroll-padding-inline-end',
  'scroll-margin',
  'scroll-margin-top',
  'scroll-margin-right',
  'scroll-margin-bottom',
  'scroll-margin-left',
  'scroll-margin-block',
  'scroll-margin-inline',
  'scroll-margin-block-start',
  'scroll-margin-block-end',
  'scroll-margin-inline-start',
  'scroll-margin-inline-end',
  'inset',
  'inset-block',
  'inset-inline',
  'inset-block-start',
  'inset-block-end',
  'inset-inline-start',
  'inset-inline-end',
]);
const RADIUS_PROPS = new Set([
  'border-radius',
  'border-top-left-radius',
  'border-top-right-radius',
  'border-bottom-left-radius',
  'border-bottom-right-radius',
  'border-start-start-radius',
  'border-start-end-radius',
  'border-end-start-radius',
  'border-end-end-radius',
]);

const CSS_WIDE = new Set(['inherit', 'initial', 'unset', 'revert', 'revert-layer']);
const RELATIVE_UNITS = new Set(['em', '%']);

/* ---------- 把样式拆成一条条声明 ---------- */

interface Decl {
  prop: string;
  value: string;
  line: number;
}

/** 注释换成同样长的空格（换行留着，行号不变）；字符串里的 / * 不算注释 */
function blankComments(css: string): string {
  let out = '';
  let i = 0;
  let quote = '';
  while (i < css.length) {
    const c = css[i];
    if (quote) {
      out += c;
      if (c === '\\') out += css[++i] ?? '';
      else if (c === quote) quote = '';
      i++;
    } else if (c === '"' || c === "'") {
      quote = c;
      out += c;
      i++;
    } else if (c === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2);
      const stop = end < 0 ? css.length : end + 2;
      out += css.slice(i, stop).replace(/[^\n]/g, ' ');
      i = stop;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

/** 按 ; { } 切开（括号和引号里的不算），一段以 { 结尾的是选择器或 @ 规则的头，不是声明 */
export function declarations(css: string): Decl[] {
  const text = blankComments(css);
  // 第 n 行从 lineStarts[n - 1] 开始
  const lineStarts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') lineStarts.push(i + 1);
  const lineAt = (index: number) => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid] <= index) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
  const out: Decl[] = [];
  let start = 0;
  let depth = 0;
  let quote = '';
  const flush = (end: number, closer: string) => {
    if (closer !== '{') {
      const seg = text.slice(start, end);
      const m = /^(\s*)(-{0,2}[a-zA-Z][\w-]*)\s*:\s*([\s\S]*?)\s*$/.exec(seg);
      if (m) {
        out.push({
          prop: m[2].toLowerCase(),
          value: m[3].replace(/\s*!important\s*$/i, '').replace(/\s+/g, ' '),
          line: lineAt(start + m[1].length),
        });
      }
    }
    start = end + 1;
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = '';
      continue;
    }
    if (c === '"' || c === "'") quote = c;
    else if (c === '(') depth++;
    else if (c === ')') depth = Math.max(0, depth - 1);
    else if (depth === 0 && (c === ';' || c === '{' || c === '}')) flush(i, c);
  }
  flush(text.length, ';');
  return out;
}

/* ---------- 把值拆成一个个记号 ---------- */

/** 在最外层按空白、逗号切开；calc 里（ops 为真）把 * / 也单独切出来；括号、引号里的不切 */
function tokenize(s: string, ops = false): string[] {
  const out: string[] = [];
  let cur = '';
  let depth = 0;
  const push = () => {
    if (cur) out.push(cur);
    cur = '';
  };
  for (const c of s) {
    if (c === '(') depth++;
    if (c === ')') depth = Math.max(0, depth - 1);
    if (depth === 0 && (/\s/.test(c) || c === ',')) push();
    else if (depth === 0 && c === '/') {
      push();
      out.push('/');
    } else if (depth === 0 && ops && c === '*') {
      push();
      out.push('*');
    } else cur += c;
  }
  push();
  return out;
}

const NUMBER_RE = /^([-+]?(?:\d+\.?\d*|\.\d+))(%|[a-zA-Z]+)?$/;

/** var(--名字, 备用值) 拆成名字和备用值 */
function parseVar(token: string): { name: string; fallback: string | null } | null {
  const m = /^var\(\s*(--[\w-]+)\s*(?:,([\s\S]*))?\)$/i.exec(token);
  return m ? { name: m[1], fallback: m[2] === undefined ? null : m[2].trim() } : null;
}
function parseFn(token: string): { name: string; args: string } | null {
  const m = /^([a-zA-Z-]+)\(([\s\S]*)\)$/.exec(token);
  return m ? { name: m[1].toLowerCase(), args: m[2] } : null;
}

/* ---------- 四样的判断：返回不合的原因，合的返回 null ---------- */

/** 每一项属性的判断规则：数字加单位、变量、关键字、别的函数各怎么算 */
interface Rules {
  /** 带单位的数（含 %）；inCalc 为真时是 calc() 等里面的 */
  length(num: number, unit: string, text: string, inCalc: boolean): string | null;
  /** 不带单位的数；inCalc 为真时是乘数、除数 */
  number(num: number, text: string, inCalc: boolean): string | null;
  variable(name: string, text: string): string | null;
  ident(text: string): string | null;
}

/** 把一个记号交给 rules 判断；calc()、min()、max()、clamp() 往里一层一层查，env() 不查 */
function judge(token: string, rules: Rules, inCalc: boolean, bad: string[]): void {
  const push = (why: string | null) => {
    if (why && !bad.includes(why)) bad.push(why);
  };
  if (token === '/' || token === '*') return;
  const v = parseVar(token);
  if (v) {
    push(rules.variable(v.name, token));
    if (v.fallback) for (const t of tokenize(v.fallback, true)) judge(t, rules, inCalc, bad);
    return;
  }
  const fn = parseFn(token);
  if (fn) {
    if (fn.name === 'env') return;
    if (['calc', 'min', 'max', 'clamp'].includes(fn.name)) {
      for (const t of tokenize(fn.args, true)) judge(t, rules, true, bad);
      return;
    }
    push(`不认识的写法 ${token}`);
    return;
  }
  const n = NUMBER_RE.exec(token);
  if (n) {
    const num = Number(n[1]);
    if (n[2]) push(rules.length(num, n[2].toLowerCase(), token, inCalc));
    else push(rules.number(num, token, inCalc));
    return;
  }
  if (inCalc && (token === '+' || token === '-')) return;
  push(rules.ident(token.toLowerCase()));
}

const fontSizeRules: Rules = {
  length: (num, unit, text) => {
    if (RELATIVE_UNITS.has(unit)) return null;
    if (num === 0) return null;
    return `字号 ${text} 写死了`;
  },
  number: (num, text, inCalc) => (inCalc || num === 0 ? null : `字号 ${text} 没有单位`),
  variable: (name, text) =>
    /^--ll-text-[\w-]+$/.test(name) || name === '--ll-bubble-text' ? null : `${text} 不是字号变量`,
  ident: (text) => (CSS_WIDE.has(text) ? null : `字号 ${text} 不在允许的写法里`),
};

const radiusRules: Rules = {
  length: (num, unit, text, inCalc) => {
    if (num === 0 || (unit === '%' && num === 50)) return null;
    return `圆角 ${text} ${inCalc ? '混在 calc() 里' : '写死了'}`;
  },
  number: (num, text, inCalc) => (inCalc || num === 0 ? null : `圆角 ${text} 没有单位`),
  variable: (name, text) =>
    /^--ll-radius-[\w-]+$/.test(name) || /^--ll-bubble-radius(-tail)?$/.test(name)
      ? null
      : `${text} 不是圆角变量`,
  ident: (text) => (CSS_WIDE.has(text) ? null : `圆角 ${text} 不在允许的写法里`),
};

const spacingRules: Rules = {
  length: (num, unit, text) => {
    if (unit === '%') return null;
    if (unit === 'px' && SPACE_SCALE.includes(Math.abs(num))) return null;
    if (num === 0) return null;
    return `间距 ${text} 不在刻度里`;
  },
  number: (num, text, inCalc) => (inCalc || num === 0 ? null : `间距 ${text} 没有单位`),
  variable: () => null,
  ident: (text) =>
    text === 'auto' || text === 'normal' || CSS_WIDE.has(text)
      ? null
      : `间距 ${text} 不在允许的写法里`,
};

const weightRules: Rules = {
  length: (_n, _u, text) => `字重 ${text} 带了单位`,
  number: (num, text) => (WEIGHTS.includes(num) ? null : `字重 ${text} 不在 400、500、600、700 里`),
  variable: (name, text) => (/^--ll-/.test(name) ? null : `${text} 不是设计变量`),
  ident: (text) =>
    text === 'normal' || text === 'bold' || CSS_WIDE.has(text)
      ? null
      : `字重 ${text} 不在允许的写法里`,
};

const SCALE_HINT = {
  'font-size': '字号只能用 var(--ll-text-…)、气泡和大数字的专用变量、inherit，或相对单位（em、%）',
  'font-weight': '字重只能是 400、500、600、700（normal、bold 算 400、700）',
  radius: '圆角只能用 var(--ll-radius-…)、0、50%、inherit，或由这些拼成的 calc()',
  spacing: `间距只能落在刻度里（${SPACE_SCALE.join('、')}，负的也算），或用变量、auto、百分比、calc()`,
};

/** 一条声明里不合的原因（一条声明可以有几处），都合时返回 null */
function judgeValue(value: string, rules: Rules, hint: string, slashOk: boolean): string | null {
  const bad: string[] = [];
  for (const t of tokenize(value)) {
    if (t === '/') {
      if (!slashOk) bad.push('多了一个 /');
      continue;
    }
    judge(t, rules, false, bad);
  }
  return bad.length ? `${bad.join('；')}。${hint}` : null;
}

/** font 简写：取出字号和字重来查（字号是 / 前面那个带长度的记号，字重是它前面的数字或 bold） */
function judgeFont(value: string): string | null {
  const tokens = tokenize(value);
  if (tokens.length === 1 && CSS_WIDE.has(tokens[0].toLowerCase())) return null;
  const why: string[] = [];
  for (const t of tokens) {
    if (t === '/') break;
    const n = NUMBER_RE.exec(t);
    const isSize =
      (n && n[2]) || (parseVar(t) && /^--ll-text-|^--ll-bubble-text$/.test(parseVar(t)!.name));
    if (n && !n[2]) {
      const w = judgeValue(t, weightRules, SCALE_HINT['font-weight'], false);
      if (w) why.push(w);
    } else if (t.toLowerCase() === 'bold' || t.toLowerCase() === 'normal') {
      // 字重或样式的关键字：都合
    } else if (isSize || /^[\d.]/.test(t)) {
      const w = judgeValue(t, fontSizeRules, SCALE_HINT['font-size'], false);
      if (w) why.push(w);
      break;
    }
  }
  return why.length ? why.join(' ') : null;
}

/** 查一个文件里的样式，返回不合的地方 */
export function checkCss(file: string, css: string): Violation[] {
  const out: Violation[] = [];
  for (const d of declarations(css)) {
    let reason: string | null = null;
    if (d.prop === 'font-size')
      reason = judgeValue(d.value, fontSizeRules, SCALE_HINT['font-size'], false);
    else if (d.prop === 'font-weight')
      reason = judgeValue(d.value, weightRules, SCALE_HINT['font-weight'], false);
    else if (d.prop === 'font') reason = judgeFont(d.value);
    else if (RADIUS_PROPS.has(d.prop))
      reason = judgeValue(d.value, radiusRules, SCALE_HINT.radius, true);
    else if (SPACING_PROPS.has(d.prop))
      reason = judgeValue(d.value, spacingRules, SCALE_HINT.spacing, false);
    if (reason) out.push({ file, line: d.line, prop: d.prop, value: d.value, reason });
  }
  return out;
}

/* ---------- 基线清单 ---------- */

const keyOf = (e: { file: string; prop: string; value: string }) =>
  `${e.file}\u0000${e.prop}\u0000${e.value}`;

/** 报出来的不合，按「文件、属性、值」合并成清单：现有几处记几处，排好序 */
export function toBaseline(violations: Violation[]): BaselineEntry[] {
  const map = new Map<string, BaselineEntry>();
  for (const v of violations) {
    const k = keyOf(v);
    const e = map.get(k);
    if (e) e.count++;
    else map.set(k, { file: v.file, prop: v.prop, value: v.value, count: 1 });
  }
  return [...map.values()].sort(
    (a, b) =>
      a.file.localeCompare(b.file) ||
      a.prop.localeCompare(b.prop) ||
      a.value.localeCompare(b.value),
  );
}

export interface Comparison {
  /** 比清单多的：这些条目现有的每一处（清单里没有，或者记的处数少了） */
  extra: { entry: BaselineEntry; recorded: number; places: Violation[] }[];
  /** 比清单少的：清单里记着、现在没有或只有更少几处 */
  fewer: { entry: BaselineEntry; actual: number }[];
}

/** 拿现在报出来的和清单比 */
export function compareBaseline(violations: Violation[], baseline: BaselineEntry[]): Comparison {
  const recorded = new Map(baseline.map((e) => [keyOf(e), e]));
  const now = new Map<string, Violation[]>();
  for (const v of violations) {
    const k = keyOf(v);
    const list = now.get(k);
    if (list) list.push(v);
    else now.set(k, [v]);
  }
  const extra: Comparison['extra'] = [];
  const fewer: Comparison['fewer'] = [];
  for (const [k, places] of now) {
    const r = recorded.get(k);
    const n = r ? r.count : 0;
    if (places.length > n) {
      const v = places[0];
      extra.push({
        entry: { file: v.file, prop: v.prop, value: v.value, count: places.length },
        recorded: n,
        places,
      });
    }
  }
  for (const [k, r] of recorded) {
    const actual = now.get(k)?.length ?? 0;
    if (actual < r.count) fewer.push({ entry: r, actual });
  }
  return { extra, fewer };
}

/** 比较的结果写成报错：一行一处，写文件、行号、属性、值、为什么不合；清单变少了的另写一行。没有问题时返回空数组 */
export function formatComparison(c: Comparison): string[] {
  const lines: string[] = [];
  for (const { recorded, places } of c.extra) {
    const note =
      recorded === 0 ? '清单里没有' : `清单里只记了 ${recorded} 处，现在有 ${places.length} 处`;
    for (const v of places)
      lines.push(`${v.file}:${v.line}: ${v.prop}: ${v.value} — ${v.reason}（${note}）`);
  }
  for (const { entry, actual } of c.fewer)
    lines.push(
      `清单要更新：${entry.file} 的 ${entry.prop}: ${entry.value} 清单里记着 ${entry.count} 处，现在只有 ${actual} 处（运行 pnpm css:baseline 重写清单）`,
    );
  return lines;
}

export interface UpdatePlan {
  /** 新清单；有新增时为 null（不许写） */
  entries: BaselineEntry[] | null;
  /** 新清单比旧清单多出来的条目（旧清单存在时不许有） */
  additions: BaselineEntry[];
}

/** 重写清单：旧清单存在时，只许变小（不许多出条目、不许某条的处数变多），留下的条目带着旧清单里的说明；没有旧清单（第一次生成）时照现状写 */
export function planUpdate(violations: Violation[], old: BaselineEntry[] | null): UpdatePlan {
  const entries = toBaseline(violations);
  if (!old) return { entries, additions: [] };
  const oldMap = new Map(old.map((e) => [keyOf(e), e]));
  const additions = entries.filter((e) => e.count > (oldMap.get(keyOf(e))?.count ?? 0));
  if (additions.length) return { entries: null, additions };
  return {
    entries: entries.map((e) => {
      const note = oldMap.get(keyOf(e))?.note;
      return note ? { ...e, note } : e;
    }),
    additions,
  };
}

/** 清单里没有写说明的条目：清不掉的每一条都要写明为什么清不掉 */
export function unexplained(baseline: BaselineEntry[]): BaselineEntry[] {
  return baseline.filter((e) => !e.note?.trim());
}

/** 没有说明的条目写成报错：一条一行 */
export function formatUnexplained(entries: BaselineEntry[]): string[] {
  return entries.map(
    (e) => `清单里没有说明：${e.file} 的 ${e.prop}: ${e.value}（写上为什么清不掉，或者改到刻度上）`,
  );
}

/** 清单的文件格式：一条一行，改动一眼看得出 */
export function serializeBaseline(entries: BaselineEntry[]): string {
  if (!entries.length) return '[]\n';
  return `[\n${entries.map((e) => `  ${JSON.stringify(e)}`).join(',\n')}\n]\n`;
}

export function parseBaseline(text: string): BaselineEntry[] {
  const data: unknown = JSON.parse(text);
  if (!Array.isArray(data)) throw new Error('清单要是一个数组');
  return data.map((e: unknown) => {
    const o = e as Partial<BaselineEntry>;
    if (
      typeof o.file !== 'string' ||
      typeof o.prop !== 'string' ||
      typeof o.value !== 'string' ||
      typeof o.count !== 'number' ||
      (o.note !== undefined && typeof o.note !== 'string')
    )
      throw new Error(`清单里有一条写得不对：${JSON.stringify(e)}`);
    const entry: BaselineEntry = { file: o.file, prop: o.prop, value: o.value, count: o.count };
    if (o.note !== undefined) entry.note = o.note;
    return entry;
  });
}
