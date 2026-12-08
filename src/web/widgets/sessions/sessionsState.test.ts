import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../model/db';
import type { Conversation } from '../../model/types';
import {
  dropGone,
  pickConv,
  pickPreview,
  resetSessState,
  sessCur,
  sessState,
} from './sessionsState';

/* 会话部件的共用状态：全屏里选中哪个会话、卡片的预览里用户点过哪个 */
const conv = (id: string) => ({ id, title: id, lastAt: new Date().toISOString() }) as Conversation;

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
    expect(sessCur()).toBe('a');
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
    expect(sessCur()).toBeNull();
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
});
