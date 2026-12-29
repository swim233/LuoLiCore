import { describe, expect, it } from 'vitest';
import type { SettingItem } from '../../server/types';
import { rowMark, storedValue } from './about-rules';

/* 设置中栏上点开才能改的几行（如唤醒词）：存着的值、名称后面的记号 */

const base = { group: 'telegram', required: false } as const;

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

  it('没存进去（核心服务没收、没响应、面板自己先查没过）：未保存', () => {
    expect(rowMark({ busy: {}, errors: { [name]: { code: 'failed' } } }, name)).toBe('unsaved');
    expect(rowMark({ busy: {}, errors: { [name]: { code: 'rejected' } } }, name)).toBe('unsaved');
    expect(rowMark({ busy: {}, errors: { [name]: { code: 'words' } } }, name)).toBe('unsaved');
  });
});
