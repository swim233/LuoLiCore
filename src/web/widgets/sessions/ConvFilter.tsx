import { Roll, Tab, TabList, Tabs } from '@luoli/ui/controls';
import { useStore } from '@luoli/ui/store';
import type { BusEventName } from '../../model/bus';
import { KIND_TEXT } from '../../model/conv-kind';
import { useLinkPhase } from '../../model/link';
import { useBusRev } from '../../model/rev';
import { FILTERS, unreadTotal } from './conv-rules';
import type { ConvFilter as Kind } from './conv-rules';
import { convsOf } from './ConvList';
import { listFilter } from './list-filter';

const EVENTS: BusEventName[] = ['conv:add', 'conv:remove', 'conv:update', 'unread', 'data:reset'];
const UNREAD_MAX = 999;

/** 左列的头下面一排：按种类筛选，方向键走到就换；最右边是全部会话的未读数，不跟着筛选变，没有未读时不写。样式在 styles/shell.css */
export function ConvFilter() {
  useBusRev(EVENTS);
  const kind = useStore(listFilter, (s) => s.kind);
  const unread = unreadTotal(convsOf(useLinkPhase()));
  return (
    <div className="lf">
      <Tabs value={kind} onValueChange={(v) => listFilter.set({ kind: v as Kind })}>
        <TabList className="lf-tabs" aria-label="筛选会话" activateOnFocus>
          {FILTERS.map((k) => (
            <Tab key={k} value={k}>
              {k === 'all' ? '全部' : KIND_TEXT[k]}
            </Tab>
          ))}
        </TabList>
      </Tabs>
      {unread > 0 && (
        <span className="lf-unread">
          {unread > UNREAD_MAX ? `${UNREAD_MAX}+` : <Roll value={unread} />}
          {' 条未读'}
        </span>
      )}
    </div>
  );
}
