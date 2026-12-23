import { describe, expect, it } from 'vitest';
import type { MemorySharingPreview } from '../../server/types';
import { joinNotes, ownerLeaveNote, sharingChanged, unbreakable } from './memory-sharing-rules';

const preview = (more: Partial<MemorySharingPreview>): MemorySharingPreview => ({
  places: [],
  existing: 0,
  duplicates: 0,
  total: 0,
  ...more,
});
const web = { place: 'web' as const, conversations: 6, memories: 18 };
const priv = { place: 'private' as const, conversations: 1, memories: 32, userId: '4242' };

describe('确认框里表下面的话', () => {
  it('有私聊那一行才请人核对是不是本人；去掉的是 0 条时只写合计', () => {
    expect(joinNotes(preview({ places: [priv, web], duplicates: 3, total: 47 }))).toEqual([
      '合计 50 条，去除内容相同的 3 条后为 47 条。',
      '请确认以上私聊为你本人。合并后将整理一次意思重复的内容；原有记忆保留 30 天，其间可撤销。',
    ]);
    expect(joinNotes(preview({ places: [web], total: 18 }))).toEqual([
      '合计 18 条。',
      '合并后将整理一次意思重复的内容；原有记忆保留 30 天，其间可撤销。',
    ]);
  });

  it('附带群聊里的几条时多一句，不算进合计', () => {
    const fromGroups = { groups: 2, memories: 3 };
    expect(joinNotes(preview({ places: [web], total: 18, fromGroups })).slice(0, 2)).toEqual([
      '合计 18 条。',
      '另附 2 个群聊中与你有关的 3 条。',
    ]);
  });

  it('所有者还没有私聊时写出他的用户 id；一处都没有时不写合计', () => {
    expect(joinNotes(preview({ owner: { userId: '6161', chat: false }, total: 4 }))).toEqual([
      '所有者（用户 id 6161）尚无私聊，建立后将使用合并后的记忆。',
      '合并后将整理一次意思重复的内容；原有记忆保留 30 天，其间可撤销。',
    ]);
  });
});

describe('确认框开着时要不要关', () => {
  const asked = {
    joined: {
      at: '2026-01-01T00:00:00.000Z',
      places: [],
      undo: { id: 2, until: '2026-01-31T00:00:00.000Z' },
    },
    owner: { userId: '6161', joined: true },
  };

  it('整理开始、结束和名称变了不关', () => {
    const after = { ...asked, tidying: true as const, owner: { ...asked.owner, title: '大刘' } };
    expect(sharingChanged(asked, after)).toBe(false);
    expect(sharingChanged(after, asked)).toBe(false);
  });

  it('撤销了、又合并了、换了所有者、私聊不在其中了、不能合并了都要关', () => {
    const { joined, owner } = asked;
    for (const after of [
      { owner },
      { joined: { ...joined, at: '2026-01-02T00:00:00.000Z' }, owner },
      { joined: { ...joined, undo: { ...joined.undo, id: 1 } }, owner },
      { joined, owner: { ...owner, userId: '7171' } },
      { joined, owner: { ...owner, joined: false } },
      { ...asked, blocked: 'memory-off' as const },
    ]) {
      expect(sharingChanged(asked, after)).toBe(true);
    }
  });
});

describe('换所有者的确认框里多的一句', () => {
  const owner = { userId: '6161', joined: true };
  const joined = { at: '2026-01-01T00:00:00.000Z', places: [] };

  it('合并着、现在的所有者用着合并后的那份时才出；换人和撤销各一句', () => {
    expect(ownerLeaveNote({ joined, owner }, '大刘', '小雨')).toBe(
      '大刘 的私聊将不再使用合并后的记忆，小雨 的私聊须在设置中另行合并。',
    );
    expect(ownerLeaveNote({ joined, owner }, '大刘', '')).toBe(
      '大刘 的私聊将不再使用合并后的记忆。',
    );
    for (const status of [undefined, { owner }, { joined, owner: { ...owner, joined: false } }]) {
      expect(ownerLeaveNote(status, '大刘', '小雨')).toBe('');
    }
  });
});

describe('不拆行的几段', () => {
  it('日期带「前」、合并时间、数字带单位各是一段，拼起来还是原文', () => {
    const text = '合并于 12-23 02:12，2027-01-22 前可撤销，保留 30 天，共 6 个会话 54 条。';
    const parts = unbreakable(text);
    expect(parts.map((p) => p.text).join('')).toBe(text);
    expect(parts.filter((p) => p.nowrap).map((p) => p.text)).toEqual([
      '12-23 02:12',
      '2027-01-22 前',
      '30 天',
      '6 个会话',
      '54 条',
    ]);
  });
});
