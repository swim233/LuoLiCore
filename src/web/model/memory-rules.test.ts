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

/* 记忆的纯逻辑：头的字、小字那一行、时间的写法、字数怎么数、自己先查的几条、代号换成字、开关 */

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
});

describe('合并写的、改的', () => {
  it('合并写的：「洛璃 · 合并 · 时间」，用助手的名字（同整理）', () => {
    const m = memory({ createdBy: 'merge', updatedBy: 'merge', digest: true });
    expect(byline(m, '洛璃', NOW)).toBe('洛璃 · 合并 · 11-20 14:02');
    expect(byline(m, '诺里', NOW)).toBe('诺里 · 合并 · 11-20 14:02');
    expect(whoOf('merge', '洛璃')).toBe('合并');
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

describe('合并往事的提示', () => {
  it('合并了：往事更新了写「往事已更新，」，更新、删除的条数为 0 的省掉', () => {
    expect(mergedToast({ digest: true, updated: 2, deleted: 5 })).toBe(
      '合并往事完成：往事已更新，更新 2 条、删除 5 条',
    );
    expect(mergedToast({ digest: true, updated: 0, deleted: 5 })).toBe(
      '合并往事完成：往事已更新，删除 5 条',
    );
    expect(mergedToast({ digest: true, updated: 3, deleted: 0 })).toBe(
      '合并往事完成：往事已更新，更新 3 条',
    );
    expect(mergedToast({ digest: true, updated: 0, deleted: 0 })).toBe('合并往事完成：往事已更新');
  });

  it('往事没变：去掉「往事已更新，」', () => {
    expect(mergedToast({ digest: false, updated: 2, deleted: 5 })).toBe(
      '合并往事完成：更新 2 条、删除 5 条',
    );
    expect(mergedToast({ digest: false, updated: 0, deleted: 1 })).toBe('合并往事完成：删除 1 条');
  });

  it('合并做完的提示条：合并了、不用合并（各种原因同一句）是普通的，失败（各种原因同一句）是红色的', () => {
    expect(mergeEndToast({ result: 'merged', digest: true, updated: 2, deleted: 5 })).toEqual({
      text: '合并往事完成：往事已更新，更新 2 条、删除 5 条',
      danger: false,
    });
    for (const reason of ['no-candidates', 'declined', 'unchanged'] as const) {
      expect(mergeEndToast({ result: 'nothing', reason })).toEqual({
        text: '无需合并往事',
        danger: false,
      });
    }
    for (const reason of ['error', 'exhausted', 'conflict', 'aborted'] as const) {
      expect(mergeEndToast({ result: 'failed', reason })).toEqual({
        text: '合并往事失败',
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

describe('最近的改动', () => {
  const backup = (kind: 'delete' | 'update', more: Partial<MemoryBackup> = {}): MemoryBackup => ({
    id: 1,
    kind,
    changedAt: at(2026, 11, 30, 14, 2),
    changedBy: 'assistant',
    memory: memory(),
    ...more,
  });

  it('整理改的（changedBy 是 curate）写「删除 · 整理 · 时间」「更新 · 整理 · 时间」', () => {
    expect(backupTitle(backup('delete', { changedBy: 'curate' }), NOW)).toBe(
      '删除 · 整理 · 11-30 14:02',
    );
    expect(backupTitle(backup('update', { changedBy: 'curate' }), NOW)).toBe(
      '更新 · 整理 · 11-30 14:02',
    );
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

  it('已达上限：新增、恢复、撤销各一句，数用接口给的', () => {
    expect(text('add', 'full')).toBe('此会话的记忆已达上限（100 条）');
    expect(text('restore', 'full')).toBe('此会话的记忆已达上限（100 条），请先删除几条');
    expect(text('undo', 'full')).toBe('撤销后将超过上限（100 条），请先删除几条');
    // 合并后的那份不是「此会话的」
    expect(problemText('restore', { error: 'x', code: 'full' }, { ...limits, shared: true })).toBe(
      '记忆已达上限（100 条），请先删除几条',
    );
    expect(
      problemText('add', { error: 'x', code: 'full' }, { ...limits, perConversation: 20 }),
    ).toBe('此会话的记忆已达上限（20 条）');
    expect(problemText('add', { error: 'x', code: 'too-long' }, { ...limits, maxChars: 80 })).toBe(
      '记忆内容超过 80 字',
    );
  });

  it('不认得的代号（或没有代号）显示接口给的那一句', () => {
    expect(text('add', 'something-new')).toBe('服务说的那一句');
    expect(problemText('add', { error: '请求体不是 JSON' }, limits)).toBe('请求体不是 JSON');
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
