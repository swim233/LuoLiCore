import { formatTimeAt } from '@luoli/ui/controls';
import { KIND_TEXT } from '../../model/conv-kind';
import { db } from '../../model/db';
import { useBusRev } from '../../model/rev';
import { lastReplyIn } from './last-reply';

/* 会话资料的「信息」。没有数据的写「—」：数据统计还没取到，手上没有洛璃回复过的时间（last-reply.ts） */
const NONE = '—';

export function InfoTab({ convId }: { convId: string }) {
  useBusRev(['conv:update', 'message', 'conv:messages', 'today:update', 'reply:end', 'data:reset']);
  const conv = db.conv(convId);
  if (!conv) return null;
  const today = db.today?.conversations.find((c) => c.id === convId);
  const replies = db.today ? (today?.replies ?? 0) : null;
  const last = lastReplyIn(conv);
  const items: [string, string][] = [
    ['类型', KIND_TEXT[conv.kind]],
    ['会话编号', conv.platformConversationId ?? conv.id],
    ['消息', `${conv.messages} 条`],
    ['段', `${conv.segments} 段`],
    ['今天的回复', replies === null ? NONE : `${replies} 次`],
    ['最近一次回复', last === null ? NONE : formatTimeAt(last)],
  ];
  return (
    <div className="rl-list ll-scrollbar">
      <dl className="rl-in rl-kv">
        {items.map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
