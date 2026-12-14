import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../model/db';
import type { Conversation } from '../../model/types';
import { previewOf } from './preview-rules';
import {
  dropGone,
  openFromCard,
  openPreviewed,
  pickConv,
  pickPreview,
  resetSessState,
  sessState,
} from './sessionsState';

/* 会话部件的共用状态：全屏里选中哪个会话、卡片的预览定在哪个 */
const NOW = Date.parse('2026-12-14T08:00:00Z');
/** ago：最后一条消息在几分钟前（列表按它排，新的在前） */
const conv = (id: string, unread = 0, ago = 0) =>
  ({
    id,
    title: id,
    unread,
    lastAt: new Date(NOW - ago * 60_000).toISOString(),
  }) as Conversation;
/** 卡片此刻预览哪个 */
const previewed = () => previewOf(db.sorted(), sessState.get().pv);

describe('会话部件的共用状态', () => {
  beforeEach(() => {
    db.reset();
    db.setConversations([conv('a'), conv('b')]);
    resetSessState();
  });

  it('全屏里选中的和卡片预览里点过的各记各的', () => {
    pickConv('a');
    expect(sessState.get()).toEqual({ cur: 'a', pv: null });
    pickPreview('b');
    expect(sessState.get()).toEqual({ cur: 'a', pv: 'b' });
  });

  it('选中的会话还在时，数据整批换了也留着', () => {
    pickConv('b');
    pickPreview('b');
    db.setConversations([conv('b'), conv('c')]);
    dropGone();
    expect(sessState.get()).toEqual({ cur: 'b', pv: 'b' });
  });

  it('选中的会话不在了：各自忘掉，另一个不受影响', () => {
    pickConv('a');
    pickPreview('b');
    db.remove('a');
    dropGone();
    expect(sessState.get()).toEqual({ cur: null, pv: 'b' });
    db.remove('b');
    dropGone();
    expect(sessState.get()).toEqual({ cur: null, pv: null });
  });

  it('没选过会话时 dropGone 什么都不改', () => {
    dropGone();
    expect(sessState.get()).toEqual({ cur: null, pv: null });
  });

  describe('从卡片进全屏：预览定在这个会话上', () => {
    /* a 最近但已读，b、c 有未读，b 排在前面：默认预览 b */
    beforeEach(() => {
      db.setConversations([conv('a', 0, 1), conv('b', 2, 5), conv('c', 4, 9)]);
    });

    it('双击一行、点预览上的「在全屏中打开」：全屏选中它，预览也定在它上面', () => {
      openFromCard('c');
      expect(sessState.get()).toEqual({ cur: 'c', pv: 'c' });
    });

    it('点卡片的别处：全屏选中、预览也定在此刻预览着的那个（没点过行就是有未读的第一个）', () => {
      expect(previewed()).toBe('b');
      openPreviewed();
      expect(sessState.get()).toEqual({ cur: 'b', pv: 'b' });
    });

    it('点卡片的别处：用户单击过的行优先于默认的', () => {
      pickPreview('c');
      openPreviewed();
      expect(sessState.get()).toEqual({ cur: 'c', pv: 'c' });
    });

    it('在全屏里读完以后，卡片仍预览刚才那个，不会换成下一个有未读的', () => {
      openPreviewed();
      db.setConversations([conv('a', 0, 1), conv('b', 0, 5), conv('c', 4, 9)]);
      expect(previewed()).toBe('b');
    });

    it('不从卡片进的（标签条、此刻的「在会话中打开」、今日概况的排行）只选全屏里的，预览按默认的走', () => {
      pickConv('c');
      expect(sessState.get()).toEqual({ cur: 'c', pv: null });
      expect(previewed()).toBe('b');
      db.setConversations([conv('a', 0, 1), conv('b', 0, 5), conv('c', 0, 9)]);
      expect(previewed()).toBe('a');
    });

    it('全屏里自己选别的会话，不改卡片的预览', () => {
      openFromCard('b');
      pickConv('c');
      expect(sessState.get()).toEqual({ cur: 'c', pv: 'b' });
    });

    it('之后单击别的行能换预览', () => {
      openFromCard('b');
      pickPreview('c');
      expect(previewed()).toBe('c');
    });

    it('定住的会话被删了：预览回到默认的', () => {
      openFromCard('b');
      db.remove('b');
      dropGone();
      expect(sessState.get().pv).toBeNull();
      expect(previewed()).toBe('c');
    });

    it('没有会话时点卡片什么都不改', () => {
      db.setConversations([]);
      openPreviewed();
      expect(sessState.get()).toEqual({ cur: null, pv: null });
    });
  });
});
