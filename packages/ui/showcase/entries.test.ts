import { describe, expect, it } from 'vitest';
import { ENTRIES, HOME } from './entries';
import { ENTRY_ID_LIST } from './entry-ids';
import { initialValues } from './lib/demo';
import { LINE_MAX, lineWidth } from './pages/jsx';

/* 条目清单和页面定义之间对得上的地方：类型检查查的是「写了不存在的」「组件条目漏了页面定义」，这里查「清单和 id 表一致」「定义里引的东西都在」「用初始值真能跑出用法」 */
const withPage = ENTRIES.flatMap((e) => (e.page ? [{ entry: e, page: e.page }] : []));
const wholes = ENTRIES.filter((e) => e.Whole);

describe('条目清单', () => {
  it('清单里的条目和 entry-ids.ts 的 id 表一一对上，没有重复', () => {
    const ids = ENTRIES.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect([...ids].sort()).toEqual([...ENTRY_ID_LIST].sort());
  });

  it('首页不是条目：#home 不在清单里', () => {
    expect(ENTRIES.map((e) => e.id)).not.toContain(HOME);
  });

  it('整页的条目 3 个（变量、刻度、面），组件条目 60 个', () => {
    expect(wholes.map((e) => e.id)).toEqual(['tokens', 'scale', 'surfaces']);
    expect(withPage).toHaveLength(60);
    expect(ENTRIES).toHaveLength(wholes.length + withPage.length);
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

describe.each(withPage)('页面定义：$entry.id', ({ entry, page }) => {
  const init = initialValues(page.controls);

  it('相关条目都在清单里，不指向自己', () => {
    const ids = new Set<string>(ENTRIES.map((e) => e.id));
    for (const id of page.related) {
      expect(ids.has(id)).toBe(true);
      expect(id).not.toBe(entry.id);
    }
  });

  it('各项的 key 不重复，滑块的初始值在范围里，下拉分段的初始值是选项之一', () => {
    const keys = page.controls.map((c) => c.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const c of page.controls) {
      if (c.kind === 'slider') {
        expect(c.init).toBeGreaterThanOrEqual(c.min);
        expect(c.init).toBeLessThanOrEqual(c.max);
      }
      if (c.kind === 'select' || c.kind === 'seg')
        expect(c.options.map(([v]) => v)).toContain(c.init);
    }
  });

  it('预设取的是下拉或分段项；预设圆点的 key 都是这个预设的选项；脚本改的都是有的项，选项值都在选项里', () => {
    const byKey = new Map(page.controls.map((c) => [c.key, c]));
    if (page.preset) {
      const c = byKey.get(page.preset);
      expect(c && 'options' in c).toBe(true);
      if (c && 'options' in c && page.dots)
        for (const key of Object.keys(page.dots)) expect(c.options.map(([v]) => v)).toContain(key);
    } else {
      expect(page.dots).toBeUndefined();
    }
    for (const step of page.script ?? []) {
      expect(step.wait).toBeGreaterThan(0);
      for (const [key, value] of Object.entries(step.set ?? {})) {
        const c = byKey.get(key);
        expect(c).toBeDefined();
        if (c && 'options' in c) expect(c.options.map(([v]) => v)).toContain(value);
      }
    }
  });

  it('脚本一轮 10 到 16 秒；点一下（click）之前指针得先挪到过某处', () => {
    const script = page.script;
    if (!script) return;
    const total = script.reduce((sum, s) => sum + s.wait, 0);
    expect(total).toBeGreaterThanOrEqual(10_000);
    expect(total).toBeLessThanOrEqual(16_000);
    const firstClick = script.findIndex((s) => s.click);
    if (firstClick >= 0)
      expect(script.slice(0, firstClick + 1).some((s) => s.to !== undefined)).toBe(true);
    for (const s of script)
      if (typeof s.to === 'object' && s.to.at) {
        for (const f of s.to.at) {
          expect(f).toBeGreaterThanOrEqual(0);
          expect(f).toBeLessThanOrEqual(1);
        }
      }
  });

  it('用初始值和脚本里每一步的值都能跑出用法，引入和用法都不是空的', () => {
    let v = init;
    for (const step of page.script ?? []) {
      v = { ...v, ...step.set } as typeof init;
      expect(page.usage(v).length).toBeGreaterThan(0);
    }
    expect(page.usage(init).length).toBeGreaterThan(0);
    expect(page.imports(init).length).toBeGreaterThan(0);
  });

  it('脚本走完一整轮，各项回到初始值（不然每一轮开头会有一次没人点的跳变）', () => {
    /* 点下去的效果由组件写回，运行时不读；这里按步骤里写的 result 算 */
    let v = init;
    for (const step of page.script ?? []) v = { ...v, ...step.set, ...step.result } as typeof init;
    expect(v).toEqual(init);
  });

  it('用法里用了 useState，引入里就要有它', () => {
    const imports = page.imports(init);
    if (page.usage(init).includes('useState(')) expect(imports).toContain('useState');
  });

  it('用初始值和脚本里每一步的值，用法的每一行都放得进预览右边那一栏', () => {
    let v = init;
    const lines = (values: typeof init) => page.usage(values).split('\n');
    const wide = (values: typeof init) => lines(values).filter((l) => lineWidth(l) > LINE_MAX);
    expect(wide(init)).toEqual([]);
    for (const step of page.script ?? []) {
      v = { ...v, ...step.set, ...step.result } as typeof init;
      expect(wide(v)).toEqual([]);
    }
  });

  it('几张表时每张都写了组件名、名字不重复；每张表的每一行都有名字，名字不重复', () => {
    if (page.tables.length > 1) {
      const of = page.tables.map((t) => t.of);
      expect(of.every((n) => typeof n === 'string' && n.length > 0)).toBe(true);
      expect(new Set(of).size).toBe(of.length);
    }
    for (const table of page.tables) {
      const names = table.rows.map((r) => ('sig' in r ? r.sig : r.name));
      expect(names.every((n) => n.length > 0)).toBe(true);
      expect(new Set(names).size).toBe(names.length);
    }
  });
});
