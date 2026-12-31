import { IconButton } from '@luoli/ui/controls';
import { IconX } from '@luoli/ui/icons';
import { useStore } from '@luoli/ui/store';
import { db } from '../../model/db';
import { useLinkPhase } from '../../model/link';
import { useBusRev } from '../../model/rev';
import { toggleInfo } from '../../state/actions';
import { RelatedCol } from '../related/RelatedCol';
import { currentOf } from './conv-rules';
import { convsOf } from './ConvList';
import { ConvHeadTitle } from './ConvPane';
import { sessState } from './sessionsState';

/* 右列换成的「会话资料」：上面是当前会话的头像、名字和「收起」，下面是记忆、任务、信息（related/RelatedCol.tsx）。换了会话跟着换，停在哪一页不变 */
export function SessionsInfo() {
  useBusRev(['conv:add', 'conv:remove', 'conv:update', 'data:reset', 'link']);
  const st = useStore(sessState, (s) => s);
  const cur = currentOf(convsOf(useLinkPhase()), st);
  const conv = db.conv(cur);
  return (
    <section className="info ll-face" aria-label="会话资料">
      <header className="info-hd">
        <ConvHeadTitle conv={conv} isNew={st.isNew} />
        <IconButton
          size="lg"
          edge="end"
          className="info-x"
          aria-label="收起"
          title="收起"
          onClick={() => toggleInfo(false)}
        >
          <IconX />
        </IconButton>
      </header>
      <RelatedCol
        scope="sessions"
        convId={st.isNew ? null : cur}
        label="这个会话相关"
        none={
          st.isNew
            ? { title: '对话尚未创建', text: '发送第一条消息后，才有记忆、任务和信息' }
            : undefined
        }
      />
    </section>
  );
}
