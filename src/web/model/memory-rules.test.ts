import { describe, expect, it } from 'vitest';
import type { Memory } from '../../server/types';
import {
  DEFAULT_LIMITS,
  checkMemory,
  checkText,
  labelOf,
  maxCharsOf,
  memoryOn,
  mergeEndToast,
  problemText,
  sameContent,
  stamp,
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
});

describe('合并往事的提示', () => {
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
});

describe('接口的代号换成面板的字', () => {
  const limits = DEFAULT_LIMITS;
  const text = (op: Parameters<typeof problemText>[0], code: string, more = {}) =>
    problemText(op, { error: '服务说的那一句', code, ...more } as never, limits);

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
