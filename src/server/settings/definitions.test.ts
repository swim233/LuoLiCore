import { describe, expect, it } from 'vitest';
import { conversationDefaults, segmentDefaults } from '../../core/index.js';
import {
  defaultOf,
  maxValueChars,
  normalizeRaw,
  problemText,
  settingDefinitions,
  type SettingName,
} from './definitions.js';
import { resolveSettings } from './settings.js';
import { parseSetting } from './test-model.js';

/** 一项的原始值照启动时的做法解析：规整后为空的算未设置 */
function check(name: SettingName, raw: string) {
  const normalized = normalizeRaw(raw);
  if (normalized === undefined) return { unset: true } as const;
  const result = parseSetting(name, normalized);
  return result.ok ? { value: result.value } : { problem: problemText(result.problem) };
}

describe('设置的定义表', () => {
  it('44 项，名字不重复，分组照通用、模型、回复、Telegram、账号的次序', () => {
    const names = settingDefinitions.map((definition) => definition.name);
    expect(names).toHaveLength(44);
    expect(new Set(names).size).toBe(44);
    const groups = settingDefinitions.map((definition) => definition.group);
    expect([...new Set(groups)]).toEqual(['general', 'model', 'reply', 'telegram', 'account']);
  });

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
      ['LUOLI_TELEGRAM_ERROR_TEXT', 'telegram', 'text', '（出了点问题，稍后再试）'],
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

  it('核心的几项默认值和核心用的是同一份（换成环境变量的单位）', () => {
    const { items } = resolveSettings({
      env: { LUOLI_BASE_URL: 'http://127.0.0.1:9', LUOLI_MODEL: 'm' },
      systemUser: () => 'alice',
    }) as { ok: true; items: Array<{ name: string; value: unknown }> };
    const value = (name: string) => items.find((item) => item.name === name)?.value;
    expect(value('LUOLI_MAX_RETRIES')).toBe(conversationDefaults.maxRetries);
    expect(value('LUOLI_FIRST_CHUNK_TIMEOUT')! as number).toBe(
      conversationDefaults.firstChunkMs / 1000,
    );
    expect(value('LUOLI_CHUNK_TIMEOUT')).toBe(conversationDefaults.chunkMs / 1000);
    expect(value('LUOLI_REPLY_TIMEOUT')).toBe(conversationDefaults.replyMs / 1000);
    expect(value('LUOLI_TOOL_TIMEOUT')).toBe(conversationDefaults.toolMs / 1000);
    expect(value('LUOLI_MAX_STEPS')).toBe(conversationDefaults.maxSteps);
    expect(value('LUOLI_TOOL_HISTORY_CHARS')).toBe(conversationDefaults.toolHistoryChars);
    expect(value('LUOLI_IDLE_MINUTES')).toBe(segmentDefaults.idleMs / 60_000);
    expect(value('LUOLI_COMPRESS_TOKENS')).toBe(segmentDefaults.compressTokens);
    expect(value('LUOLI_KEEP_MESSAGES')).toBe(segmentDefaults.keepMessages);
    expect(value('LUOLI_SUMMARY_MAX_CHARS')).toBe(segmentDefaults.summaryMaxChars);
    expect(value('LUOLI_MEMORY')).toBe(conversationDefaults.memory);
    expect(value('LUOLI_WEB_NAME')).toBe('alice');
    expect(value('LUOLI_API_KEY')).toBeUndefined();
  });
});

describe('每种类型的值', () => {
  it('所有项：去掉首尾空白，空的、只有空白的算未设置', () => {
    for (const { name } of settingDefinitions) {
      expect(check(name, '')).toEqual({ unset: true });
      expect(check(name, ' \t ')).toEqual({ unset: true });
    }
  });

  it('文字、密钥：照原样（去掉首尾空白）；名称最多 100 个字符，出错提示最多 1000 个，别的最多 4000 个', () => {
    expect(check('LUOLI_NAME', '  小 璃  ')).toEqual({ value: '小 璃' });
    expect(check('LUOLI_API_KEY', ' sk-abc ')).toEqual({ value: 'sk-abc' });
    expect(check('LUOLI_NAME', '璃'.repeat(100))).toEqual({ value: '璃'.repeat(100) });
    expect(check('LUOLI_NAME', '璃'.repeat(101))).toEqual({ problem: '不可超过 100 个字符' });
    expect(check('LUOLI_WEB_NAME', 'a'.repeat(101))).toEqual({ problem: '不可超过 100 个字符' });
    expect(check('LUOLI_TELEGRAM_ERROR_TEXT', 'a'.repeat(1001))).toEqual({
      problem: '不可超过 1000 个字符',
    });
    expect(check('LUOLI_MODEL', 'm'.repeat(maxValueChars))).toEqual({
      value: 'm'.repeat(maxValueChars),
    });
    for (const name of ['LUOLI_MODEL', 'LUOLI_API_KEY', 'LUOLI_TELEGRAM_CHATS'] as const) {
      expect(check(name, '1'.repeat(4001))).toEqual({ problem: '不可超过 4000 个字符' });
    }
    // 按字符数，不按 UTF-16 的长度
    expect(check('LUOLI_NAME', '😀'.repeat(100))).toEqual({ value: '😀'.repeat(100) });
  });

  it('所有项：中间不能有换行等控制字符', () => {
    for (const raw of ['a\nb', 'a\rb', 'a\tb', 'a\u0000b', 'a\u007fb', 'a\u2028b']) {
      for (const name of ['LUOLI_NAME', 'LUOLI_API_KEY', 'LUOLI_MAX_STEPS'] as const) {
        expect(check(name, raw)).toEqual({ problem: '不可包含换行等控制字符' });
      }
    }
  });

  it('地址：合法的 URL，http 或 https', () => {
    expect(check('LUOLI_BASE_URL', ' https://api.example.com/v1 ')).toEqual({
      value: 'https://api.example.com/v1',
    });
    expect(check('LUOLI_BASE_URL', 'http://127.0.0.1:8080')).toEqual({
      value: 'http://127.0.0.1:8080',
    });
    expect(check('LUOLI_BASE_URL', 'not a url')).toEqual({ problem: '不是合法的 URL' });
    for (const raw of ['ftp://example.com', 'file:///etc/passwd', 'javascript:alert(1)']) {
      expect(check('LUOLI_BASE_URL', raw)).toEqual({ problem: '须以 http:// 或 https:// 开头' });
    }
  });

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

  it('只许几个值的整数（Files API 文件保留时间）：1、7、30 以外的，范围内外都是同一句', () => {
    for (const days of [1, 7, 30]) {
      expect(check('LUOLI_FILES_API_DAYS', String(days))).toEqual({ value: days });
    }
    expect(check('LUOLI_FILES_API_DAYS', '007')).toEqual({ value: 7 });
    for (const raw of ['2', '14', '0', '31', '-1', '7.0', 'abc']) {
      expect(check('LUOLI_FILES_API_DAYS', raw)).toEqual({ problem: '仅可为 1、7 或 30' });
    }
  });

  it('开关：on 是开，off 是关；别的写法（大写、true、0）不认', () => {
    expect(check('LUOLI_TELEGRAM_RICH', 'on')).toEqual({ value: true });
    expect(check('LUOLI_TELEGRAM_RICH', ' off ')).toEqual({ value: false });
    for (const raw of ['ON', 'Off', 'true', 'false', '0', '1', 'yes']) {
      expect(check('LUOLI_REQUEST_LOG', raw)).toEqual({ problem: '仅可为 on 或 off' });
    }
  });

  it('id 列表：逗号隔开，空的项跳过，规范成 Telegram 的写法、去重；可以一项都没有；出错时说第几项', () => {
    expect(check('LUOLI_TELEGRAM_CHATS', '-1001, ,-01001,-0,0,007, 7')).toEqual({
      value: ['-1001', '0', '7'],
    });
    expect(check('LUOLI_TELEGRAM_USERS', ',,')).toEqual({ value: [] });
    expect(check('LUOLI_TELEGRAM_USERS', '11,,1.5')).toEqual({ problem: '第 3 项不是数字 id' });
    expect(check('LUOLI_TELEGRAM_USERS', '@alice')).toEqual({ problem: '第 1 项不是数字 id' });
  });

  it('词列表：逗号隔开、去掉空白、转小写、去掉空的项；写了但一个词都没有时报错', () => {
    expect(check('LUOLI_WAKE_WORDS', 'Nori, 小诺 ,,LUOLI')).toEqual({
      value: ['nori', '小诺', 'luoli'],
    });
    expect(check('LUOLI_WAKE_WORDS', ' , ,')).toEqual({ problem: '须至少包含一个唤醒词' });
  });
});
