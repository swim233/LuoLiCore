import { Seg } from '../components/Seg';
import type { StageKind } from '../components/Stage';
import { categoryOf } from '../entries';
import type { Entry } from '../entries';
import { StageCtx } from '../sections/controls/shared';
import { ComponentTabs } from './ComponentTabs';
import type { PageTab } from './ComponentTabs';
import { PageHead } from './PageHead';

/* 一个条目的整页：页首，下面是内容。内容外面包一层 .sp-content，把字体和字色设回库的（外壳用 Geist，被展示的东西照旧用库自己的）。
   - 整页的条目（变量、刻度、面）：放原来的整页内容；
   - 有页面定义的组件：页首下面是「预览」「代码」「全部状态」三个标签，「全部状态」里是原来那一块状态演示；
   - 还没有定义的组件：一行提示「此页尚未补全，仅有状态演示。」，然后是状态演示。
   基础控件的各页在页首右边有「舞台的底」：选的值由外面（App）记着，换到别的基础控件页还是它，所以 StageCtx 也在这里包；
   它管的是状态演示里各个舞台的底，所以只在看得到状态演示时出现（没有定义的页一直有，有定义的页切到「全部状态」才有） */
export function EntryPage({
  entry,
  stage,
  onStage,
  tab,
  onTab,
}: {
  entry: Entry;
  stage: StageKind;
  onStage: (kind: StageKind) => void;
  tab: PageTab;
  onTab: (tab: PageTab) => void;
}) {
  const category = categoryOf(entry);
  const controls = category.id === 'controls';
  const page = entry.page;
  const Body = entry.Whole ?? entry.States;
  const showStates = !page || tab === 'states';
  const body = (
    <div
      className="sp-content"
      data-kind={entry.Whole ? 'whole' : 'states'}
      data-category={category.id}
    >
      {controls ? (
        <StageCtx.Provider value={stage}>{Body && <Body />}</StageCtx.Provider>
      ) : (
        Body && <Body />
      )}
    </div>
  );
  return (
    <div className="sp-enter">
      <PageHead
        entry={entry}
        category={category}
        tool={
          controls &&
          showStates && (
            <div className="sc-bar-group">
              <span className="sc-bar-label">舞台的底</span>
              <Seg<StageKind>
                label="舞台的底"
                value={stage}
                items={[
                  ['page', '页面底'],
                  ['sky', '夜空窗口'],
                ]}
                onPick={onStage}
              />
            </div>
          )
        }
      />
      {page ? (
        <ComponentTabs id={entry.id} page={page} tab={tab} onTab={onTab} states={body} />
      ) : entry.Whole ? (
        body
      ) : (
        <div className="sp-body">
          <p className="sp-hint" data-box="">
            此页尚未补全，仅有状态演示。
          </p>
          {body}
        </div>
      )}
    </div>
  );
}
