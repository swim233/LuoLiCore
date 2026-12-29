import { describe, expect, it } from 'vitest';
import type { MessagePreview } from '../../server/types';
import { db } from './db';
import type { Conversation } from './types';

/* 会话列表那一行的预览：服务给的一截留着换行，面板压成一行；洛璃的回复先去掉 Markdown 的符号 */
const conv = (last: MessagePreview): Conversation => ({
  id: 'c',
  platform: 'telegram',
  kind: 'group',
  title: '读书会',
  createdAt: '2026-11-30T10:00:00.000Z',
  lastAt: last.createdAt,
  last,
  messages: 1,
  segments: 1,
  unread: 0,
  readSeq: 1,
  memories: 0,
});
const reply = (text: string) =>
  conv({ seq: 1, createdAt: '2026-11-30T11:00:00.000Z', role: 'assistant', text });

describe('会话列表的预览', () => {
  it('洛璃的回复带列表、引用、表格：去掉符号，压成干净的一行', () => {
    expect(db.previewOf(reply('可以看这几本：\n\n- 《三体》\n- 《球状闪电》'))).toBe(
      '洛璃：可以看这几本： 《三体》 《球状闪电》',
    );
    expect(db.previewOf(reply('> 都是刘慈欣的\n\n1. 先读三体\n2. 再读球状闪电'))).toBe(
      '洛璃：都是刘慈欣的 先读三体 再读球状闪电',
    );
    // 服务截到 80 个字，表格可能只剩半截
    expect(
      db.previewOf(reply('书单：\n\n| 书名 | 页数 |\n|---|---|\n| 三体 | 302 |\n| 球状')),
    ).toBe('洛璃：书单： 书名 页数 三体 302 球状');
  });
});
