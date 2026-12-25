import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { defaultPersonaPath } from '../core/index.js';
import type { ConversationSettings } from '../core/index.js';
import { loadServerConfig, parseServerConfig } from './config.js';
import { conversationSource } from './settings/runtime.js';
import { createSourceLists } from './settings/source-lists.js';
import type { PluginSettingDefinition } from './settings/definitions.js';
import type { SettingsFileRead } from './settings/file.js';
import { currentModelOptions } from './settings/test-model.js';
import { recordingLogger } from './test-kit.js';
import { workerEventNote } from './worker/texts.js';

const token = '123456:ABC-def_ghi';
const base = {
  LUOLI_BASE_URL: 'https://api.example.com/v1',
  LUOLI_MODEL: 'some-model',
};

type Env = Record<string, string | undefined>;

function parse(env: Env, file?: Record<string, unknown>) {
  return parseServerConfig(
    { ...base, ...env },
    { systemUser: () => 'alice', ...(file ? { file: { ok: true, content: file } } : {}) },
  );
}

function errorOf(env: Env, file?: Record<string, unknown>): string {
  const result = parse(env, file);
  if (result.ok) throw new Error('应当报错');
  return result.error;
}

/** 只有「环境变量有误」一块、其中只有一行时，那一行（去掉「- 」） */
function envProblem(env: Env): string {
  const [title, line, ...rest] = errorOf(env).split('\n');
  expect(title).toBe('环境变量有误：');
  expect(rest).toEqual([]);
  return line!.replace(/^- /, '');
}

/**
 * 交给核心的回复类设置（经设置来源，ADR-0016）：都是明确的值，超时、空闲切段换成了毫秒。
 * 模型对象由服务另给，这里放一个占位
 */
function coreSettingsOf(result: ReturnType<typeof parse>) {
  if (!result.ok) throw new Error(result.error);
  const settings: Partial<ConversationSettings> = conversationSource(
    result.settings,
    createSourceLists({
      settings: result.settings,
      modelOf: () => ({}) as ConversationSettings['model'],
    }),
    () => ({ tools: [], disabled: [] }),
  )();
  delete settings.model;
  return settings;
}

/**
 * 请求记录：数据库的路径（启动项）加上当前设置里的保留天数；开关是关时为 undefined。
 * 开关和天数在运行中能改，从当前的设置取
 */
function requestLogOf(result: ReturnType<typeof parse>) {
  if (!result.ok) throw new Error(result.error);
  const values = result.settings.values();
  return values.LUOLI_REQUEST_LOG
    ? { path: result.config.requestsDbPath, retentionDays: values.LUOLI_REQUEST_LOG_DAYS }
    : undefined;
}

/** 当前的接口三项（运行中能改，从当前的设置取） */
function modelOf(result: ReturnType<typeof parse>) {
  if (!result.ok) throw new Error(result.error);
  return currentModelOptions(result.settings);
}

/** 设置文件里有这些键（设置文件的路径照默认，在数据库所在目录下） */
const settingsHeader = `设置文件有误（${resolve('data/settings.json')}）：`;

describe('洛璃服务的配置', () => {
  it('默认值：网页服务开、端口 7310；没有 token 时不启动 Telegram；交给核心的回复类设置是表里的默认值', () => {
    const result = parse({});
    expect(coreSettingsOf(result)).toEqual({
      maxRetries: 2,
      timeouts: { firstChunkMs: 60_000, chunkMs: 30_000, replyMs: 600_000, toolMs: 60_000 },
      maxSteps: 50,
      toolHistoryChars: 2000,
      segments: {
        idleMs: 240 * 60_000,
        compressTokens: 300_000,
        keepMessages: 20,
        summaryMaxChars: 1500,
      },
      memory: true,
      disabledTools: [],
      curateTools: ['add_memory', 'update_memory', 'delete_memory'],
      tools: [],
      sources: {
        sources: [
          {
            id: 'default',
            name: '默认',
            model: {},
            sessionHeaders: expect.any(Function),
            fileUploads: undefined,
            images: true,
          },
        ],
        onFailed: expect.any(Function),
        onSucceeded: expect.any(Function),
      },
      summarySources: expect.any(Function),
      // worker 的开关默认开着
      eventNote: workerEventNote,
    });
    // 会话请求头默认开：拿 session id 换出 X-Session-Id
    const [source] = coreSettingsOf(result).sources!.sources;
    expect(coreSettingsOf(result)).not.toHaveProperty('sessionHeaders');
    expect(source.sessionHeaders?.('s-1')).toEqual({ 'X-Session-Id': 's-1' });
    expect(result.ok && result.config).toEqual({
      dbPath: 'data/luoli.db',
      filesDir: 'data/files',
      promptPath: undefined,
      promptsDir: 'data/prompts',
      requestsDbPath: 'data/requests.db',
      telegram: undefined,
      web: {
        port: 7310,
        dbPath: 'data/web.db',
        locationDbPath: 'data/location.db',
        cliTokenPath: 'data/cli-token',
      },
      feedsDbPath: 'data/feeds.db',
      workersDbPath: 'data/workers.db',
      workerFilesDir: 'data/worker-files',
      searchDbPath: 'data/search.db',
      telegramDbPath: 'data/telegram.db',
    });
    expect(modelOf(result)).toEqual({
      baseURL: 'https://api.example.com/v1',
      apiKey: undefined,
      modelId: 'some-model',
    });
    expect(requestLogOf(result)).toEqual({ path: 'data/requests.db', retentionDays: 30 });
  });

  it('自动压缩要看的上限：第一个来源当前模型的；没有填、只有一个来源时没有', () => {
    const limitOf = (contextLimit: number | null, count = 2) => {
      const source = {
        baseURL: 'https://api.example.com/v1',
        models: [
          { id: 'other', contextLimit: 5000 },
          { id: 'current', contextLimit },
        ],
        currentModel: 'current',
      };
      const sources = [
        { ...source, id: 'a', name: '甲' },
        { ...source, id: 'b', name: '乙', currentModel: 'other' },
      ];
      const file = { modelSources: { sources: sources.slice(0, count) } };
      const { compressTokens, contextLimit: limit } = coreSettingsOf(parse({}, file)).segments!;
      expect(compressTokens).toBe(300_000);
      return limit;
    };
    expect(limitOf(128_000)).toEqual({ tokens: 128_000, sourceId: 'a', modelId: 'current' });
    expect(limitOf(null)).toBeUndefined();
    expect(limitOf(128_000, 1)).toBeUndefined();
  });

  it('LUOLI_FEEDS_DB：服务自己的 feeds.db 的路径，默认在数据库所在目录下；空的按没设', () => {
    const pathOf = (env: Record<string, string>) => {
      const result = parse(env);
      return result.ok ? result.config.feedsDbPath : undefined;
    };
    expect(pathOf({ LUOLI_DB: '/srv/luoli/luoli.db' })).toBe('/srv/luoli/feeds.db');
    expect(pathOf({ LUOLI_FEEDS_DB: '/tmp/feeds.db' })).toBe('/tmp/feeds.db');
    expect(pathOf({ LUOLI_FEEDS_DB: '' })).toBe('data/feeds.db');
  });

  it('LUOLI_WORKERS_DB：派出的 worker 的 workers.db 的路径，默认在数据库所在目录下；空的按没设', () => {
    const pathOf = (env: Record<string, string>) => {
      const result = parse(env);
      return result.ok ? result.config.workersDbPath : undefined;
    };
    expect(pathOf({ LUOLI_DB: '/srv/luoli/luoli.db' })).toBe('/srv/luoli/workers.db');
    expect(pathOf({ LUOLI_WORKERS_DB: '/tmp/workers.db' })).toBe('/tmp/workers.db');
    expect(pathOf({ LUOLI_WORKERS_DB: '' })).toBe('data/workers.db');
  });

  it('LUOLI_LOCATION_DB：位置的 location.db 的路径，默认在数据库所在目录下；空的按没设', () => {
    const pathOf = (env: Record<string, string>) => {
      const result = parse(env);
      return result.ok ? result.config.web?.locationDbPath : undefined;
    };
    expect(pathOf({ LUOLI_DB: '/srv/luoli/luoli.db' })).toBe('/srv/luoli/location.db');
    expect(pathOf({ LUOLI_LOCATION_DB: '/tmp/location.db' })).toBe('/tmp/location.db');
    expect(pathOf({ LUOLI_LOCATION_DB: '' })).toBe('data/location.db');
  });

  it('LUOLI_SEARCH_DB：检索历史消息用的 search.db 的路径，默认在数据库所在目录下；空的按没设', () => {
    const pathOf = (env: Record<string, string>) => {
      const result = parse(env);
      return result.ok ? result.config.searchDbPath : undefined;
    };
    expect(pathOf({ LUOLI_DB: '/srv/luoli/luoli.db' })).toBe('/srv/luoli/search.db');
    expect(pathOf({ LUOLI_SEARCH_DB: '/tmp/search.db' })).toBe('/tmp/search.db');
    expect(pathOf({ LUOLI_SEARCH_DB: '' })).toBe('data/search.db');
  });

  it('LUOLI_TELEGRAM_DB：Telegram 前端的 telegram.db 的路径，默认在数据库所在目录下；空的按没设；没启动 Telegram 时启动项里不列', () => {
    const pathOf = (env: Record<string, string>) => {
      const result = parse(env);
      return result.ok ? result.config.telegramDbPath : undefined;
    };
    expect(pathOf({ LUOLI_DB: '/srv/luoli/luoli.db' })).toBe('/srv/luoli/telegram.db');
    expect(pathOf({ LUOLI_TELEGRAM_DB: '/tmp/telegram.db' })).toBe('/tmp/telegram.db');
    expect(pathOf({ LUOLI_TELEGRAM_DB: '' })).toBe('data/telegram.db');
    const off = parse({ LUOLI_TELEGRAM_DB: '/tmp/telegram.db' });
    expect(off.ok && off.startup.map(({ name }) => name)).not.toContain('LUOLI_TELEGRAM_DB');
  });

  it('LUOLI_WEB_NAME：网页会话里发言人的名字，去掉首尾空白；没设或只有空白时取系统用户名', () => {
    const authorOf = (value: string | undefined) => {
      const result = parse({ LUOLI_WEB_NAME: value });
      return result.ok ? result.settings.values().LUOLI_WEB_NAME : undefined;
    };
    expect(authorOf(undefined)).toBe('alice');
    expect(authorOf(' 小明 ')).toBe('小明');
    expect(authorOf('  ')).toBe('alice');
    // 默认取真的系统用户名
    const real = parseServerConfig(base);
    expect(real.ok && real.settings.values().LUOLI_WEB_NAME).toBeTruthy();
  });

  it('LUOLI_WEB=off 关闭网页服务，端口不检查；LUOLI_WEB_PORT 改端口', () => {
    const off = parse({ LUOLI_WEB: 'off', LUOLI_WEB_PORT: 'abc', LUOLI_TELEGRAM_TOKEN: token });
    const port = parse({ LUOLI_WEB_PORT: '8080' });

    expect(off.ok && off.config.web).toBeUndefined();
    expect(off.ok && off.config.telegram?.token).toBe(token);
    expect(port.ok && port.config.web).toEqual({
      port: 8080,
      dbPath: 'data/web.db',
      locationDbPath: 'data/location.db',
      cliTokenPath: 'data/cli-token',
    });
  });

  it('LUOLI_PUBLIC_URL（ADR-0034）：只许 https://主机[:端口]，末尾的 / 可以有；空的按没设', () => {
    const publicOf = (value: string | undefined) => {
      const result = parse({ LUOLI_PUBLIC_URL: value });
      if (!result.ok) throw new Error(result.error);
      return result.config.web?.publicUrl;
    };
    expect(publicOf(undefined)).toBeUndefined();
    expect(publicOf('')).toBeUndefined();
    expect(publicOf('https://luoli.example.com')).toEqual({
      origin: 'https://luoli.example.com',
      host: 'luoli.example.com',
    });
    // 大写换成小写，443 不带（浏览器发的 Host、Origin 就是这样），别的端口带着
    expect(publicOf('HTTPS://Luoli.Example.com:443/')).toEqual({
      origin: 'https://luoli.example.com',
      host: 'luoli.example.com',
    });
    expect(publicOf('https://luoli.example.com:8443')).toEqual({
      origin: 'https://luoli.example.com:8443',
      host: 'luoli.example.com:8443',
    });

    for (const bad of [
      'http://luoli.example.com',
      'luoli.example.com',
      'https://luoli.example.com/panel',
      'https://luoli.example.com/?a=1',
      'https://luoli.example.com?',
      'https://luoli.example.com#top',
      'https://user:pass@luoli.example.com',
      'https://@luoli.example.com',
      'https://',
      'https://luoli.example.com//',
      'https://luoli.example.com:99999',
    ]) {
      expect(envProblem({ LUOLI_PUBLIC_URL: bad })).toBe(
        'LUOLI_PUBLIC_URL 须为 https://主机 或 https://主机:端口，不可带路径、查询参数、用户名和密码',
      );
    }
  });

  it('LUOLI_PUBLIC_URL 是启动项：设了时在启动项里（紧跟监听地址），写进设置文件报错', () => {
    const set = parse({ LUOLI_PUBLIC_URL: 'https://luoli.example.com/' });
    expect(set.ok && set.startup.slice(0, 2)).toEqual([
      { name: 'LUOLI_WEB_PORT', value: '127.0.0.1:7310' },
      { name: 'LUOLI_PUBLIC_URL', value: 'https://luoli.example.com' },
    ]);
    const unset = parse({});
    expect(unset.ok && unset.startup.some((item) => item.name === 'LUOLI_PUBLIC_URL')).toBe(false);
    expect(errorOf({}, { LUOLI_PUBLIC_URL: 'https://luoli.example.com' })).toContain(
      '- LUOLI_PUBLIC_URL 是启动项，不可写在设置文件中',
    );
  });

  it('web.db 默认在数据库所在目录下；LUOLI_WEB_DB 改路径，空字符串按没设处理', () => {
    const near = parse({ LUOLI_DB: '/srv/luoli/main.db' });
    const set = parse({ LUOLI_WEB_DB: '/tmp/panel.db' });
    const empty = parse({ LUOLI_WEB_DB: '' });

    expect(near.ok && near.config.web?.dbPath).toBe('/srv/luoli/web.db');
    expect(set.ok && set.config.web?.dbPath).toBe('/tmp/panel.db');
    expect(empty.ok && empty.config.web?.dbPath).toBe('data/web.db');
  });

  it('Telegram 和网页都没开时报错', () => {
    expect(errorOf({ LUOLI_WEB: 'off' })).toBe('Telegram 和网页都没有开，服务没有事可做');
    expect(errorOf({ LUOLI_WEB: 'off', LUOLI_TELEGRAM_TOKEN: '' })).toBe(
      'Telegram 和网页都没有开，服务没有事可做',
    );
  });

  it('不合法的值报错', () => {
    const errors = [
      errorOf({ LUOLI_MODEL: '' }),
      errorOf({ LUOLI_MAX_RETRIES: '-1' }),
      errorOf({ LUOLI_WEB: 'on' }),
      ...['0', '65536', 'abc', '-1', '80.5'].map((value) => errorOf({ LUOLI_WEB_PORT: value })),
    ];

    expect(errors).toEqual([
      '配置有误：\n- LUOLI_MODEL 须填写',
      '环境变量有误：\n- LUOLI_MAX_RETRIES 须为不小于 0 的整数',
      '环境变量有误：\n- LUOLI_WEB 仅可为 off（关闭网页服务；未设置时打开）',
      ...Array(5).fill('环境变量有误：\n- LUOLI_WEB_PORT 须为 1 至 65535 之间的整数'),
    ]);
    expect(errorOf({ LUOLI_BASE_URL: undefined })).toBe('配置有误：\n- LUOLI_BASE_URL 须填写');
  });

  it('LUOLI_PROMPT 设了时原样保留路径；不设或为空时为 undefined，由 core 用仓库里的 prompts/system.md', () => {
    const set = parse({ LUOLI_PROMPT: 'my/persona.md' });
    const empty = parse({ LUOLI_PROMPT: '' });

    expect(set.ok && set.config.promptPath).toBe('my/persona.md');
    expect(empty.ok && empty.config.promptPath).toBeUndefined();
  });
});

describe('提示词的覆盖目录、人设文件和仓库的 prompts/', () => {
  // 临时目录里的 repo/prompts/ 当作「仓库的 prompts/」，不碰真的仓库
  const roots: string[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });
  function fakeRepo() {
    const root = mkdtempSync(join(tmpdir(), 'luoli-builtin-prompts-'));
    roots.push(root);
    const builtinDir = join(root, 'repo', 'prompts');
    mkdirSync(builtinDir, { recursive: true });
    writeFileSync(join(builtinDir, 'system.md'), '假的默认人设');
    writeFileSync(join(builtinDir, 'other.md'), '另一份');
    const parseWith = (env: Env) =>
      parseServerConfig({ ...base, ...env }, { systemUser: () => 'alice', builtinDir });
    return { root, builtinDir, parseWith };
  }
  const errorText = (dir: string) =>
    `提示词的覆盖目录不可与仓库的 prompts/ 相同（${dir}），请将 LUOLI_DB 设到其他目录`;

  it('LUOLI_DB 放在仓库根目录：覆盖目录就是仓库的 prompts/，报错', () => {
    const { root, parseWith } = fakeRepo();

    const result = parseWith({ LUOLI_DB: join(root, 'repo', 'luoli.db') });

    expect(result).toEqual({ ok: false, error: errorText(join(root, 'repo', 'prompts')) });
  });

  it('经符号链接撞上也认得出；和别的问题一起列出', () => {
    const { root, builtinDir, parseWith } = fakeRepo();
    mkdirSync(join(root, 'linked'));
    symlinkSync(builtinDir, join(root, 'linked', 'prompts'));

    const result = parseWith({ LUOLI_DB: join(root, 'linked', 'luoli.db'), LUOLI_MAX_STEPS: '1' });

    expect(result).toEqual({
      ok: false,
      error: [
        '环境变量有误：',
        '- LUOLI_MAX_STEPS 须为不小于 2 的整数',
        errorText(join(root, 'linked', 'prompts')),
      ].join('\n'),
    });
  });

  it('别的目录：照常；覆盖目录还不存在也行', () => {
    const { root, parseWith } = fakeRepo();

    const result = parseWith({ LUOLI_DB: join(root, 'data', 'luoli.db') });

    expect(result.ok && result.config.promptsDir).toBe(join(root, 'data', 'prompts'));
  });

  it('LUOLI_PROMPT 指向仓库里的 prompts/system.md（含经链接、相对写法）：当作没设；启动项照旧显示这个路径', () => {
    const { root, builtinDir, parseWith } = fakeRepo();
    symlinkSync(join(builtinDir, 'system.md'), join(root, 'persona-link.md'));

    for (const persona of [
      join(builtinDir, 'system.md'),
      join(root, 'persona-link.md'),
      join(builtinDir, '..', 'prompts', 'system.md'),
    ]) {
      const result = parseWith({ LUOLI_PROMPT: persona });
      if (!result.ok) throw new Error(result.error);
      expect(result.config.promptPath).toBeUndefined();
      expect(result.startup.find((item) => item.name === 'LUOLI_PROMPT')).toEqual({
        name: 'LUOLI_PROMPT',
        value: join(builtinDir, 'system.md'),
      });
    }
  });

  it('LUOLI_PROMPT 指向别的文件（哪怕在仓库的 prompts/ 里）：照旧是那个文件', () => {
    const { root, builtinDir, parseWith } = fakeRepo();
    const own = join(root, 'my-persona.md');
    writeFileSync(own, '自己的假人设');

    for (const persona of [join(builtinDir, 'other.md'), own]) {
      const result = parseWith({ LUOLI_PROMPT: persona });
      expect(result.ok && result.config.promptPath).toBe(persona);
    }
  });
});

describe('工具结果在历史里的默认长度', () => {
  it('LUOLI_TOOL_HISTORY_CHARS 是正整数；不设或为空时是默认的 2000', () => {
    expect(coreSettingsOf(parse({ LUOLI_TOOL_HISTORY_CHARS: '500' })).toolHistoryChars).toBe(500);
    for (const env of [{}, { LUOLI_TOOL_HISTORY_CHARS: '' }]) {
      expect(coreSettingsOf(parse(env)).toolHistoryChars).toBe(2000);
    }
  });
});

describe('步数上限与回复、工具的超时', () => {
  it('LUOLI_MAX_STEPS 是不小于 2 的整数；超时以秒为单位，换成毫秒', () => {
    const result = parse({
      LUOLI_MAX_STEPS: '8',
      LUOLI_REPLY_TIMEOUT: '300',
      LUOLI_TOOL_TIMEOUT: '20',
      LUOLI_FIRST_CHUNK_TIMEOUT: '30',
    });

    expect(coreSettingsOf(result).maxSteps).toBe(8);
    expect(coreSettingsOf(parse({ LUOLI_MAX_STEPS: '2' })).maxSteps).toBe(2);
    expect(coreSettingsOf(result).timeouts).toEqual({
      firstChunkMs: 30_000,
      chunkMs: 30_000,
      replyMs: 300_000,
      toolMs: 20_000,
    });
  });
});

describe('请求记录', () => {
  it('默认打开：数据库在主库同一目录下的 requests.db，保留 30 天', () => {
    for (const env of [
      {},
      { LUOLI_REQUEST_LOG: '', LUOLI_REQUESTS_DB: '', LUOLI_REQUEST_LOG_DAYS: '' },
      { LUOLI_REQUEST_LOG: 'on' },
    ]) {
      const result = parse(env);
      expect(requestLogOf(result)).toEqual({
        path: 'data/requests.db',
        retentionDays: 30,
      });
    }
    const moved = parse({ LUOLI_DB: '/srv/luoli/main.db' });
    expect(requestLogOf(moved)?.path).toBe('/srv/luoli/requests.db');
  });

  it('LUOLI_REQUESTS_DB 改路径；LUOLI_REQUEST_LOG_DAYS 是非负整数，0 为永久', () => {
    const result = parse({ LUOLI_REQUESTS_DB: 'logs/r.db', LUOLI_REQUEST_LOG_DAYS: '0' });
    expect(requestLogOf(result)).toEqual({ path: 'logs/r.db', retentionDays: 0 });
    const week = parse({ LUOLI_REQUEST_LOG_DAYS: '7' });
    expect(requestLogOf(week)?.retentionDays).toBe(7);
    const most = parse({ LUOLI_REQUEST_LOG_DAYS: '36500' });
    expect(requestLogOf(most)?.retentionDays).toBe(36500);
  });

  it('LUOLI_WORKER：默认开；off 时交给核心的设置里去掉分派、中止 worker；整理记忆允许的工具里从来没有它们', () => {
    const curateTools = ['add_memory', 'update_memory', 'delete_memory'];
    for (const value of [undefined, '', 'on']) {
      const result = parse(value === undefined ? {} : { LUOLI_WORKER: value });
      expect(coreSettingsOf(result)).toMatchObject({ disabledTools: [], curateTools });
    }
    const off = coreSettingsOf(parse({ LUOLI_WORKER: 'off' }));
    expect(off).toMatchObject({ disabledTools: ['run_worker', 'stop_worker'], curateTools });
    expect(off).not.toHaveProperty('eventNote');
    expect(envProblem({ LUOLI_WORKER: 'yes' })).toBe('LUOLI_WORKER 仅可为 on 或 off');
  });
});

describe('Telegram 的配置', () => {
  /** Telegram 的配置摊平：启动项（token、apiUrl）加上此刻的设置 */
  const telegramOf = (env: Env) => {
    const result = parse({ LUOLI_TELEGRAM_TOKEN: token, ...env });
    if (!result.ok) throw new Error(result.error);
    const { settings, watch, ...startup } = result.config.telegram!;
    void watch;
    return { ...startup, ...settings() };
  };

  it('默认值：白名单为空，没有 owner，唤醒词 nori，官方 API 地址，发富文本消息，带用量，等待合并 2 秒、最长 8 秒', () => {
    expect(telegramOf({})).not.toHaveProperty('owner');
    expect(telegramOf({})).toEqual({
      token,
      chats: new Set(),
      users: new Set(),
      wakeWords: ['nori'],
      staleMs: 60 * 60_000,
      apiUrl: 'https://api.telegram.org',
      rich: true,
      usage: true,
      waitMs: 2000,
      maxWaitMs: 8000,
    });
  });

  it('LUOLI_TELEGRAM_RICH、LUOLI_TELEGRAM_USAGE：不设、空字符串、on 时打开，off（可带首尾空白）时关上；别的值报错，不回显填的值；两个各管各的', () => {
    for (const name of ['LUOLI_TELEGRAM_RICH', 'LUOLI_TELEGRAM_USAGE'] as const) {
      const key = name === 'LUOLI_TELEGRAM_RICH' ? 'rich' : 'usage';
      const of = (value: string | undefined) => telegramOf({ [name]: value })[key];
      expect([of(undefined), of(''), of('on'), of('off'), of(' off ')]).toEqual([
        true,
        true,
        true,
        false,
        false,
      ]);
      const errors = ['OFF', 'false', 'secret-value'].map((value) =>
        envProblem({ LUOLI_TELEGRAM_TOKEN: token, [name]: value }),
      );
      expect(errors).toEqual(Array(3).fill(`${name} 仅可为 on 或 off`));
      expect(errors.join('\n')).not.toContain('secret-value');
    }

    const both = telegramOf({ LUOLI_TELEGRAM_RICH: 'off', LUOLI_TELEGRAM_USAGE: 'off' });
    expect([both.rich, both.usage]).toEqual([false, false]);
    const richOnly = telegramOf({ LUOLI_TELEGRAM_USAGE: 'off' });
    expect([richOnly.rich, richOnly.usage]).toEqual([true, false]);
    const usageOnly = telegramOf({ LUOLI_TELEGRAM_RICH: 'off' });
    expect([usageOnly.rich, usageOnly.usage]).toEqual([false, true]);
  });

  it('唤醒词逗号分隔、转小写；owner、API 地址、积压时限、等待合并可改', () => {
    const telegram = telegramOf({
      LUOLI_TELEGRAM_OWNER: ' 0700000002 ',
      LUOLI_WAKE_WORDS: 'Nori, 小诺 ,',
      LUOLI_TELEGRAM_API_URL: 'http://127.0.0.1:8081',
      LUOLI_TELEGRAM_STALE_MINUTES: '30',
      LUOLI_TELEGRAM_WAIT_SECONDS: '5',
      LUOLI_TELEGRAM_MAX_WAIT_SECONDS: '5',
    });

    expect(telegram.wakeWords).toEqual(['nori', '小诺']);
    expect(telegram.owner).toBe('700000002');
    expect(telegram.apiUrl).toBe('http://127.0.0.1:8081');
    expect(telegram.staleMs).toBe(30 * 60_000);
    expect([telegram.waitMs, telegram.maxWaitMs]).toEqual([5000, 5000]);
  });

  it('不合法的值报错，错误信息里不出现 token', () => {
    const errors = [
      envProblem({ LUOLI_TELEGRAM_TOKEN: 'not-a-token' }),
      envProblem({ LUOLI_TELEGRAM_TOKEN: token, LUOLI_TELEGRAM_CHATS: `-1001,${token}` }),
      envProblem({ LUOLI_TELEGRAM_TOKEN: token, LUOLI_TELEGRAM_USERS: 'abc' }),
      envProblem({ LUOLI_TELEGRAM_TOKEN: token, LUOLI_WAKE_WORDS: ' , ' }),
      envProblem({ LUOLI_TELEGRAM_TOKEN: token, LUOLI_TELEGRAM_API_URL: 'not a url' }),
      ...['0', 'abc', '-5', '1.5', '99999999999999999'].map((value) =>
        envProblem({ LUOLI_TELEGRAM_TOKEN: token, LUOLI_TELEGRAM_STALE_MINUTES: value }),
      ),
      ...['0', '61'].map((value) =>
        envProblem({ LUOLI_TELEGRAM_TOKEN: token, LUOLI_TELEGRAM_WAIT_SECONDS: value }),
      ),
      ...['0', '121'].map((value) =>
        envProblem({ LUOLI_TELEGRAM_TOKEN: token, LUOLI_TELEGRAM_MAX_WAIT_SECONDS: value }),
      ),
    ];

    expect(errors).toEqual([
      'LUOLI_TELEGRAM_TOKEN 格式有误，应为「数字:字符串」',
      'LUOLI_TELEGRAM_CHATS 第 2 项不是数字 id',
      'LUOLI_TELEGRAM_USERS 第 1 项不是数字 id',
      'LUOLI_WAKE_WORDS 须至少包含一个唤醒词',
      'LUOLI_TELEGRAM_API_URL 不是合法的 URL',
      ...Array(5).fill('LUOLI_TELEGRAM_STALE_MINUTES 须为不小于 1 的整数'),
      ...Array(2).fill('LUOLI_TELEGRAM_WAIT_SECONDS 须为 1 至 60 之间的整数'),
      ...Array(2).fill('LUOLI_TELEGRAM_MAX_WAIT_SECONDS 须为 1 至 120 之间的整数'),
    ]);
    expect(errors.join('\n')).not.toContain('ABC-def');
  });
});

describe('设置文件叠在环境变量上面', () => {
  const stateOf = (result: ReturnType<typeof parse>, name: string) => {
    if (!result.ok) throw new Error(result.error);
    return result.settings.items().find((item) => item.name === name);
  };

  it('设置文件里的值盖过环境变量；来历和恢复以后的值对', () => {
    const result = parse(
      { LUOLI_MAX_STEPS: '30', LUOLI_NAME: '小璃' },
      { LUOLI_MAX_STEPS: ' 80 ', LUOLI_TELEGRAM_RICH: 'off', LUOLI_KEEP_MESSAGES: '5' },
    );

    expect(coreSettingsOf(result).maxSteps).toBe(80);
    expect(stateOf(result, 'LUOLI_MAX_STEPS')).toEqual({
      name: 'LUOLI_MAX_STEPS',
      source: 'file',
      raw: '80',
      value: 80,
      fallback: { source: 'env', raw: '30', value: 30 },
    });
    expect(stateOf(result, 'LUOLI_KEEP_MESSAGES')).toEqual({
      name: 'LUOLI_KEEP_MESSAGES',
      source: 'file',
      raw: '5',
      value: 5,
      fallback: { source: 'default', value: 20 },
    });
    expect(stateOf(result, 'LUOLI_NAME')).toEqual({
      name: 'LUOLI_NAME',
      source: 'env',
      raw: '小璃',
      value: '小璃',
    });
    expect(stateOf(result, 'LUOLI_COMPRESS_TOKENS')).toEqual({
      name: 'LUOLI_COMPRESS_TOKENS',
      source: 'default',
      value: 300_000,
    });
    // 设置文件里写开关的 on，能盖过环境变量里的 off
    const on = parse({ LUOLI_REQUEST_LOG: 'off' }, { LUOLI_REQUEST_LOG: 'on' });
    expect(requestLogOf(on)).toEqual({ path: 'data/requests.db', retentionDays: 30 });
  });

  it('设置文件里的空字符串是「未设置」：用默认值，不退回环境变量（清除 API key、把白名单删空）', () => {
    const result = parse(
      {
        LUOLI_API_KEY: 'sk-from-env-0123456789',
        LUOLI_TELEGRAM_TOKEN: token,
        LUOLI_TELEGRAM_CHATS: '-1001,-1002',
      },
      { LUOLI_API_KEY: '', LUOLI_TELEGRAM_CHATS: '  ' },
    );

    expect(modelOf(result).apiKey).toBeUndefined();
    expect(result.ok && [...result.config.telegram!.settings().chats]).toEqual([]);
    expect(stateOf(result, 'LUOLI_API_KEY')).toEqual({
      name: 'LUOLI_API_KEY',
      source: 'file',
      value: undefined,
      fallback: { source: 'env', raw: 'sk-from-env-0123456789', value: 'sk-from-env-0123456789' },
    });
    expect(stateOf(result, 'LUOLI_TELEGRAM_CHATS')).toEqual({
      name: 'LUOLI_TELEGRAM_CHATS',
      source: 'file',
      value: [],
      fallback: { source: 'env', raw: '-1001,-1002', value: ['-1001', '-1002'] },
    });
  });

  it('必填的两项：设置文件写成空的也算没填；设置文件里填了时环境变量可以不设', () => {
    expect(errorOf({}, { LUOLI_MODEL: '' })).toBe('配置有误：\n- LUOLI_MODEL 须填写');
    const result = parseServerConfig(
      {},
      {
        systemUser: () => 'alice',
        file: {
          ok: true,
          content: { LUOLI_BASE_URL: 'http://127.0.0.1:9/v1', LUOLI_MODEL: 'm' },
        },
      },
    );
    expect(modelOf(result)).toEqual({
      baseURL: 'http://127.0.0.1:9/v1',
      apiKey: undefined,
      modelId: 'm',
    });
  });

  it('被设置文件盖住的环境变量不合规也报错（恢复时要退回它）', () => {
    expect(errorOf({ LUOLI_MAX_STEPS: '1' }, { LUOLI_MAX_STEPS: '10' })).toBe(
      '环境变量有误：\n- LUOLI_MAX_STEPS 须为不小于 2 的整数',
    );
  });

  it('设置文件的问题：值不合规、值不是字符串、不认识的项、启动项，表里的项照表的次序在前', () => {
    const error = errorOf(
      {},
      {
        LUOLI_FOO: '1',
        LUOLI_TELEGRAM_RICH: false,
        LUOLI_WEB_PORT: '8080',
        LUOLI_KEEP_MESSAGES: '0',
        QWEATHER_KEY_ID: 'x',
      },
    );
    expect(error).toBe(
      [
        settingsHeader,
        '- LUOLI_KEEP_MESSAGES 须为不小于 1 的整数',
        '- LUOLI_TELEGRAM_RICH 的值须为字符串',
        '- 不认识的项 LUOLI_FOO',
        '- LUOLI_WEB_PORT 是启动项，不可写在设置文件中',
        '- 不认识的项 QWEATHER_KEY_ID',
      ].join('\n'),
    );
    // 插件里能由文件给出的凭据：指着文件的那个环境变量（fileEnv）也是启动项
    const privateKey: PluginSettingDefinition = {
      name: 'QWEATHER_PRIVATE_KEY',
      group: 'tools',
      kind: 'secret',
      title: '私钥',
      owner: { plugin: 'qweather', role: 'credential' },
      fileEnv: 'QWEATHER_PRIVATE_KEY_FILE',
    };
    const withPlugins = parseServerConfig(base, {
      systemUser: () => 'alice',
      file: { ok: true, content: { QWEATHER_PRIVATE_KEY_FILE: 'x' } },
      pluginSettings: [privateKey],
    });
    expect(!withPlugins.ok && withPlugins.error).toBe(
      `${settingsHeader}\n- QWEATHER_PRIVATE_KEY_FILE 是启动项，不可写在设置文件中`,
    );
  });

  it('整个文件读不了、不是 JSON、不是对象时，那一块只有一行；环境变量照样检查，合并以后的不查', () => {
    for (const problem of ['无法读取：EACCES: permission denied', '不是合法的 JSON']) {
      const file: SettingsFileRead = { ok: false, problem };
      const result = parseServerConfig(base, { systemUser: () => 'alice', file });
      expect(!result.ok && result.error).toBe(`${settingsHeader}\n- ${problem}`);
    }
    // 必填的可能写在读不了的文件里：不报「须填写」
    const result = parseServerConfig(
      { LUOLI_BASE_URL: 'https://api.example.com/v1', LUOLI_MAX_STEPS: '1' },
      { systemUser: () => 'alice', file: { ok: false, problem: '须为一个 JSON 对象' } },
    );
    expect(!result.ok && result.error).toBe(
      [
        '环境变量有误：',
        '- LUOLI_MAX_STEPS 须为不小于 2 的整数',
        settingsHeader,
        '- 须为一个 JSON 对象',
      ].join('\n'),
    );
  });

  it('三块的问题一次列全，照「环境变量」「设置文件」「合并以后」的次序；两个前端都没开的那一句在最后', () => {
    const error = errorOf(
      {
        LUOLI_MAX_STEPS: '1',
        LUOLI_WEB_PORT: '0',
        LUOLI_BASE_URL: 'ftp://example.com',
        LUOLI_MODEL: undefined,
      },
      { LUOLI_KEEP_MESSAGES: 'x', LUOLI_FOO: '1', LUOLI_TELEGRAM_WAIT_SECONDS: '10' },
    );
    expect(error).toBe(
      [
        '环境变量有误：',
        '- LUOLI_BASE_URL 须以 http:// 或 https:// 开头',
        '- LUOLI_MAX_STEPS 须为不小于 2 的整数',
        '- LUOLI_WEB_PORT 须为 1 至 65535 之间的整数',
        settingsHeader,
        '- LUOLI_KEEP_MESSAGES 须为不小于 1 的整数',
        '- 不认识的项 LUOLI_FOO',
        '配置有误：',
        '- LUOLI_MODEL 须填写',
        '- LUOLI_TELEGRAM_WAIT_SECONDS 不可大于 LUOLI_TELEGRAM_MAX_WAIT_SECONDS',
      ].join('\n'),
    );

    expect(errorOf({ LUOLI_WEB: 'off', LUOLI_MAX_STEPS: '1' })).toBe(
      [
        '环境变量有误：',
        '- LUOLI_MAX_STEPS 须为不小于 2 的整数',
        'Telegram 和网页都没有开，服务没有事可做',
      ].join('\n'),
    );
  });

  it('任何报错里都没有值：把像密钥的一串填进各项，报错里找不到它', () => {
    const secret = 'sk-live-9f8e7d6c5b4a3210';
    const names = [
      'LUOLI_NAME',
      'LUOLI_REQUEST_LOG',
      'LUOLI_REQUEST_LOG_DAYS',
      'LUOLI_BASE_URL',
      'LUOLI_MAX_RETRIES',
      'LUOLI_MAX_STEPS',
      'LUOLI_TELEGRAM_CHATS',
      'LUOLI_TELEGRAM_RICH',
      'LUOLI_TELEGRAM_WAIT_SECONDS',
      'LUOLI_WEB',
      'LUOLI_WEB_PORT',
    ];
    const env = Object.fromEntries(names.map((name) => [name, `${secret}\n${secret}`]));
    const file = Object.fromEntries(names.map((name) => [name, secret.repeat(300)]));
    // 环境变量里带换行，设置文件里太长，还有不是字符串的
    const error = errorOf(
      { ...env, LUOLI_TELEGRAM_TOKEN: secret },
      { ...file, LUOLI_MODEL: [secret], LUOLI_API_KEY: { key: secret } },
    );

    expect(error.split('\n').length).toBeGreaterThan(10);
    expect(error).not.toContain('sk-live');
  });
});

describe('启动时读设置文件', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  const tempDir = () => {
    const dir = mkdtempSync(join(tmpdir(), 'luoli-settings-'));
    dirs.push(dir);
    return dir;
  };

  it('给了 logger 时交给设置：修改以后订阅的人抛错，记在它上面', async () => {
    const { logger, entries } = recordingLogger();
    const result = loadServerConfig(
      { ...base, LUOLI_DB: join(tempDir(), 'luoli.db') },
      { logger: () => logger },
    );
    if (!result.ok) throw new Error(result.error);
    result.settings.subscribe(() => {
      throw new Error('订阅者出错');
    });

    expect((await result.settings.update({ LUOLI_MAX_STEPS: 80 })).ok).toBe(true);
    expect(entries.map(({ level, msg, fields }) => ({ level, msg, fields }))).toEqual([
      { level: 'error', msg: 'settings.listener_failed', fields: { error: '订阅者出错' } },
    ]);
  });

  it('启动项：路径都是绝对路径，Bot token 只给有没有设置', () => {
    const dir = tempDir();
    const result = loadServerConfig({
      ...base,
      LUOLI_DB: join(dir, 'luoli.db'),
      LUOLI_TELEGRAM_TOKEN: token,
      LUOLI_WEB_PORT: '7400',
    });
    expect(result.ok && result.startup).toEqual([
      { name: 'LUOLI_WEB_PORT', value: '127.0.0.1:7400' },
      { name: 'LUOLI_TELEGRAM_TOKEN', secret: true, set: true },
      { name: 'LUOLI_TELEGRAM_API_URL', value: 'https://api.telegram.org' },
      { name: 'LUOLI_PROMPT', value: defaultPersonaPath },
      { name: 'LUOLI_DB', value: join(dir, 'luoli.db') },
      { name: 'LUOLI_FILES_DIR', value: join(dir, 'files') },
      { name: 'LUOLI_REQUESTS_DB', value: join(dir, 'requests.db') },
      { name: 'LUOLI_WEB_DB', value: join(dir, 'web.db') },
      { name: 'LUOLI_FEEDS_DB', value: join(dir, 'feeds.db') },
      { name: 'LUOLI_WORKERS_DB', value: join(dir, 'workers.db') },
      { name: 'LUOLI_LOCATION_DB', value: join(dir, 'location.db') },
      { name: 'LUOLI_SEARCH_DB', value: join(dir, 'search.db') },
      { name: 'LUOLI_TELEGRAM_DB', value: join(dir, 'telegram.db') },
      { name: 'LUOLI_SETTINGS_FILE', value: join(dir, 'settings.json') },
    ]);
    expect(JSON.stringify(result.ok && result.startup)).not.toContain('ABC-def');

    const relative = parse({ LUOLI_PROMPT: 'my/persona.md' });
    expect(relative.ok && relative.startup.find((item) => item.name === 'LUOLI_PROMPT')).toEqual({
      name: 'LUOLI_PROMPT',
      value: resolve('my/persona.md'),
    });
  });
});
