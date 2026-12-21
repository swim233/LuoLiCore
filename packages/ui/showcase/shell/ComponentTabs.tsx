import type { ReactNode } from 'react';
import { Tab, TabList, TabPanel, Tabs } from '../../src/controls';
import type { PageDef } from '../pages/types';
import { CodeCard } from './CodeBlock';
import { Preview } from './Preview';
import { usePageState } from './usePageState';

/* 有页面定义的组件页：页首下面三个标签，「预览」「代码」「全部状态」。
   选的是哪一个标签由外面（App）记着，换到别的有定义的页停在同一个标签；只记在页面的状态里。
   「全部状态」放这个组件的各种状态（样子 × 尺寸 × 状态，由外面传进来）。 */
export type PageTab = 'preview' | 'code' | 'states';
const TABS: readonly PageTab[] = ['preview', 'code', 'states'];

export function ComponentTabs({
  id,
  category,
  page,
  tab,
  onTab,
  states,
}: {
  /** 条目的 id */
  id: string;
  /** 条目所在类别的 id */
  category: string;
  page: PageDef;
  tab: PageTab;
  onTab: (tab: PageTab) => void;
  /** 「全部状态」标签里放的内容 */
  states: ReactNode;
}) {
  const state = usePageState(page);
  const imports = page.imports(state.values);
  return (
    <Tabs
      className="sp-tabs"
      value={tab}
      onValueChange={(t) => {
        const next = TABS.find((x) => x === t);
        if (next) onTab(next);
      }}
    >
      <div className="sp-tabs-row">
        <TabList activateOnFocus>
          <Tab value="preview">预览</Tab>
          <Tab value="code">代码</Tab>
          <Tab value="states">全部状态</Tab>
        </TabList>
      </div>
      <TabPanel value="preview" className="sp-panel">
        <Preview id={id} category={category} page={page} state={state} />
      </TabPanel>
      <TabPanel value="code" className="sp-panel">
        {imports && <CodeCard title="引入" code={imports} />}
        <CodeCard title="用法" code={page.usage(state.values)} numbers />
        <CodeCard title="样式" code={page.styles.map((s) => `import '${s}';`).join('\n')} />
      </TabPanel>
      <TabPanel value="states" className="sp-panel">
        {states}
      </TabPanel>
    </Tabs>
  );
}
