import { describe, expect, it } from 'vitest';
import type { SettingItem } from '../../server/types';
import { rowMark, storedValue, wakeWordsSummary } from './about-rules';

/* 唤醒词在中栏上的概况，点开才能改的几行的记号 */

const base = { group: 'telegram', required: false } as const;

describe('wakeWordsSummary', () => {
  it('用顿号连，一个都没有、没有这一项时写未设置', () => {
    expect(wakeWordsSummary(['nori', '洛璃'])).toBe('nori、洛璃');
    expect(wakeWordsSummary([])).toBe('未设置');
    expect(wakeWordsSummary(undefined)).toBe('未设置');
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
  const name = 'LUOLI_WAKE_WORDS';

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
