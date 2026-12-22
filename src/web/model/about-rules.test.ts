import { describe, expect, it } from 'vitest';
import type { SettingItem } from '../../server/types';
import { rowMark, storedValue, tgSummary } from './about-rules';

/* Telegram 四项在中栏上的概况和记号 */

const base = { group: 'telegram', required: false } as const;

describe('tgSummary', () => {
  it('群、用户写个数', () => {
    expect(tgSummary('LUOLI_TELEGRAM_CHATS', ['-1001', '-1002', '-1003'])).toBe('3 个');
    expect(tgSummary('LUOLI_TELEGRAM_USERS', [])).toBe('0 个');
    expect(tgSummary('LUOLI_TELEGRAM_USERS', undefined)).toBe('0 个');
  });

  it('唤醒词用顿号连，一个都没有写未设置', () => {
    expect(tgSummary('LUOLI_WAKE_WORDS', ['nori', '洛璃'])).toBe('nori、洛璃');
    expect(tgSummary('LUOLI_WAKE_WORDS', [])).toBe('未设置');
  });

  it('出错提示写当前的文字，没有写未设置', () => {
    expect(tgSummary('LUOLI_TELEGRAM_ERROR_TEXT', '出错了，稍后再试。')).toBe('出错了，稍后再试。');
    expect(tgSummary('LUOLI_TELEGRAM_ERROR_TEXT', '')).toBe('未设置');
    expect(tgSummary('LUOLI_TELEGRAM_ERROR_TEXT', undefined)).toBe('未设置');
  });
});

describe('storedValue', () => {
  it('只给存着的值：设置里有就是它的值，没有这一项、是密钥时没有', () => {
    const items = {
      LUOLI_WAKE_WORDS: {
        ...base,
        name: 'LUOLI_WAKE_WORDS',
        kind: 'words',
        source: 'env',
        value: ['nori'],
      },
      LUOLI_API_KEY: { ...base, name: 'LUOLI_API_KEY', kind: 'secret', source: 'env', set: true },
    } as unknown as Record<string, SettingItem>;
    expect(storedValue(items, 'LUOLI_WAKE_WORDS')).toEqual(['nori']);
    expect(storedValue(items, 'LUOLI_API_KEY')).toBeUndefined();
    expect(storedValue(items, 'LUOLI_GONE')).toBeUndefined();
  });
});

describe('rowMark', () => {
  const name = 'LUOLI_TELEGRAM_ERROR_TEXT';

  it('平时没有记号', () => {
    expect(rowMark({ busy: {}, errors: {} }, name)).toBeNull();
    expect(
      rowMark({ busy: { OTHER: true }, errors: { OTHER: { code: 'failed' } } }, name),
    ).toBeNull();
  });

  it('正在存：保存中', () => {
    expect(rowMark({ busy: { [name]: true }, errors: {} }, name)).toBe('saving');
  });

  it('没存进去（核心服务没收、没响应、面板自己先查没过）：未保存', () => {
    expect(rowMark({ busy: {}, errors: { [name]: { code: 'failed' } } }, name)).toBe('unsaved');
    expect(rowMark({ busy: {}, errors: { [name]: { code: 'rejected' } } }, name)).toBe('unsaved');
    expect(rowMark({ busy: {}, errors: { [name]: { code: 'words' } } }, name)).toBe('unsaved');
  });

  it('重试时又在存：保存中；放弃修改（原因去掉）以后恢复正常', () => {
    const errors = { [name]: { code: 'failed' } };
    expect(rowMark({ busy: { [name]: true }, errors }, name)).toBe('saving');
    expect(rowMark({ busy: {}, errors: {} }, name)).toBeNull();
  });
});
