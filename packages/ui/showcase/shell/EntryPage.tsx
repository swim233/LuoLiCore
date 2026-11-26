import { Seg } from '../components/Seg';
import type { StageKind } from '../components/Stage';
import { categoryOf } from '../entries';
import type { Entry } from '../entries';
import { StageCtx } from '../sections/controls/shared';
import { PageHead } from './PageHead';

/* 一个条目的整页：页首，下面是内容。内容外面包一层 .sp-content，把字体和字色设回库的（外壳用 Geist，被展示的东西照旧用库自己的）。
   整页的条目（变量、刻度、面）放原来那一节；组件放原来那一块状态演示。
   基础控件的各页在页首右边有「舞台的底」：选的值由外面（App）记着，换到别的基础控件页还是它，所以 StageCtx 也在这里包 */
export function EntryPage({
  entry,
  stage,
  onStage,
}: {
  entry: Entry;
  stage: StageKind;
  onStage: (kind: StageKind) => void;
}) {
  const category = categoryOf(entry);
  const controls = category.id === 'controls';
  const Body = entry.Whole ?? entry.States;
  return (
    <div className="sp-enter">
      <PageHead
        entry={entry}
        category={category}
        tool={
          controls && (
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
      <div className="sp-content" data-kind={entry.Whole ? 'whole' : 'states'}>
        {controls ? (
          <StageCtx.Provider value={stage}>{Body && <Body />}</StageCtx.Provider>
        ) : (
          Body && <Body />
        )}
      </div>
    </div>
  );
}
