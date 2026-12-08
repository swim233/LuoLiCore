import { Tag, formatTimeAt } from '@luoli/ui/controls';
import { ColScroll, Kv, KvItem } from '@luoli/ui/layout';
import { KIND_LABEL } from '../sessions/ConvList';
import { db } from '../../model/db';
import { eventOf } from '../../model/events';
import { useBusRev } from '../../model/rev';
import { status } from '../../model/status';
import { lastReplyAt } from './related-rules';

/* 右栏「信息」页：这个会话的几项资料（库的名称和值 Kv）。样式在 styles/related.css。
   - 平台（标签）、会话编号（等宽，Telegram 的会话写平台里的编号，别的是面板里的编号）、消息条数、段数；
   - 今天的回复：今日概况里这个会话的回复数（今日概况还没取到时写「—」，没回复过是 0）；
   - 最近一次回复：服务没有单独给这一项，从手上有的里取最晚的（related-rules.ts 的 lastReplyAt），没有时写「—」。 */
const NONE = '—';

export function InfoTab({ convId }: { convId: string }) {
  useBusRev(['conv:update', 'message', 'conv:messages', 'today:update', 'reply:end', 'data:reset']);
  const conv = db.conv(convId);
  if (!conv) return <ColScroll className="rl-scroll" />;
  const today = db.today?.conversations.find((c) => c.id === convId);
  const replies = db.today ? (today?.replies ?? 0) : null;
  const last = lastReplyAt({
    last: conv.last,
    loaded: db.msgs(convId).map((r) => ({
      role: r.role,
      createdAt: r.createdAt,
      event: !!eventOf(r),
    })),
    statusConv: status.lastReplyConv,
    statusAt: status.lastReplyAt,
    convId,
  });
  return (
    <ColScroll className="rl-scroll">
      <Kv>
        <KvItem label="平台">
          <Tag>{KIND_LABEL[conv.kind]}</Tag>
        </KvItem>
        <KvItem label="会话编号" mono>
          {conv.platformConversationId ?? conv.id}
        </KvItem>
        <KvItem label="消息">{conv.messages} 条</KvItem>
        <KvItem label="段">{conv.segments} 段</KvItem>
        <KvItem label="今天的回复">{replies === null ? NONE : `${replies} 次`}</KvItem>
        <KvItem label="最近一次回复">{last === null ? NONE : formatTimeAt(last)}</KvItem>
      </Kv>
    </ColScroll>
  );
}
