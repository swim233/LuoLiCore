import { LayoutGroup } from 'motion/react';
import { Empty } from '@luoli/ui/controls';
import { useCols } from '../lib/useCols';
import { hasDef, useDesk, useDefsRev } from '../state/desk';
import { Cap } from './Cap';
import { WidgetWindow } from './WidgetWindow';

/* 缩略的部件排在网格上方的一行（可换行）；普通大小的卡片在网格里。「此刻」不在桌面上（顶栏的状态钮点开它的小窗，见 NowPopLayer） */
export function DeskWrap() {
  useDefsRev();
  const cols = useCols();
  const L = useDesk((s) => s.layout);
  const ids = L.order.filter((id) => hasDef(id) && !L.hidden[id]);
  const shelf = ids.filter((id) => L.mini[id]);
  const deskIds = ids.filter((id) => !L.mini[id]);
  return (
    <div className="desk-wrap" id="desk-wrap">
      <LayoutGroup>
        <div className="shelf" id="shelf" aria-label="缩略的部件">
          {shelf.map((id) => (
            <Cap key={id} id={id} />
          ))}
        </div>
        <div className="desk" id="desk" aria-label="桌面">
          {deskIds.map((id) => (
            <WidgetWindow key={id} id={id} variant="desk" cols={cols} />
          ))}
          {!deskIds.length && (
            <Empty flat className="desk-empty">
              {ids.length
                ? '部件都缩成了上面的胶囊，单击胶囊展开'
                : '桌面上没有部件。点「整理」，从收纳盒把部件拖回来'}
            </Empty>
          )}
        </div>
      </LayoutGroup>
    </div>
  );
}
