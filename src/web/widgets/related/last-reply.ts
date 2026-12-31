import { db } from '../../model/db';
import { eventOf } from '../../model/events';
import { status } from '../../model/status';
import type { Conversation } from '../../model/types';
import { lastReplyAt } from './related-rules';

/** 这个会话上次回复的时间（毫秒），没有是 null。对话的头和「信息」用同一份 */
export const lastReplyIn = (conv: Conversation) =>
  lastReplyAt({
    last: conv.last,
    loaded: db.msgs(conv.id).map((r) => ({
      role: r.role,
      createdAt: r.createdAt,
      event: !!eventOf(r),
    })),
    statusConv: status.lastReplyConv,
    statusAt: status.lastReplyAt,
    convId: conv.id,
  });
