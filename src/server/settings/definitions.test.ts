import { describe, expect, it } from 'vitest';
import {
  defaultOf,
  normalizeRaw,
  problemText,
  settingDefinitions,
  type SettingName,
} from './definitions.js';
import { parseSetting } from './test-model.js';

/** 一项的原始值照启动时的做法解析：规整后为空的算未设置 */
function check(name: SettingName, raw: string) {
  const normalized = normalizeRaw(raw);
  if (normalized === undefined) return { unset: true } as const;
  const result = parseSetting(name, normalized);
  return result.ok ? { value: result.value } : { problem: problemText(result.problem) };
}

describe('设置的定义表', () => {
  it('逐行对着手写的表：名字、分组、类型、默认值、上下限（字面值）', () => {
    // [名字, 分组, 类型, 默认值, 下限, 上限]；默认值 undefined 是没有默认值（LUOLI_WEB_NAME 是系统用户名）
    const table: Array<[string, string, string, unknown, number?, number?]> = [
      ['LUOLI_NAME', 'general', 'text', '洛璃'],
      ['LUOLI_WEB_NAME', 'general', 'text', 'alice'],
      ['LUOLI_REQUEST_LOG', 'general', 'switch', true],
      ['LUOLI_REQUEST_LOG_DAYS', 'general', 'int', 30, 0, 36500],
      ['LUOLI_TIMEZONE', 'general', 'text', undefined],
      ['LUOLI_BASE_URL', 'model', 'url', undefined],
      ['LUOLI_API_KEY', 'model', 'secret', undefined],
      ['LUOLI_MODEL_HEADERS', 'model', 'secret', undefined],
      ['LUOLI_MODEL', 'model', 'text', undefined],
      ['LUOLI_SESSION_HEADER', 'model', 'switch', true],
      ['LUOLI_FILES_API', 'model', 'switch', false],
      ['LUOLI_FILES_API_DAYS', 'model', 'int', 7, 1, 30],
      ['LUOLI_MAX_RETRIES', 'model', 'int', 2, 0],
      ['LUOLI_FIRST_CHUNK_TIMEOUT', 'model', 'int', 60, 1, 2147483],
      ['LUOLI_CHUNK_TIMEOUT', 'model', 'int', 30, 1, 2147483],
      ['LUOLI_EMBEDDING_BASE_URL', 'model', 'url', undefined],
      ['LUOLI_EMBEDDING_MODEL', 'model', 'text', undefined],
      ['LUOLI_EMBEDDING_API_KEY', 'model', 'secret', undefined],
      ['LUOLI_EMBEDDING_QUERY_PREFIX', 'model', 'text', 'task: search result | query:'],
      ['LUOLI_EMBEDDING_DOCUMENT_PREFIX', 'model', 'text', 'title: none | text:'],
      ['LUOLI_MAX_STEPS', 'reply', 'int', 50, 2],
      ['LUOLI_REPLY_TIMEOUT', 'reply', 'int', 600, 1, 2147483],
      ['LUOLI_TOOL_TIMEOUT', 'reply', 'int', 60, 1, 2147483],
      ['LUOLI_TOOL_HISTORY_CHARS', 'reply', 'int', 2000, 1],
      ['LUOLI_IDLE_MINUTES', 'reply', 'int', 240, 1],
      ['LUOLI_COMPRESS_TOKENS', 'reply', 'int', 300000, 1],
      ['LUOLI_KEEP_MESSAGES', 'reply', 'int', 20, 1],
      ['LUOLI_SUMMARY_MAX_CHARS', 'reply', 'int', 1500, 1],
      ['LUOLI_MEMORY', 'reply', 'switch', true],
      ['LUOLI_MEMORY_CURATE', 'reply', 'switch', true],
      ['LUOLI_MEMORY_MERGE', 'reply', 'switch', true],
      ['LUOLI_IMAGE_CAPTIONS', 'reply', 'switch', true],
      ['LUOLI_WORKER', 'reply', 'switch', true],
      ['LUOLI_TELEGRAM_CHATS', 'telegram', 'ids', []],
      ['LUOLI_TELEGRAM_USERS', 'telegram', 'ids', []],
      ['LUOLI_TELEGRAM_OWNER', 'telegram', 'text', undefined],
      ['LUOLI_WAKE_WORDS', 'telegram', 'words', ['nori']],
      ['LUOLI_TELEGRAM_WAIT_SECONDS', 'telegram', 'int', 2, 1, 60],
      ['LUOLI_TELEGRAM_MAX_WAIT_SECONDS', 'telegram', 'int', 8, 1, 120],
      ['LUOLI_TELEGRAM_STALE_MINUTES', 'telegram', 'int', 60, 1],
      ['LUOLI_TELEGRAM_RICH', 'telegram', 'switch', true],
      ['LUOLI_TELEGRAM_USAGE', 'telegram', 'switch', true],
      ['LUOLI_LOGIN_NOTIFY', 'account', 'text', undefined],
    ];
    expect(
      settingDefinitions.map((definition) => [
        definition.name,
        definition.group,
        definition.kind,
        defaultOf(definition.name, () => 'alice'),
        ...('min' in definition ? [definition.min] : []),
        ...('max' in definition ? [definition.max] : []),
      ]),
    ).toEqual(table);
  });
});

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
