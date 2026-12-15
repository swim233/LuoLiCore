import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../model/db';
import type { Conversation } from '../../model/types';
import { currentOf } from './conv-rules';
import {
  currentConv,
  dropGone,
  newConv,
  pickConv,
  recordCurrent,
  resetSessState,
  sessState,
} from './sessionsState';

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

    it('读完（未读没了）也不换成下一个有未读的', () => {
      recordCurrent(db.sorted());
      db.setConversations([conv('a', 0, 1), conv('b', 0, 5), conv('c', 4, 9)]);
      expect(current()).toBe('b');
    });

    it('用户选了别的会话：以用户的为准，之后也不换', () => {
      recordCurrent(db.sorted());
      pickConv('c');
      expect(current()).toBe('c');
      db.setConversations([conv('a', 5, 0), conv('b', 2, 5), conv('c', 0, 9)]);
      expect(current()).toBe('c');
    });

    it('没有会话时什么都不记', () => {
      db.setConversations([]);
      recordCurrent(db.sorted());
      expect(sessState.get()).toEqual({ cur: null, isNew: false });
    });
  });

  describe('新对话', () => {
    beforeEach(() => {
      db.setConversations([conv('a', 0, 1), conv('b', 2, 5)]);
      recordCurrent(db.sorted());
    });

    it('点「新对话」：没有当前会话，列表里没有选中的行；选过的会话记着，但不算选中', () => {
      newConv();
      expect(current()).toBeNull();
      expect(currentConv()).toBeNull();
      expect(sessState.get().cur).toBe('b');
    });

    it('写新对话时不把默认的记进状态', () => {
      resetSessState();
      newConv();
      recordCurrent(db.sorted());
      expect(sessState.get()).toEqual({ cur: null, isNew: true });
    });

    it('点列表里的一行、或发出第一句建好了会话：选中它，不再是新对话', () => {
      newConv();
      pickConv('a');
      expect(current()).toBe('a');
      expect(sessState.get().isNew).toBe(false);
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

    it('选中的还在时，数据整批换了也留着', () => {
      db.setConversations([conv('a'), conv('b')]);
      pickConv('b');
      db.setConversations([conv('b'), conv('c')]);
      dropGone();
      expect(sessState.get().cur).toBe('b');
    });

    it('没选过会话时什么都不改，写新对话时也不动', () => {
      dropGone();
      expect(sessState.get()).toEqual({ cur: null, isNew: false });
      newConv();
      dropGone();
      expect(sessState.get()).toEqual({ cur: null, isNew: true });
    });
  });
});
