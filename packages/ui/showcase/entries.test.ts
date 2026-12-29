import { describe, expect, it } from 'vitest';
import { ENTRIES } from './entries';
import { initialValues } from './lib/demo';

/* 类型检查管不到的：每一页的定义真能跑出用法 */
const withPage = ENTRIES.flatMap((e) => (e.page ? [{ entry: e, page: e.page }] : []));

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
});
