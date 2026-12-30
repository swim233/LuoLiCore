import { describe, expect, it } from 'vitest';
import { normalizeRaw, problemText, type SettingName } from './definitions.js';
import { parseSetting } from './test-model.js';

/** 一项的原始值照启动时的做法解析：规整后为空的算未设置 */
function check(name: SettingName, raw: string) {
  const normalized = normalizeRaw(raw);
  if (normalized === undefined) return { unset: true } as const;
  const result = parseSetting(name, normalized);
  return result.ok ? { value: result.value } : { problem: problemText(result.problem) };
}

describe('每种类型的值', () => {
  it('整数：只有数字，在范围里；有上下限的和只有下限的说法不同', () => {
    expect(check('LUOLI_MAX_RETRIES', '0')).toEqual({ value: 0 });
    expect(check('LUOLI_MAX_STEPS', ' 007 ')).toEqual({ value: 7 });
    expect(check('LUOLI_REQUEST_LOG_DAYS', '36500')).toEqual({ value: 36500 });
    for (const raw of ['-1', '1.5', '1e3', '+3', 'abc', '36501']) {
      expect(check('LUOLI_REQUEST_LOG_DAYS', raw)).toEqual({
        problem: '须为 0 至 36500 之间的整数',
      });
    }
    for (const raw of ['1', '0', '-2', '2.0']) {
      expect(check('LUOLI_MAX_STEPS', raw)).toEqual({ problem: '须为不小于 2 的整数' });
    }
    // 只有下限的：乘上单位（毫秒）以后仍要是安全整数
    expect(
      check('LUOLI_IDLE_MINUTES', String(Math.floor(Number.MAX_SAFE_INTEGER / 60_000))),
    ).toEqual({ value: Math.floor(Number.MAX_SAFE_INTEGER / 60_000) });
    expect(
      check('LUOLI_IDLE_MINUTES', String(Math.floor(Number.MAX_SAFE_INTEGER / 60_000) + 1)),
    ).toEqual({ problem: '须为不小于 1 的整数' });
    expect(check('LUOLI_COMPRESS_TOKENS', '99999999999999999999')).toEqual({
      problem: '须为不小于 1 的整数',
    });
  });

  it('id 列表：逗号隔开，空的项跳过，规范成 Telegram 的写法、去重；可以一项都没有；出错时说第几项', () => {
    expect(check('LUOLI_TELEGRAM_CHATS', '-1001, ,-01001,-0,0,007, 7')).toEqual({
      value: ['-1001', '0', '7'],
    });
    expect(check('LUOLI_TELEGRAM_USERS', ',,')).toEqual({ value: [] });
    expect(check('LUOLI_TELEGRAM_USERS', '11,,1.5')).toEqual({ problem: '第 3 项不是数字 id' });
    expect(check('LUOLI_TELEGRAM_USERS', '@alice')).toEqual({ problem: '第 1 项不是数字 id' });
  });
});
