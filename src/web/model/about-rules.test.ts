import { describe, expect, it } from 'vitest';
import type { SettingItem, SettingValue } from '../../server/types';
import {
  SOURCE_TEXT,
  UNBOUNDED_MAX,
  aboutAppearance,
  aboutSetting,
  aboutToken,
  optionsText,
  rangeText,
  rowMark,
  storedValue,
  tgSummary,
} from './about-rules';

/* 「关于此项」那张表：哪几行有、值怎么写、「恢复为」写什么；Telegram 四行的概况 */

const base = { group: 'reply', required: false } as const;
const int = (over: Record<string, unknown> = {}) =>
  ({
    ...base,
    name: 'LUOLI_MAX_STEPS',
    kind: 'int',
    source: 'default',
    value: 50,
    default: 50,
    min: 1,
    max: 200,
    ...over,
  }) as SettingItem;
const field = { name: 'LUOLI_MAX_STEPS', label: '最多步数', unit: '步' };
const kv = (v: ReturnType<typeof aboutSetting>) =>
  Object.fromEntries(v.rows.map((r) => [r.k, r.v]));

describe('rangeText', () => {
  it('两头都有、只有下限、都没有', () => {
    expect(rangeText(2, 60)).toBe('2 至 60');
    expect(rangeText(0, undefined)).toBe('不小于 0');
    expect(rangeText(undefined, undefined)).toBeNull();
  });

  it('只有上限时下限按 0 写', () => {
    expect(rangeText(undefined, 10)).toBe('0 至 10');
  });

  it('上限大到没有意义（接口给的是毫秒换算后的安全整数）时当作没有上限', () => {
    expect(UNBOUNDED_MAX).toBe(2147483);
    expect(rangeText(1, 2147483)).toBe('不小于 1');
    expect(rangeText(1, 2147483 + 1)).toBe('不小于 1');
    expect(rangeText(1, 2147482)).toBe('1 至 2147482');
    expect(rangeText(undefined, 2147483)).toBeNull();
  });
});

describe('aboutSetting', () => {
  it('整数项：当前的值带单位、默认值、取值范围、来历、环境变量', () => {
    const v = aboutSetting(field, int(), '较长的说明');
    expect(v.title).toBe('最多步数');
    expect(v.desc).toBe('较长的说明');
    expect(v.rows).toEqual([
      { k: '当前的值', v: '50 步' },
      { k: '默认值', v: '50 步' },
      { k: '取值范围', v: '1 至 200' },
      { k: '值的来历', v: '默认值' },
      { k: '环境变量', v: 'LUOLI_MAX_STEPS', mono: true },
    ]);
    expect(v.restoreTo).toBeUndefined();
  });

  it('来历三种的写法', () => {
    expect(SOURCE_TEXT).toEqual({ file: '在面板中修改', env: '来自 .env', default: '默认值' });
    for (const source of ['file', 'env', 'default'] as const) {
      expect(kv(aboutSetting(field, int({ source }), undefined))['值的来历']).toBe(
        SOURCE_TEXT[source],
      );
    }
  });

  it('来历是「在面板中修改」：有「恢复为」，写法同运行信息那张表（值带来源）', () => {
    const toDefault = aboutSetting(
      field,
      int({ source: 'file', value: 80, fallback: { source: 'default', value: 50 } }),
      undefined,
    );
    expect(toDefault.restoreTo).toBe('50 步（默认）');
    const toEnv = aboutSetting(
      field,
      int({ source: 'file', value: 80, fallback: { source: 'env', value: 60 } }),
      undefined,
    );
    expect(toEnv.restoreTo).toBe('60 步（.env）');
    const none = aboutSetting(
      field,
      int({ source: 'file', value: 80, fallback: undefined }),
      undefined,
    );
    expect(none.restoreTo).toBe('未设置');
  });

  it('只许几个值的整数项（Files API 文件保留时间）：写选项，不写取值范围', () => {
    const days = { name: 'LUOLI_FILES_API_DAYS', label: 'Files API 文件保留时间', unit: '天' };
    const v = aboutSetting(
      days,
      int({
        name: days.name,
        value: 30,
        default: 7,
        min: 1,
        max: 30,
        options: [1, 7, 30],
        source: 'file',
        fallback: { source: 'default', value: 7 },
      }),
      undefined,
    );
    expect(v.rows).toEqual([
      { k: '当前的值', v: '30 天' },
      { k: '默认值', v: '7 天' },
      { k: '选项', v: '1、7、30 天' },
      { k: '值的来历', v: '在面板中修改' },
      { k: '环境变量', v: 'LUOLI_FILES_API_DAYS', mono: true },
    ]);
    expect(v.restoreTo).toBe('7 天（默认）');
    expect(optionsText([1, 7, 30])).toBe('1、7、30');
  });

  it('超时项的上限是技术上的大数：取值范围只写不小于', () => {
    const v = aboutSetting(field, int({ min: 1, max: 2147483 }), undefined);
    expect(kv(v)['取值范围']).toBe('不小于 1');
  });

  it('没有默认值的项不写默认值；不是整数项不写取值范围', () => {
    const text = {
      ...base,
      name: 'LUOLI_NAME',
      kind: 'text',
      source: 'env',
      value: '洛璃',
    } as SettingItem;
    const v = aboutSetting({ name: 'LUOLI_NAME', label: '助手名称' }, text, undefined);
    expect(v.rows.map((r) => r.k)).toEqual(['当前的值', '值的来历', '环境变量']);
  });

  it('开关写开、关；列表用顿号连；空的写空', () => {
    const sw = (value: boolean) =>
      ({ ...base, name: 'S', kind: 'switch', source: 'env', value, default: true }) as SettingItem;
    expect(kv(aboutSetting({ name: 'S', label: 's' }, sw(false), undefined))).toMatchObject({
      当前的值: '关',
      默认值: '开',
    });
    const words = (value: SettingValue) =>
      ({
        ...base,
        name: 'W',
        kind: 'words',
        source: 'file',
        value,
        default: ['nori'],
      }) as SettingItem;
    expect(
      kv(aboutSetting({ name: 'W', label: 'w' }, words(['nori', '洛璃']), undefined))['当前的值'],
    ).toBe('nori、洛璃');
    expect(kv(aboutSetting({ name: 'W', label: 'w' }, words([]), undefined))['当前的值']).toBe(
      '空',
    );
  });

  it('密钥只写已设置、未设置，没有默认值和取值范围；恢复为不显示值', () => {
    const key = (set: boolean, fallbackSet: boolean) =>
      ({
        ...base,
        name: 'LUOLI_API_KEY',
        kind: 'secret',
        source: 'file',
        set,
        fallback: { source: 'env', set: fallbackSet },
      }) as SettingItem;
    const f = { name: 'LUOLI_API_KEY', label: 'API key' };
    const a = aboutSetting(f, key(true, true), undefined);
    expect(a.secret).toBe(true);
    expect(a.rows.map((r) => [r.k, r.v])).toEqual([
      ['当前的值', '已设置'],
      ['值的来历', '在面板中修改'],
      ['环境变量', 'LUOLI_API_KEY'],
    ]);
    expect(a.restoreTo).toBe('.env 中的值');
    expect(aboutSetting(f, key(false, false), undefined).restoreTo).toBe('未设置');
    expect(kv(aboutSetting(f, key(false, false), undefined))['当前的值']).toBe('未设置');
  });

  it('value: false 时不列当前的值（Telegram 四项的右栏：控件就是当前的值）', () => {
    const v = aboutSetting(field, int(), undefined, { value: false });
    expect(v.rows.map((r) => r.k)).toEqual(['默认值', '取值范围', '值的来历', '环境变量']);
  });
});

describe('aboutToken', () => {
  it('Bot token：只读，已设置、来自 .env、环境变量名，下面一句，没有恢复', () => {
    const f = { name: 'LUOLI_TELEGRAM_TOKEN', label: 'Bot token' };
    const v = aboutToken(f, true, '在 .env 中修改，重启核心服务后生效。');
    expect(v.readonly).toBe(true);
    expect(v.rows).toEqual([
      { k: '当前的值', v: '已设置' },
      { k: '值的来历', v: '来自 .env' },
      { k: '环境变量', v: 'LUOLI_TELEGRAM_TOKEN', mono: true },
    ]);
    expect(v.foot).toBe('仅在启动时读取。');
    expect(v.restoreTo).toBeUndefined();
    expect(aboutToken(f, false, undefined).rows[0].v).toBe('未设置');
  });
});

describe('aboutAppearance', () => {
  it('「外观」的项：说明、默认值（有才写）、保存位置；没有来历、环境变量、恢复', () => {
    const v = aboutAppearance({ label: '动画', default: '跟随系统' });
    expect(v.rows).toEqual([
      { k: '默认值', v: '跟随系统' },
      { k: '保存位置', v: '仅保存在此浏览器' },
    ]);
    expect(v.restoreTo).toBeUndefined();
    const fps = aboutAppearance({ label: '帧率显示', desc: '在页面角上显示帧率。' });
    expect(fps.rows).toEqual([{ k: '保存位置', v: '仅保存在此浏览器' }]);
    expect(fps.desc).toBe('在页面角上显示帧率。');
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
