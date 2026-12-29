import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../model/db';
import type { Conversation } from '../../model/types';
import { currentOf } from './conv-rules';
import { dropGone, pickConv, recordCurrent, resetSessState, sessState } from './sessionsState';

/* 「会话」部件的共用状态：卡片和全屏共用的当前会话 */
const NOW = Date.parse('2026-12-14T08:00:00Z');
/** ago：最后一条消息在几分钟前（列表按它排，新的在前） */
const conv = (id: string, unread = 0, ago = 0) =>
  ({
    id,
    title: id,
    unread,
    lastAt: new Date(NOW - ago * 60_000).toISOString(),
  }) as Conversation;
/** 此刻选中哪个：界面读到的就是它 */
const current = () => currentOf(db.sorted(), sessState.get());

describe('当前会话', () => {
  beforeEach(() => {
    db.reset();
    resetSessState();
  });

  describe('页面刚打开时选中哪个，之后只随用户的选择变', () => {
    /* a 最近但已读，b、c 有未读，b 排在前面 */
    beforeEach(() => {
      db.setConversations([conv('a', 0, 1), conv('b', 2, 5), conv('c', 4, 9)]);
    });

    it('排在最前面、有未读的；没有未读就是最近有消息的', () => {
      expect(current()).toBe('b');
      db.setConversations([conv('a', 0, 1), conv('b', 0, 5)]);
      expect(current()).toBe('a');
    });

    it('选出来以后记进状态：别的会话来了新消息、排序变了，选中的不跟着换', () => {
      recordCurrent(db.sorted());
      expect(sessState.get().cur).toBe('b');
      db.setConversations([conv('a', 3, 0), conv('b', 2, 5), conv('c', 4, 9)]);
      expect(current()).toBe('b');
    });

    it('用户选了别的会话：以用户的为准，之后也不换', () => {
      recordCurrent(db.sorted());
      pickConv('c');
      expect(current()).toBe('c');
      db.setConversations([conv('a', 5, 0), conv('b', 2, 5), conv('c', 0, 9)]);
      expect(current()).toBe('c');
    });
  });

  describe('选中的会话不在了', () => {
    it('忘掉，当前会话回到默认的', () => {
      db.setConversations([conv('a', 0, 1), conv('b', 2, 5)]);
      pickConv('a');
      db.remove('a');
      dropGone();
      expect(sessState.get().cur).toBeNull();
      expect(current()).toBe('b');
    });
  });
});
