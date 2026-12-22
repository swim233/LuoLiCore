import { describe, expect, it } from 'vitest';
import uiPackage from '../package.json';
import { ENTRIES, HOME } from './entries';
import { ENTRY_ID_LIST } from './entry-ids';
import { initialValues } from './lib/demo';
import { LINE_MAX, lineWidth, lit } from './pages/jsx';
import type { Control, Values } from './pages/types';

/* 条目清单和页面定义之间对得上的地方：类型检查查的是「写了不存在的」「组件条目漏了页面定义」，这里查「清单和 id 表一致」「定义里引的东西都在」「用初始值真能跑出用法」
   「调节里每一种取值的组合都放得进用法那一栏、引入和用法对得上」 */
const withPage = ENTRIES.flatMap((e) => (e.page ? [{ entry: e, page: e.page }] : []));
const wholes = ENTRIES.filter((e) => e.Whole);

/** 文字项除了空和初始值，还要试的更长的字（页面 id → 项的 key → 文字）：用法里这几处的字更长、更容易写满一行；
    初始值是空的项（toast 的标题）也靠它试有字的情况 */
const MORE_TEXT: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>> = {
  dialog: { title: ['清空此会话？'] },
  toast: { title: ['标题'] },
  bubble: { name: ['月亮不睡'] },
  typing: { label: ['输入中'] },
};

/** 查引号转义时填进每个文字项的字 */
const QUOTED = `甲"乙'丙`;

/** 页面里现有的几处对不上（要改就得改用法代码的文字，另行决定），逐处写在这里；别的地方一处都不许有。
    表里的每一条都要真的出现过，改好了就从表里删掉 */
const KNOWN: Readonly<
  Record<
    string,
    { wide?: readonly string[]; unimported?: readonly string[]; unquoted?: readonly string[] }
  >
> = {
  /* 有一行比一栏宽一点 */
  spinner: { wide: ['<Spinner tone="accent" /> 正在请求…'] },
  select: { wide: ["        label: 'demo-chat-fast' },"] },
  'form-field': {
    wide: ['  <Input aria-required size="sm" />', '  <Input aria-required size="md" />'],
  },
  /* 用法里用到了，引入里没写 */
  window: { unimported: ['LitLayers'] },
  /* 右边放的示例控件，引入里只写 SetRow */
  setrow: { unimported: ['Input', 'NumberInput', 'Switch'] },
  /* 用的地方自己的组件（顶栏、输入区、加载中的提示），只是占个位置 */
  pane: { unimported: ['Composer', 'SessionBar'] },
  vlog: { unimported: ['Loading'] },
  /* 文字原样放进引号里的属性，填了引号就截断 */
  switch: { unquoted: [`label="${QUOTED}"`] },
  confirm: { unquoted: [`armedLabel="${QUOTED}"`] },
  empty: {
    unquoted: [`<Empty title="${QUOTED}">`, `title="${QUOTED}"`, `<Empty title="${QUOTED}" flat>`],
  },
  field: { unquoted: [`label="${QUOTED}"`, `hint="${QUOTED}"`] },
  link: { unquoted: [`<Link href="${QUOTED}">`, `href="${QUOTED}"`] },
  title: { unquoted: [`count="${QUOTED}"`] },
  stat: { unquoted: [`label="${QUOTED}"`, `unit="${QUOTED}"`] },
};

/** 一项能取的值：下拉、分段取全部选项，开关取真假，文字取空、初始值和 MORE_TEXT 里的字，滑块取最小、初始、最大 */
function valuesOf(id: string, c: Control): (string | number | boolean)[] {
  switch (c.kind) {
    case 'select':
    case 'seg':
      return c.options.map(([v]) => v);
    case 'switch':
      return [false, true];
    case 'text':
    case 'multiline':
      return [...new Set(['', c.init, ...(MORE_TEXT[id]?.[c.key] ?? [])])];
    case 'slider':
      return [...new Set([c.min, c.init, c.max])];
  }
}

/** 各项取值的全部组合（笛卡尔积） */
function combos(id: string, controls: readonly Control[]): Values[] {
  let all: Values[] = [{}];
  for (const c of controls) {
    const values = valuesOf(id, c);
    all = all.flatMap((v) => values.map((x) => ({ ...v, [c.key]: x })));
  }
  return all;
}

/** 引入里写出来的名字（import { a, b } 和 import type { c } 的花括号里的） */
const importedNames = (imports: string): string[] =>
  [...imports.matchAll(/import\s*(?:type\s*)?\{([^}]*)\}/g)].flatMap((m) =>
    m[1]!
      .split(',')
      .map((n) => n.trim())
      .filter(Boolean),
  );

describe('条目清单', () => {
  it('清单里的条目和 entry-ids.ts 的 id 表一一对上，没有重复', () => {
    const ids = ENTRIES.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect([...ids].sort()).toEqual([...ENTRY_ID_LIST].sort());
  });

  it('MORE_TEXT 里写的页面和项都在，项是文字项', () => {
    for (const [id, keys] of Object.entries(MORE_TEXT))
      for (const key of Object.keys(keys)) {
        const c = ENTRIES.find((e) => e.id === id)?.page?.controls.find((x) => x.key === key);
        expect(c?.kind === 'text' || c?.kind === 'multiline', `${id}.${key}`).toBe(true);
      }
  });

  it('KNOWN 里写的页面都在清单里', () => {
    const ids = new Set<string>(ENTRIES.map((e) => e.id));
    for (const id of Object.keys(KNOWN)) expect(ids.has(id), id).toBe(true);
  });

  it('首页不是条目：#home 不在清单里', () => {
    expect(ENTRIES.map((e) => e.id)).not.toContain(HOME);
  });

  it('整页的条目是变量、刻度、面；别的条目都有页面定义', () => {
    expect(wholes.map((e) => e.id)).toEqual(['tokens', 'scale', 'surfaces']);
    expect(ENTRIES.filter((e) => !e.Whole && !e.page)).toEqual([]);
  });

  it('每个组件条目都有页面定义和「全部状态」，整页的两样都没有', () => {
    for (const { entry } of withPage) expect(entry.States).toBeTypeOf('function');
    for (const e of wholes) {
      expect(e.Whole).toBeTypeOf('function');
      expect(e.States).toBeUndefined();
      expect(e.page).toBeUndefined();
    }
  });
});

type PageEntry = (typeof withPage)[number];

/** 对每一页跑一遍检查，问题收成「页面 id：问题」，一次把所有页面的都报出来；检查里抛错也记在这一页名下 */
function pageProblems(
  check: (
    entry: PageEntry['entry'],
    page: PageEntry['page'],
    report: (text: string) => void,
  ) => void,
): string[] {
  const problems: string[] = [];
  for (const { entry, page } of withPage) {
    const report = (text: string) => problems.push(`${entry.id}：${text}`);
    try {
      check(entry, page, report);
    } catch (error) {
      report(`抛错：${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return problems;
}

describe('页面定义', () => {
  it('相关条目都在清单里，不指向自己', () => {
    const ids = new Set<string>(ENTRIES.map((e) => e.id));
    const problems = pageProblems((entry, page, report) => {
      for (const id of page.related) {
        if (!ids.has(id)) report(`相关条目 ${id} 不在清单里`);
        if (id === entry.id) report('相关条目指向自己');
      }
    });
    expect(problems).toEqual([]);
  });

  it('各项的 key 不重复，滑块的初始值在范围里，下拉分段的初始值是选项之一', () => {
    const problems = pageProblems((_, page, report) => {
      const keys = page.controls.map((c) => c.key);
      if (new Set(keys).size !== keys.length) report(`各项的 key 有重复：${keys.join('、')}`);
      for (const c of page.controls) {
        if (c.kind === 'slider' && !(c.init >= c.min && c.init <= c.max))
          report(`滑块 ${c.key} 的初始值 ${c.init} 不在 ${c.min} 到 ${c.max} 之间`);
        if ((c.kind === 'select' || c.kind === 'seg') && !c.options.some(([v]) => v === c.init))
          report(`${c.key} 的初始值 ${c.init} 不是它的选项`);
      }
    });
    expect(problems).toEqual([]);
  });

  it('预设取的是下拉或分段项；预设圆点的 key 都是这个预设的选项；脚本改的都是有的项，选项值都在选项里', () => {
    const problems = pageProblems((_, page, report) => {
      const byKey = new Map(page.controls.map((c) => [c.key, c]));
      if (page.preset) {
        const c = byKey.get(page.preset);
        if (!c || !('options' in c)) report(`预设取的 ${page.preset} 不是下拉或分段项`);
        else
          for (const key of Object.keys(page.dots ?? {}))
            if (!c.options.some(([v]) => v === key)) report(`预设圆点的 ${key} 不是预设的选项`);
      } else if (page.dots !== undefined) {
        report(`没有预设，却写了预设圆点 ${JSON.stringify(page.dots)}`);
      }
      for (const [i, step] of (page.script ?? []).entries()) {
        if (!(step.wait > 0)) report(`脚本第 ${i + 1} 步的 wait 是 ${step.wait}`);
        for (const [key, value] of Object.entries(step.set ?? {})) {
          const c = byKey.get(key);
          if (!c) report(`脚本第 ${i + 1} 步改了没有的项 ${key}`);
          else if ('options' in c && !c.options.some(([v]) => v === value))
            report(`脚本第 ${i + 1} 步把 ${key} 改成了选项里没有的 ${String(value)}`);
        }
      }
    });
    expect(problems).toEqual([]);
  });

  it('脚本一轮 10 到 16 秒；点一下（click）之前指针得先挪到过某处', () => {
    const problems = pageProblems((_, page, report) => {
      const script = page.script;
      if (!script) return;
      const total = script.reduce((sum, s) => sum + s.wait, 0);
      if (!(total >= 10_000 && total <= 16_000)) report(`脚本一轮 ${total} 毫秒`);
      const firstClick = script.findIndex((s) => s.click);
      if (firstClick >= 0 && !script.slice(0, firstClick + 1).some((s) => s.to !== undefined))
        report(`脚本第 ${firstClick + 1} 步点一下之前，指针没有挪到过任何地方`);
      for (const [i, s] of script.entries())
        if (typeof s.to === 'object' && s.to.at)
          for (const f of s.to.at)
            if (!(f >= 0 && f <= 1)) report(`脚本第 ${i + 1} 步取点的位置 ${f} 不在 0 到 1 之间`);
    });
    expect(problems).toEqual([]);
  });

  it('用初始值和脚本里每一步的值都能跑出用法，引入和用法都不是空的', () => {
    const problems = pageProblems((_, page, report) => {
      const init = initialValues(page.controls);
      let v = init;
      for (const [i, step] of (page.script ?? []).entries()) {
        v = { ...v, ...step.set } as typeof init;
        if (!(page.usage(v).length > 0)) report(`脚本第 ${i + 1} 步的值跑出来的用法是空的`);
      }
      if (!(page.usage(init).length > 0)) report('初始值跑出来的用法是空的');
      if (!(page.imports(init).length > 0)) report('初始值跑出来的引入是空的');
    });
    expect(problems).toEqual([]);
  });

  it('脚本走完一整轮，各项回到初始值（不然每一轮开头会有一次没人点的跳变）', () => {
    const problems = pageProblems((_, page, report) => {
      const init = initialValues(page.controls);
      /* 点下去的效果由组件写回，运行时不读；这里按步骤里写的 result 算 */
      let v = init;
      for (const step of page.script ?? [])
        v = { ...v, ...step.set, ...step.result } as typeof init;
      for (const key of new Set([...Object.keys(init), ...Object.keys(v)]))
        if (!Object.is(v[key], init[key]))
          report(`走完一轮 ${key} 是 ${String(v[key])}，初始值是 ${String(init[key])}`);
    });
    expect(problems).toEqual([]);
  });

  it('用法里用了 useState，引入里就要有它', () => {
    const problems = pageProblems((_, page, report) => {
      const init = initialValues(page.controls);
      const imports = page.imports(init);
      if (page.usage(init).includes('useState(') && !imports.includes('useState'))
        report(`用法里用了 useState，引入是 ${JSON.stringify(imports)}`);
    });
    expect(problems).toEqual([]);
  });

  it('用初始值和脚本里每一步的值，用法的每一行都放得进预览右边那一栏', () => {
    const problems = pageProblems((_, page, report) => {
      const init = initialValues(page.controls);
      const wide = new Set<string>();
      const collect = (values: typeof init) => {
        for (const line of page.usage(values).split('\n'))
          if (lineWidth(line) > LINE_MAX) wide.add(line);
      };
      collect(init);
      let v = init;
      for (const step of page.script ?? []) {
        v = { ...v, ...step.set, ...step.result } as typeof init;
        collect(v);
      }
      for (const line of wide) report(`放不进一栏的行：${line}`);
    });
    expect(problems).toEqual([]);
  });

  it('调节里每一种取值的组合：用法的每一行都放得进预览右边那一栏，引入和用法对得上', () => {
    const all = pageProblems((entry, page, report) => {
      const known = KNOWN[entry.id] ?? {};
      /* 哪一种问题 → 第一次出现时各项的值 */
      const problems = new Map<string, string>();
      const seenWide = new Set<string>();
      const seenUnimported = new Set<string>();
      for (const v of combos(entry.id, page.controls)) {
        const note = (kind: string) => {
          if (!problems.has(kind)) problems.set(kind, JSON.stringify(v));
        };
        const usage = page.usage(v);
        const names = importedNames(page.imports(v));
        for (const line of usage.split('\n')) {
          if (lineWidth(line) <= LINE_MAX) continue;
          seenWide.add(line);
          if (!known.wide?.includes(line)) note(`放不进一栏的行：${line}`);
        }
        for (const n of names)
          if (!new RegExp(`\\b${n}\\b`).test(usage)) note(`引入了没用到的 ${n}`);
        /* 泛型参数（useRef<HTMLDivElement>）不是组件 */
        const used = new Set(
          [...usage.matchAll(/<([A-Z][A-Za-z0-9]*)/g)]
            .map((m) => m[1]!)
            .filter((n) => !n.startsWith('HTML')),
        );
        for (const n of used) {
          if (names.includes(n)) continue;
          seenUnimported.add(n);
          if (!known.unimported?.includes(n)) note(`用了没引入的 ${n}`);
        }
        for (const hook of ['useState', 'useRef'])
          if ((usage.includes(`${hook}(`) || usage.includes(`${hook}<`)) && !names.includes(hook))
            note(`用了 ${hook} 没引入`);
      }
      for (const [kind, v] of problems) report(`${kind}（例：${v}）`);
      for (const l of known.wide ?? [])
        if (!seenWide.has(l)) report(`KNOWN 里这一行已经不超宽了：${l}`);
      for (const n of known.unimported ?? [])
        if (!seenUnimported.has(n)) report(`KNOWN 里这个名字已经引入了：${n}`);
    });
    expect(all).toEqual([]);
  });

  it('文字项里带双引号、单引号时，用法里的属性和字符串不被截断', () => {
    /* 用法里只许两种写法：标签之间的文字（整行就是它，或夹在 > 和 < 之间），或者转义过的字符串 */
    const problems = pageProblems((entry, page, report) => {
      const texts = page.controls.filter((c) => c.kind === 'text' || c.kind === 'multiline');
      if (texts.length === 0) return;
      const fill = Object.fromEntries(texts.map((c) => [c.key, QUOTED]));
      const broken = new Set<string>();
      for (const v of combos(entry.id, page.controls))
        for (const line of page.usage({ ...v, ...fill }).split('\n')) {
          const rest = line.replaceAll(lit(QUOTED), '').replaceAll(`>${QUOTED}<`, '');
          if (rest.includes(QUOTED) && rest.trim() !== QUOTED) broken.add(line.trim());
        }
      const known = KNOWN[entry.id]?.unquoted ?? [];
      for (const line of broken) if (!known.includes(line)) report(`引号没有转义的行：${line}`);
      for (const line of known) if (!broken.has(line)) report(`KNOWN 里这一行已经转义了：${line}`);
    });
    expect(problems).toEqual([]);
  });

  it('引入的 @luoli/ui 路径都是组件库对外给出的', () => {
    const exported = new Set(
      Object.keys(uiPackage.exports).map((key) => `@luoli/ui${key.slice(1)}`),
    );
    const problems = pageProblems((entry, page, report) => {
      const missing = new Set<string>();
      for (const v of combos(entry.id, page.controls))
        for (const m of page.imports(v).matchAll(/from '(@luoli\/ui[^']*)'/g))
          if (!exported.has(m[1]!)) missing.add(m[1]!);
      for (const path of missing) report(`引入了组件库没有给出的 ${path}`);
    });
    expect(problems).toEqual([]);
  });

  it('几张表时每张都写了组件名、名字不重复；每张表的每一行都有名字，名字不重复', () => {
    const problems = pageProblems((_, page, report) => {
      if (page.tables.length > 1) {
        const of = page.tables.map((t) => t.of);
        if (!of.every((n) => typeof n === 'string' && n.length > 0))
          report(`几张表时有的没写组件名：${of.map(String).join('、')}`);
        if (new Set(of).size !== of.length) report(`表的组件名有重复：${of.join('、')}`);
      }
      for (const table of page.tables) {
        const names = table.rows.map((r) => ('sig' in r ? r.sig : r.name));
        const where = table.of ? `表 ${table.of}` : '表';
        if (!names.every((n) => n.length > 0)) report(`${where} 有没写名字的行`);
        const twice = names.filter((n, i) => names.indexOf(n) !== i);
        if (twice.length > 0) report(`${where} 的名字有重复：${twice.join('、')}`);
      }
    });
    expect(problems).toEqual([]);
  });
});
