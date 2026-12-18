import { describe, expect, it } from 'vitest';
import type { SettingItem } from '../../server/types';
import type { ValueItem } from './settings-rules';
import { SOURCE_TEXT, aboutSetting, rowMark, storedValue, tgSummary } from './about-rules';

/* Telegram 四项右栏里那张表：哪几行有、值怎么写、「恢复为」写什么；四项在中栏上的概况 */

const base = { group: 'telegram', required: false } as const;
const words = (over: Record<string, unknown> = {}) =>
  ({
    ...base,
    name: 'LUOLI_WAKE_WORDS',
    kind: 'words',
    source: 'default',
    value: ['nori'],
    default: ['nori'],
    ...over,
  }) as ValueItem;
const kv = (v: ReturnType<typeof aboutSetting>) =>
  Object.fromEntries(v.rows.map((r) => [r.k, r.v]));

describe('aboutSetting', () => {
  it('唤醒词：默认值、来历、环境变量；当前的值不列', () => {
    const v = aboutSetting('LUOLI_WAKE_WORDS', words());
    expect(v.rows).toEqual([
      { k: '默认值', v: 'nori' },
      { k: '值的来历', v: '默认值' },
      { k: '环境变量', v: 'LUOLI_WAKE_WORDS', mono: true },
    ]);
    expect(v.restoreTo).toBeUndefined();
  });

  it('来历三种的写法', () => {
    expect(SOURCE_TEXT).toEqual({ file: '在面板中修改', env: '来自 .env', default: '默认值' });
    for (const source of ['file', 'env', 'default'] as const) {
      expect(kv(aboutSetting('LUOLI_WAKE_WORDS', words({ source })))['值的来历']).toBe(
        SOURCE_TEXT[source],
      );
    }
  });

  it('来历是「在面板中修改」：有「恢复为」，写法同运行信息那张表（值带来源）', () => {
    const toDefault = aboutSetting(
      'LUOLI_WAKE_WORDS',
      words({ source: 'file', value: ['洛璃'], fallback: { source: 'default', value: ['nori'] } }),
    );
    expect(toDefault.restoreTo).toBe('nori（默认）');
    const toEnv = aboutSetting(
      'LUOLI_WAKE_WORDS',
      words({
        source: 'file',
        value: ['洛璃'],
        fallback: { source: 'env', value: ['nori', 'lili'] },
      }),
    );
    expect(toEnv.restoreTo).toBe('nori、lili（.env）');
    const none = aboutSetting(
      'LUOLI_WAKE_WORDS',
      words({ source: 'file', value: ['洛璃'], fallback: undefined }),
    );
    expect(none.restoreTo).toBe('未设置');
  });

  it('列表的默认值用顿号连，空的写空；没有默认值的项不写默认值', () => {
    expect(
      kv(aboutSetting('LUOLI_WAKE_WORDS', words({ default: ['nori', '洛璃'] })))['默认值'],
    ).toBe('nori、洛璃');
    const ids = {
      ...base,
      name: 'LUOLI_TELEGRAM_CHATS',
      kind: 'ids',
      source: 'env',
      value: ['-1001'],
      default: [],
    } as unknown as ValueItem;
    expect(kv(aboutSetting('LUOLI_TELEGRAM_CHATS', ids))['默认值']).toBe('空');
    const text = {
      ...base,
      name: 'LUOLI_TELEGRAM_ERROR_TEXT',
      kind: 'text',
      source: 'env',
      value: '出错了',
    } as ValueItem;
    const v = aboutSetting('LUOLI_TELEGRAM_ERROR_TEXT', text);
    expect(v.rows.map((r) => r.k)).toEqual(['值的来历', '环境变量']);
  });
});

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
