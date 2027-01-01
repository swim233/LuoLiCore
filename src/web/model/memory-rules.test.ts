import { describe, expect, it } from 'vitest';
import { checkMemory, checkText, memoryOn, mergeEndToast } from './memory-rules';

/* 记忆的纯逻辑：字数怎么数、保存之前自己先查的几条、合并往事的提示、开关 */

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

describe('开关', () => {
  it('开关：只有明确写了关（false）才算关；还没读到、读不到这一项算开', () => {
    expect(memoryOn({ value: false })).toBe(false);
    expect(memoryOn({ value: true })).toBe(true);
    expect(memoryOn({})).toBe(true);
    expect(memoryOn(undefined)).toBe(true);
  });
});
