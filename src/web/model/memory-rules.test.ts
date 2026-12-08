import { describe, expect, it } from 'vitest';
import type { Memory, MemoryBackup } from '../../server/types';
import {
  DEFAULT_LIMITS,
  backupNote,
  backupTitle,
  backupsLabel,
  byline,
  charsOf,
  charsText,
  checkMemory,
  checkText,
  clearDescription,
  countText,
  currentOf,
  entryAction,
  entryLabel,
  failedText,
  isEmptyMemory,
  memoryOn,
  problemText,
  sameContent,
  stamp,
  tidyMemory,
  whoOf,
} from './memory-rules';

/* 记忆的纯逻辑：入口的字、小字那一行、时间的写法、字数怎么数、自己先查的几条、代号换成字、矮的窗口、开关 */

const NOW = new Date(2026, 11, 4, 12, 0);
const at = (y: number, mo: number, d: number, h: number, mi: number) =>
  new Date(y, mo - 1, d, h, mi).toISOString();
const memory = (more: Partial<Memory> = {}): Memory => ({
  ref: 'a3f9c2',
  content: '书虫是群主',
  createdAt: at(2026, 11, 20, 14, 2),
  updatedAt: at(2026, 11, 20, 14, 2),
  createdBy: 'assistant',
  updatedBy: 'assistant',
  ...more,
});

describe('内容的整理和字数', () => {
  it('整理：去掉零宽字符，空白压成一个空格，去掉首尾空白（和核心服务一样）', () => {
    expect(tidyMemory('  a \n\n b\t c  ')).toBe('a b c');
    expect(tidyMemory('a\u200Bb\u2060c\uFEFFd')).toBe('abcd');
    // 零宽连字、零宽不连字有用，留着
    expect(tidyMemory('👨\u200D👩')).toBe('👨\u200D👩');
  });

  it('字数按整理以后的码点数算：一个表情是一个字，中间的空白只算一个', () => {
    expect(charsOf('😀😀')).toBe(2);
    expect(charsOf('你好  \n  世界')).toBe(5);
    expect(charsOf('  ')).toBe(0);
  });

  it('只有空白、零宽字符、零宽连字的算空', () => {
    expect(isEmptyMemory('')).toBe(true);
    expect(isEmptyMemory(' \n\t ')).toBe(true);
    expect(isEmptyMemory('\u200B\u200D\u200C')).toBe(true);
    expect(isEmptyMemory('a')).toBe(false);
  });

  it('保存之前先查：空的、超过上限；刚好等于上限可以；超过时带整理以后的字数', () => {
    expect(checkMemory('   ', 200)).toEqual({ code: 'empty' });
    expect(checkMemory('字'.repeat(200), 200)).toBeNull();
    expect(checkMemory('字'.repeat(201), 200)).toEqual({ code: 'too-long', chars: 201 });
    // 首尾空白和多余的空白不算字
    expect(checkMemory(' ' + '字'.repeat(200) + ' ', 200)).toBeNull();
    expect(checkText({ code: 'empty' }, 200)).toBe('记忆内容不能为空');
    expect(checkText({ code: 'too-long', chars: 201 }, 200)).toBe('记忆内容超过 200 字');
    expect(checkText({ code: 'too-long', chars: 51 }, 50)).toBe('记忆内容超过 50 字');
  });

  it('内容没变（整理以后和现在的一样）：保存等于放弃', () => {
    expect(sameContent('  书虫是群主 ', memory())).toBe(true);
    expect(sameContent('书虫是群主！', memory())).toBe(false);
  });
});

describe('入口、头、修改框的字', () => {
  it('入口：有记忆写条数，没有写「记忆」', () => {
    expect(entryLabel(14)).toBe('14 条记忆');
    expect(entryLabel(1)).toBe('1 条记忆');
    expect(entryLabel(0)).toBe('记忆');
  });

  it('头里的数、修改框下面的字数、「最近的改动」后面的数', () => {
    expect(countText(14, 100)).toBe('14 / 100');
    expect(charsText('  你好  世界 ', 200)).toBe('5 / 200');
    expect(backupsLabel(4)).toBe('最近的改动 4');
    expect(backupsLabel(0)).toBe('最近的改动');
    expect(clearDescription(14)).toBe('共 14 条。清空后数秒内可以撤销。');
  });
});

describe('时间和一条的小字', () => {
  it('今年的写月-日 时:分，补零；不是今年的带年份', () => {
    expect(stamp(at(2026, 1, 5, 9, 7), NOW)).toBe('01-05 09:07');
    expect(stamp(at(2025, 11, 20, 14, 2), NOW)).toBe('2025-11-20 14:02');
    expect(stamp('不是时间', NOW)).toBe('');
  });

  it('小字：谁写的加什么时候；用助手的名字，面板写「面板」', () => {
    expect(byline(memory(), '洛璃', NOW)).toBe('洛璃 · 11-20 14:02');
    expect(byline(memory({ createdBy: 'panel', updatedBy: 'panel' }), '洛璃', NOW)).toBe(
      '面板 · 11-20 14:02',
    );
    expect(byline(memory(), '诺里', NOW)).toBe('诺里 · 11-20 14:02');
    expect(whoOf('panel', '洛璃')).toBe('面板');
  });

  it('改过的（最后改动晚于新增）接「 · 面板于 … 更新」，洛璃改的写助手的名字', () => {
    const edited = memory({ updatedAt: at(2026, 11, 22, 9, 10), updatedBy: 'panel' });
    expect(byline(edited, '洛璃', NOW)).toBe('洛璃 · 11-20 14:02 · 面板于 11-22 09:10 更新');
    const byAssistant = memory({
      createdBy: 'panel',
      updatedAt: at(2025, 12, 1, 8, 0),
      updatedBy: 'assistant',
    });
    expect(byline(byAssistant, '洛璃', NOW)).toBe(
      '面板 · 11-20 14:02 · 洛璃于 2025-12-01 08:00 更新',
    );
  });
});

describe('整理写的、改的（ADR-0026）', () => {
  it('整理写的：「洛璃 · 整理 · 时间」，用助手的名字', () => {
    const m = memory({ createdBy: 'curate', updatedBy: 'curate' });
    expect(byline(m, '洛璃', NOW)).toBe('洛璃 · 整理 · 11-20 14:02');
    expect(byline(m, '诺里', NOW)).toBe('诺里 · 整理 · 11-20 14:02');
  });

  it('整理改过的：接「 · 整理于 … 更新」；洛璃写的、整理改的，两样都有的', () => {
    const edited = memory({ updatedAt: at(2026, 11, 22, 9, 10), updatedBy: 'curate' });
    expect(byline(edited, '洛璃', NOW)).toBe('洛璃 · 11-20 14:02 · 整理于 11-22 09:10 更新');
    const both = memory({
      createdBy: 'curate',
      updatedAt: at(2026, 11, 22, 9, 10),
      updatedBy: 'curate',
    });
    expect(byline(both, '洛璃', NOW)).toBe('洛璃 · 整理 · 11-20 14:02 · 整理于 11-22 09:10 更新');
  });

  it('整理写的、洛璃或面板改的：写的照整理，改的照改的人', () => {
    const byAssistant = memory({
      createdBy: 'curate',
      updatedAt: at(2026, 11, 22, 9, 10),
      updatedBy: 'assistant',
    });
    expect(byline(byAssistant, '洛璃', NOW)).toBe(
      '洛璃 · 整理 · 11-20 14:02 · 洛璃于 11-22 09:10 更新',
    );
    const byPanel = memory({
      createdBy: 'curate',
      updatedAt: at(2026, 11, 22, 9, 10),
      updatedBy: 'panel',
    });
    expect(byline(byPanel, '洛璃', NOW)).toBe(
      '洛璃 · 整理 · 11-20 14:02 · 面板于 11-22 09:10 更新',
    );
  });

  it('洛璃、面板写的、改的照旧', () => {
    expect(byline(memory(), '洛璃', NOW)).toBe('洛璃 · 11-20 14:02');
    expect(byline(memory({ createdBy: 'panel', updatedBy: 'panel' }), '洛璃', NOW)).toBe(
      '面板 · 11-20 14:02',
    );
  });
});

describe('最近的改动', () => {
  const backup = (kind: 'delete' | 'update', more: Partial<MemoryBackup> = {}): MemoryBackup => ({
    id: 1,
    kind,
    changedAt: at(2026, 12, 3, 14, 2),
    changedBy: 'assistant',
    memory: memory(),
    ...more,
  });

  it('标题：删除、更新加时间', () => {
    expect(backupTitle(backup('delete'), NOW)).toBe('删除 · 12-03 14:02');
    expect(backupTitle(backup('update'), NOW)).toBe('更新 · 12-03 14:02');
  });

  it('整理改的（changedBy 是 curate）写「删除 · 整理 · 时间」「更新 · 整理 · 时间」', () => {
    expect(backupTitle(backup('delete', { changedBy: 'curate' }), NOW)).toBe(
      '删除 · 整理 · 12-03 14:02',
    );
    expect(backupTitle(backup('update', { changedBy: 'curate' }), NOW)).toBe(
      '更新 · 整理 · 12-03 14:02',
    );
  });

  it('核心服务太旧、没给 changedBy 时按洛璃改的写', () => {
    const old = { ...backup('delete') } as Partial<MemoryBackup>;
    delete old.changedBy;
    expect(backupTitle(old as MemoryBackup, NOW)).toBe('删除 · 12-03 14:02');
  });

  it('最下面的说明：天数用接口给的，名字用助手的名字', () => {
    expect(backupNote(30, '洛璃')).toBe('洛璃删除的记忆、更新前的内容保留 30 天，可在此恢复。');
    expect(backupNote(7, '诺里')).toBe('诺里删除的记忆、更新前的内容保留 7 天，可在此恢复。');
  });

  it('更新的留底：那条记忆还在时写现在的内容，没了或是删除的留底没有这一行', () => {
    const now = memory({ content: '新的内容' });
    expect(currentOf(backup('update'), [now])).toBe('当前内容：新的内容');
    expect(currentOf(backup('update'), [])).toBeNull();
    expect(currentOf(backup('update'), [memory({ ref: 'ffffff' })])).toBeNull();
    expect(currentOf(backup('delete'), [now])).toBeNull();
  });
});

describe('接口的代号换成面板的字', () => {
  const limits = DEFAULT_LIMITS;
  const text = (op: Parameters<typeof problemText>[0], code: string, more = {}) =>
    problemText(op, { error: '服务说的那一句', code, ...more } as never, limits);

  it('空的、太长、重复、没有这一条、凭据失效、没有留底、记忆不在了', () => {
    expect(text('add', 'empty')).toBe('记忆内容不能为空');
    expect(text('update', 'too-long', { chars: 230 })).toBe('记忆内容超过 200 字');
    expect(text('add', 'duplicate', { ref: 'a3f9c2' })).toBe('已有内容相同的记忆 #a3f9c2');
    expect(text('update', 'missing')).toBe('此记忆已不存在');
    expect(text('undo', 'undo-expired')).toBe('已无法撤销');
    expect(text('restore', 'backup-missing')).toBe('此改动已不存在');
    expect(text('restore', 'memory-missing')).toBe('此记忆已被删除，无法恢复');
  });

  it('已达上限：新增、恢复、撤销各一句，数用接口给的', () => {
    expect(text('add', 'full')).toBe('此会话的记忆已达上限（100 条）');
    expect(text('restore', 'full')).toBe('此会话的记忆已达上限（100 条），请先删除几条');
    expect(text('undo', 'full')).toBe('撤销后将超过上限（100 条），请先删除几条');
    expect(
      problemText('add', { error: 'x', code: 'full' }, { ...limits, perConversation: 20 }),
    ).toBe('此会话的记忆已达上限（20 条）');
    expect(problemText('add', { error: 'x', code: 'too-long' }, { ...limits, maxChars: 80 })).toBe(
      '记忆内容超过 80 字',
    );
  });

  it('编号被占用：撤销、恢复各一句', () => {
    expect(text('undo', 'ref-taken')).toBe('编号已被占用，无法撤销');
    expect(text('restore', 'ref-taken')).toBe('编号已被占用，无法恢复');
  });

  it('不认得的代号（或没有代号）显示接口给的那一句', () => {
    expect(text('add', 'something-new')).toBe('服务说的那一句');
    expect(problemText('add', { error: '请求体不是 JSON' }, limits)).toBe('请求体不是 JSON');
  });

  it('连不上、出错：「未保存：核心服务未响应」，按操作换头两个字', () => {
    expect(failedText('add')).toBe('未保存：核心服务未响应');
    expect(failedText('update')).toBe('未保存：核心服务未响应');
    expect(failedText('delete')).toBe('未删除：核心服务未响应');
    expect(failedText('restore')).toBe('未恢复：核心服务未响应');
    expect(failedText('clear')).toBe('未清空：核心服务未响应');
    expect(failedText('undo')).toBe('未撤销：核心服务未响应');
  });
});

describe('开关、矮的窗口', () => {
  it('开关：只有明确写了关（false）才算关；还没读到、读不到这一项算开', () => {
    expect(memoryOn({ value: false })).toBe(false);
    expect(memoryOn({ value: true })).toBe(true);
    expect(memoryOn({})).toBe(true);
    expect(memoryOn(undefined)).toBe(true);
  });

  it('窗口里卡片排成「宽而矮」（side）时直接进全屏，别的排法、全屏里开弹出框；还没量出来按弹出框', () => {
    expect(entryAction('win', 'side')).toBe('fullscreen');
    expect(entryAction('win', 'tiles')).toBe('popover');
    expect(entryAction('win', 'strip')).toBe('popover');
    expect(entryAction('win', 'small')).toBe('popover');
    expect(entryAction('win', null)).toBe('popover');
    expect(entryAction('full', 'side')).toBe('popover');
  });
});
