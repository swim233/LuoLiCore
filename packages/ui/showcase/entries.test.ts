import { describe, expect, it } from 'vitest';
import { ENTRIES, HOME } from './entries';
import { ENTRY_ID_LIST } from './entry-ids';
import { initialValues } from './lib/demo';

/* 条目清单和页面定义之间对得上的地方：类型检查查的是「写了不存在的」，这里查「清单和 id 表一致」「定义里引的东西都在」「用初始值真能跑出用法」 */
const withPage = ENTRIES.flatMap((e) => (e.page ? [{ entry: e, page: e.page }] : []));

describe('条目清单', () => {
  it('清单里的条目和 entry-ids.ts 的 id 表一一对上，没有重复', () => {
    const ids = ENTRIES.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect([...ids].sort()).toEqual([...ENTRY_ID_LIST].sort());
  });

  it('首页不是条目：#home 不在清单里', () => {
    expect(ENTRIES.map((e) => e.id)).not.toContain(HOME);
  });

  it('有页面定义的条目至少有一个，且都留着「全部状态」', () => {
    expect(withPage.length).toBeGreaterThan(0);
    for (const { entry } of withPage) expect(entry.States).toBeTypeOf('function');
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

  it('预设取的是下拉或分段项；脚本改的都是有的项，选项值都在选项里', () => {
    const byKey = new Map(page.controls.map((c) => [c.key, c]));
    if (page.preset) {
      const c = byKey.get(page.preset);
      expect(c && 'options' in c).toBe(true);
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

  it('用初始值和脚本里每一步的值都能跑出用法，引入和用法都不是空的', () => {
    let v = init;
    for (const step of page.script ?? []) {
      v = { ...v, ...step.set } as typeof init;
      expect(page.usage(v).length).toBeGreaterThan(0);
    }
    expect(page.usage(init).length).toBeGreaterThan(0);
    expect(page.imports(init).length).toBeGreaterThan(0);
  });

  it('表的每一行都有名字，名字不重复', () => {
    const names = page.table.rows.map((r) => ('sig' in r ? r.sig : r.name));
    expect(names.every((n) => n.length > 0)).toBe(true);
    expect(new Set(names).size).toBe(names.length);
  });
});
