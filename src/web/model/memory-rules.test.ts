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
  clearedToast,
  countText,
  currentOf,
  failedText,
  isEmptyMemory,
  labelOf,
  maxCharsOf,
  memoryOn,
  mergeEndToast,
  mergedToast,
  problemText,
  sameContent,
  stamp,
  tidyMemory,
  whoOf,
} from './memory-rules';

/* 记忆的纯逻辑：头的字、小字那一行、时间的写法、字数怎么数、自己先查的几条、代号换成字、矮的窗口、开关 */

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

describe('头、修改框的字', () => {
  it('头里的数、修改框下面的字数、「最近的改动」后面的数', () => {
    expect(countText(14, 100)).toBe('14 / 100');
    expect(charsText('  你好  世界 ', 200)).toBe('5 / 200');
    expect(backupsLabel(4)).toBe('最近的改动 4');
    expect(backupsLabel(0)).toBe('最近的改动');
    expect(clearDescription(14)).toBe('共 14 条。清空后数秒内可以撤销。');
  });
});

describe('往事（合并成的较早事件的概要）', () => {
  it('编号的位置写「往事」，普通的写编号；字数上限往事用自己的', () => {
    expect(labelOf(memory())).toBe('#a3f9c2');
    expect(labelOf(memory({ digest: true }))).toBe('往事');
    expect(maxCharsOf(memory(), DEFAULT_LIMITS)).toBe(200);
    expect(maxCharsOf(memory({ digest: true }), DEFAULT_LIMITS)).toBe(1500);
    expect(maxCharsOf(memory({ digest: true }), { ...DEFAULT_LIMITS, digestMaxChars: 80 })).toBe(
      80,
    );
  });

  it('清空前确认框的话：没有往事时同以前；有往事写「共 N 条记忆和往事」；只有往事写「仅有往事」', () => {
    expect(clearDescription(14, false)).toBe('共 14 条。清空后数秒内可以撤销。');
    expect(clearDescription(14, true)).toBe('共 14 条记忆和往事。清空后数秒内可以撤销。');
    expect(clearDescription(0, true)).toBe('仅有往事。清空后数秒内可以撤销。');
  });

  it('清空以后的提示：同上三种', () => {
    expect(clearedToast(14)).toBe('已清空 14 条记忆');
    expect(clearedToast(14, true)).toBe('已清空 14 条记忆和往事');
    expect(clearedToast(0, true)).toBe('已清空往事');
  });
});

describe('合并写的、改的', () => {
  it('合并写的：「洛璃 · 合并 · 时间」，用助手的名字（同整理）', () => {
    const m = memory({ createdBy: 'merge', updatedBy: 'merge', digest: true });
    expect(byline(m, '洛璃', NOW)).toBe('洛璃 · 合并 · 11-20 14:02');
    expect(byline(m, '诺里', NOW)).toBe('诺里 · 合并 · 11-20 14:02');
    expect(whoOf('merge', '洛璃')).toBe('合并');
  });

  it('合并改过的：接「 · 合并于 … 更新」；面板改过的接「 · 面板于 … 更新」', () => {
    const merged = memory({
      createdBy: 'merge',
      updatedAt: at(2026, 11, 22, 4, 0),
      updatedBy: 'merge',
    });
    expect(byline(merged, '洛璃', NOW)).toBe('洛璃 · 合并 · 11-20 14:02 · 合并于 11-22 04:00 更新');
    const edited = memory({
      createdBy: 'merge',
      updatedAt: at(2026, 11, 22, 9, 10),
      updatedBy: 'panel',
    });
    expect(byline(edited, '洛璃', NOW)).toBe('洛璃 · 合并 · 11-20 14:02 · 面板于 11-22 09:10 更新');
    // 普通的记忆被合并改短了
    const trimmed = memory({ updatedAt: at(2026, 11, 22, 4, 0), updatedBy: 'merge' });
    expect(byline(trimmed, '洛璃', NOW)).toBe('洛璃 · 11-20 14:02 · 合并于 11-22 04:00 更新');
  });

  it('最近的改动的标题：「删除 · 合并 · 时间」「更新 · 合并 · 时间」', () => {
    const b = (kind: 'delete' | 'update'): MemoryBackup => ({
      id: 1,
      kind,
      changedAt: at(2026, 11, 30, 14, 2),
      changedBy: 'merge',
      memory: memory(),
    });
    expect(backupTitle(b('delete'), NOW)).toBe('删除 · 合并 · 11-30 14:02');
    expect(backupTitle(b('update'), NOW)).toBe('更新 · 合并 · 11-30 14:02');
  });

  it('往事的更新留底：往事还在时下面一行写现在的往事，往事没了没有这一行；不去普通的记忆里找', () => {
    const old: MemoryBackup = {
      id: 2,
      kind: 'update',
      changedAt: at(2026, 11, 30, 4, 0),
      changedBy: 'merge',
      memory: memory({ ref: 'd1d1d1', digest: true, content: '旧版' }),
    };
    const now = memory({ ref: 'd1d1d1', digest: true, content: '新版' });
    expect(currentOf(old, [], now)).toBe('当前内容：新版');
    expect(currentOf(old, [], undefined)).toBeNull();
    // 同编号的普通记忆不算
    expect(currentOf(old, [memory({ ref: 'd1d1d1', content: '别的' })], undefined)).toBeNull();
  });
});

describe('立即合并的提示', () => {
  it('合并了：往事更新了写「往事已更新，」，更新、删除的条数为 0 的省掉', () => {
    expect(mergedToast({ digest: true, updated: 2, deleted: 5 })).toBe(
      '已合并：往事已更新，更新 2 条、删除 5 条',
    );
    expect(mergedToast({ digest: true, updated: 0, deleted: 5 })).toBe(
      '已合并：往事已更新，删除 5 条',
    );
    expect(mergedToast({ digest: true, updated: 3, deleted: 0 })).toBe(
      '已合并：往事已更新，更新 3 条',
    );
    expect(mergedToast({ digest: true, updated: 0, deleted: 0 })).toBe('已合并：往事已更新');
  });

  it('往事没变：去掉「往事已更新，」', () => {
    expect(mergedToast({ digest: false, updated: 2, deleted: 5 })).toBe(
      '已合并：更新 2 条、删除 5 条',
    );
    expect(mergedToast({ digest: false, updated: 0, deleted: 1 })).toBe('已合并：删除 1 条');
  });

  it('三样都是 0 不会出现；万一来了按「无需合并」说', () => {
    expect(mergedToast({ digest: false, updated: 0, deleted: 0 })).toBe('无需合并');
  });

  it('出错的字：正在合并，连不上写「未合并：核心服务未响应」', () => {
    expect(problemText('merge', { error: 'x', code: 'merging' }, DEFAULT_LIMITS)).toBe(
      '正在合并，请稍后',
    );
    expect(failedText('merge')).toBe('未合并：核心服务未响应');
  });

  it('合并做完的提示条：合并了、不用合并（各种原因同一句）是普通的，失败（各种原因同一句）是红色的', () => {
    expect(mergeEndToast({ result: 'merged', digest: true, updated: 2, deleted: 5 })).toEqual({
      text: '已合并：往事已更新，更新 2 条、删除 5 条',
      danger: false,
    });
    for (const reason of ['no-candidates', 'declined', 'unchanged'] as const) {
      expect(mergeEndToast({ result: 'nothing', reason })).toEqual({
        text: '无需合并',
        danger: false,
      });
    }
    for (const reason of ['error', 'exhausted', 'conflict', 'aborted'] as const) {
      expect(mergeEndToast({ result: 'failed', reason })).toEqual({
        text: '合并失败',
        danger: true,
      });
    }
  });
});

describe('时间和一条的小字', () => {
  it('时间和全站一样（带钟点的那种）：今天写时分，昨天写「昨天 时:分」，更早的写月-日 时:分（补零），不是今年的带年份', () => {
    expect(stamp(at(2026, 12, 4, 9, 7), NOW)).toBe('09:07');
    expect(stamp(at(2026, 12, 3, 23, 59), NOW)).toBe('昨天 23:59');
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
    expect(whoOf('plugin:demo', '洛璃')).toBe('插件 demo');
  });

  it('插件新增的：写「插件 {插件名}」，不用助手的名字', () => {
    const m = memory({ createdBy: 'plugin:demo', updatedBy: 'plugin:demo' });
    expect(byline(m, '洛璃', NOW)).toBe('插件 demo · 11-20 14:02');
    expect(byline(m, '诺里', NOW)).toBe('插件 demo · 11-20 14:02');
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
    changedAt: at(2026, 11, 30, 14, 2),
    changedBy: 'assistant',
    memory: memory(),
    ...more,
  });

  it('标题：删除、更新加时间', () => {
    expect(backupTitle(backup('delete'), NOW)).toBe('删除 · 11-30 14:02');
    expect(backupTitle(backup('update'), NOW)).toBe('更新 · 11-30 14:02');
  });

  it('整理改的（changedBy 是 curate）写「删除 · 整理 · 时间」「更新 · 整理 · 时间」', () => {
    expect(backupTitle(backup('delete', { changedBy: 'curate' }), NOW)).toBe(
      '删除 · 整理 · 11-30 14:02',
    );
    expect(backupTitle(backup('update', { changedBy: 'curate' }), NOW)).toBe(
      '更新 · 整理 · 11-30 14:02',
    );
  });

  it('核心服务太旧、没给 changedBy 时按洛璃改的写', () => {
    const old = { ...backup('delete') } as Partial<MemoryBackup>;
    delete old.changedBy;
    expect(backupTitle(old as MemoryBackup, NOW)).toBe('删除 · 11-30 14:02');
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

describe('开关', () => {
  it('开关：只有明确写了关（false）才算关；还没读到、读不到这一项算开', () => {
    expect(memoryOn({ value: false })).toBe(false);
    expect(memoryOn({ value: true })).toBe(true);
    expect(memoryOn({})).toBe(true);
    expect(memoryOn(undefined)).toBe(true);
  });
});
