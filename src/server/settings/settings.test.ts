import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Env } from '../../shared/config.js';
import { problemText, type SettingName } from './definitions.js';
import { readSettingsFile, writeSettingsFile } from './file.js';
import {
  createSettings,
  notLiveYet,
  resolveSettings,
  SettingsApplyError,
  SettingsWriteError,
  type SettingsChange,
  type UpdateResult,
} from './settings.js';

// 当前的设置能改（ADR-0016）：校验、几项一起成败、排队、写文件、订阅

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    chmodSync(dir, 0o700);
    rmSync(dir, { recursive: true, force: true });
  }
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'luoli-settings-update-'));
  dirs.push(dir);
  return dir;
}

const baseEnv: Env = { LUOLI_BASE_URL: 'https://api.example.com/v1', LUOLI_MODEL: 'some-model' };

/** 照启动时的做法建当前的设置；allLive 时 27 项都能改（测这一步还碰不到的那几条校验） */
function settingsOf({
  env = {},
  file,
  allLive = false,
  write,
}: {
  env?: Env;
  file?: Record<string, string>;
  allLive?: boolean;
  write?: typeof writeSettingsFile;
} = {}) {
  const path = join(tempDir(), 'settings.json');
  const fullEnv = { ...baseEnv, ...env };
  const resolved = resolveSettings({ env: fullEnv, file, systemUser: () => 'alice' });
  if (!resolved.ok) throw new Error('设置有误');
  const settings = createSettings({
    path,
    items: resolved.items,
    systemUser: () => 'alice',
    env: fullEnv,
    file,
    startupNames: ['LUOLI_WEB_PORT', 'QWEATHER_KEY_ID'],
    ...(allLive ? { notLive: new Set<SettingName>() } : {}),
    ...(write ? { write } : {}),
  });
  const changes: SettingsChange[] = [];
  settings.subscribe((change) => changes.push(change));
  const fileContent = () => readSettingsFile(path);
  return { settings, path, changes, fileContent };
}

/** 不过的各项写成「名字 代号：说法」 */
function problemsOf(result: UpdateResult): string[] {
  if (result.ok) throw new Error('应当不过');
  return result.problems.map(
    ({ name, problem }) => `${name} ${problem.code}：${problemText(problem)}`,
  );
}

describe('修改：几项一起成败', () => {
  it('都过了：写设置文件、换掉内存里的、通知订阅的人（带改了的、恢复了的名字和前后的值）', async () => {
    const { settings, changes, fileContent } = settingsOf({
      env: { LUOLI_NAME: '环境里的' },
      file: { LUOLI_KEEP_MESSAGES: '5' },
    });

    const result = await settings.update({
      LUOLI_MAX_STEPS: 80,
      LUOLI_NAME: ' 小璃 ',
      LUOLI_KEEP_MESSAGES: null,
    });

    expect(result.ok && result.change?.changed).toEqual(['LUOLI_MAX_STEPS', 'LUOLI_NAME']);
    expect(result.ok && result.change?.restored).toEqual(['LUOLI_KEEP_MESSAGES']);
    expect(fileContent()).toEqual({
      ok: true,
      content: { LUOLI_NAME: '小璃', LUOLI_MAX_STEPS: '80' },
    });
    const values = settings.values();
    expect([values.LUOLI_MAX_STEPS, values.LUOLI_NAME, values.LUOLI_KEEP_MESSAGES]).toEqual([
      80,
      '小璃',
      20,
    ]);
    expect(changes).toHaveLength(1);
    expect(changes[0]!.before.LUOLI_NAME).toBe('环境里的');
    expect(changes[0]!.after.LUOLI_NAME).toBe('小璃');
    expect(settings.items().find((item) => item.name === 'LUOLI_KEEP_MESSAGES')?.source).toBe(
      'default',
    );
  });

  it('有一项不过就都不动：文件、内存都不变，不通知；问题一次列全', async () => {
    const { settings, changes, fileContent } = settingsOf();

    const result = await settings.update({
      LUOLI_MAX_STEPS: 80,
      LUOLI_KEEP_MESSAGES: 0,
      LUOLI_NAME: 5,
    });

    expect(problemsOf(result)).toEqual([
      'LUOLI_KEEP_MESSAGES int-min：须为不小于 1 的整数',
      'LUOLI_NAME type：值的类型有误',
    ]);
    expect(fileContent()).toEqual({ ok: true });
    expect(settings.values().LUOLI_MAX_STEPS).toBe(50);
    expect(changes).toEqual([]);
  });

  it('不认识的、启动项（含插件声明的）、这一步还不收的 Telegram 九项都被拒绝', async () => {
    const { settings, fileContent } = settingsOf();

    const notLive = Object.fromEntries([...notLiveYet].map((name) => [name, 'x']));
    const result = await settings.update({
      LUOLI_FOO: '1',
      LUOLI_WEB_PORT: '8080',
      QWEATHER_KEY_ID: 'x',
      ...notLive,
    });

    expect([...notLiveYet]).toEqual([
      'LUOLI_TELEGRAM_CHATS',
      'LUOLI_TELEGRAM_USERS',
      'LUOLI_WAKE_WORDS',
      'LUOLI_TELEGRAM_WAIT_SECONDS',
      'LUOLI_TELEGRAM_MAX_WAIT_SECONDS',
      'LUOLI_TELEGRAM_STALE_MINUTES',
      'LUOLI_TELEGRAM_RICH',
      'LUOLI_TELEGRAM_USAGE',
      'LUOLI_TELEGRAM_ERROR_TEXT',
    ]);
    expect(problemsOf(result)).toEqual([
      'LUOLI_FOO unknown：不认识的项',
      'LUOLI_WEB_PORT startup：是启动项，不可在运行中修改',
      'QWEATHER_KEY_ID startup：是启动项，不可在运行中修改',
      ...[...notLiveYet].map((name) => `${name} not-live：尚不可在运行中修改`),
    ]);
    expect(fileContent()).toEqual({ ok: true });
  });

  it('值的写法：整数给数字、开关给布尔、列表给字符串数组、文字给字符串，不对时是 type；列表的项里有逗号是 comma', async () => {
    const { settings } = settingsOf({ allLive: true });

    const result = await settings.update({
      LUOLI_MAX_STEPS: '80',
      LUOLI_KEEP_MESSAGES: 1.5,
      LUOLI_REQUEST_LOG: 'on',
      LUOLI_TELEGRAM_CHATS: '-1001',
      LUOLI_TELEGRAM_USERS: [11],
      LUOLI_WAKE_WORDS: ['nori', '小诺,洛璃'],
      LUOLI_NAME: ['小璃'],
      LUOLI_API_KEY: 42,
    });

    expect(problemsOf(result)).toEqual([
      'LUOLI_MAX_STEPS type：值的类型有误',
      'LUOLI_KEEP_MESSAGES type：值的类型有误',
      'LUOLI_REQUEST_LOG type：值的类型有误',
      'LUOLI_TELEGRAM_CHATS type：值的类型有误',
      'LUOLI_TELEGRAM_USERS type：值的类型有误',
      'LUOLI_WAKE_WORDS comma：不可包含逗号',
      'LUOLI_NAME type：值的类型有误',
      'LUOLI_API_KEY type：值的类型有误',
    ]);
  });

  it('换成原始值的写法再走启动时那一套：开关写成 on/off，列表用逗号连起来、照样规范，整数写成十进制', async () => {
    const { settings, fileContent } = settingsOf({ allLive: true });

    const result = await settings.update({
      LUOLI_TELEGRAM_RICH: false,
      LUOLI_REQUEST_LOG: true,
      LUOLI_TELEGRAM_CHATS: ['-1001', ' -01001 ', '', '22'],
      LUOLI_WAKE_WORDS: ['Nori', '小诺'],
      LUOLI_COMPRESS_TOKENS: 1e21,
    });
    expect(problemsOf(result)).toEqual(['LUOLI_COMPRESS_TOKENS int-min：须为不小于 1 的整数']);

    const ok = await settings.update({
      LUOLI_TELEGRAM_RICH: false,
      LUOLI_REQUEST_LOG: true,
      LUOLI_TELEGRAM_CHATS: ['-1001', ' -01001 ', '', '22'],
      LUOLI_WAKE_WORDS: ['Nori', '小诺'],
    });
    expect(ok.ok).toBe(true);
    expect(fileContent()).toEqual({
      ok: true,
      content: {
        LUOLI_REQUEST_LOG: 'on',
        LUOLI_TELEGRAM_CHATS: '-1001, -01001 ,,22',
        LUOLI_WAKE_WORDS: 'Nori,小诺',
        LUOLI_TELEGRAM_RICH: 'off',
      },
    });
    const values = settings.values();
    expect(values.LUOLI_TELEGRAM_CHATS).toEqual(['-1001', '22']);
    expect(values.LUOLI_WAKE_WORDS).toEqual(['nori', '小诺']);
    expect(values.LUOLI_TELEGRAM_RICH).toBe(false);
  });

  it('改完以后两项之间的约束：必填的两项有值；等待合并不大于最长等待，问题记在这次改的那一项上', async () => {
    const { settings } = settingsOf({ allLive: true });

    expect(problemsOf(await settings.update({ LUOLI_MODEL: '' }))).toEqual([
      'LUOLI_MODEL required：须填写',
    ]);
    expect(problemsOf(await settings.update({ LUOLI_BASE_URL: 'ftp://example.com' }))).toEqual([
      'LUOLI_BASE_URL url-scheme：须以 http:// 或 https:// 开头',
    ]);
    // 默认 2 秒、8 秒：改等待合并到 9，记在它上面；改最长等待到 1，记在最长等待上
    expect(problemsOf(await settings.update({ LUOLI_TELEGRAM_WAIT_SECONDS: 9 }))).toEqual([
      'LUOLI_TELEGRAM_WAIT_SECONDS wait-order：不可大于 LUOLI_TELEGRAM_MAX_WAIT_SECONDS',
    ]);
    expect(problemsOf(await settings.update({ LUOLI_TELEGRAM_MAX_WAIT_SECONDS: 1 }))).toEqual([
      'LUOLI_TELEGRAM_MAX_WAIT_SECONDS max-wait-order：不可小于 LUOLI_TELEGRAM_WAIT_SECONDS',
    ]);
    // 两项一起改、先后对了就过
    const both = await settings.update({
      LUOLI_TELEGRAM_WAIT_SECONDS: 9,
      LUOLI_TELEGRAM_MAX_WAIT_SECONDS: 20,
    });
    expect(both.ok).toBe(true);
  });
});

describe('恢复、空值、没有变化', () => {
  it('恢复：从文件里拿掉，退回环境变量里的值，没有时退回默认值', async () => {
    const { settings, fileContent } = settingsOf({
      env: { LUOLI_NAME: '环境里的' },
      file: { LUOLI_NAME: '文件里的', LUOLI_MAX_STEPS: '80' },
    });

    await settings.update({ LUOLI_NAME: null, LUOLI_MAX_STEPS: null });

    expect(fileContent()).toEqual({ ok: true, content: {} });
    expect(settings.values().LUOLI_NAME).toBe('环境里的');
    expect(settings.values().LUOLI_MAX_STEPS).toBe(50);
    expect(settings.items().find((item) => item.name === 'LUOLI_NAME')?.source).toBe('env');
  });

  it('空字符串：设置文件里写成 ""，用默认值，不退回环境变量', async () => {
    const { settings, fileContent } = settingsOf({ env: { LUOLI_NAME: '环境里的' } });

    await settings.update({ LUOLI_NAME: '' });

    expect(fileContent()).toEqual({ ok: true, content: { LUOLI_NAME: '' } });
    expect(settings.values().LUOLI_NAME).toBe('洛璃');
    expect(settings.items().find((item) => item.name === 'LUOLI_NAME')).toEqual({
      name: 'LUOLI_NAME',
      source: 'file',
      value: '洛璃',
      fallback: { source: 'env', raw: '环境里的', value: '环境里的' },
    });
  });

  it('没有让任何一项变（值和原来存的一样、恢复一个本来就不在文件里的项）：不写文件、不通知', async () => {
    let writes = 0;
    const { settings, changes, fileContent } = settingsOf({
      file: { LUOLI_MAX_STEPS: '80' },
      write: async (path, values) => {
        writes++;
        await writeSettingsFile(path, values);
      },
    });

    expect(await settings.update({ LUOLI_MAX_STEPS: 80, LUOLI_NAME: null })).toEqual({
      ok: true,
    });
    expect(writes).toBe(0);
    expect(changes).toEqual([]);
    expect(fileContent()).toEqual({ ok: true });
  });
});

describe('排队、写失败、订阅', () => {
  it('同时来的两次修改都落下，后一次看得到前一次的结果', async () => {
    const { settings, fileContent, changes } = settingsOf();

    const [first, second] = await Promise.all([
      settings.update({ LUOLI_MAX_STEPS: 80 }),
      settings.update({ LUOLI_KEEP_MESSAGES: 5 }),
    ]);

    expect([first.ok, second.ok]).toEqual([true, true]);
    expect(fileContent()).toEqual({
      ok: true,
      content: { LUOLI_MAX_STEPS: '80', LUOLI_KEEP_MESSAGES: '5' },
    });
    expect(changes.map((change) => change.after.LUOLI_MAX_STEPS)).toEqual([80, 80]);
    expect([settings.values().LUOLI_MAX_STEPS, settings.values().LUOLI_KEEP_MESSAGES]).toEqual([
      80, 5,
    ]);
  });

  it('写文件失败：抛 SettingsWriteError，内存里的不变、不通知；之后照常能改', async () => {
    let fail = true;
    const { settings, changes } = settingsOf({
      write: async (path, values) => {
        if (fail) throw new Error('EACCES: permission denied');
        await writeSettingsFile(path, values);
      },
    });

    await expect(settings.update({ LUOLI_MAX_STEPS: 80 })).rejects.toBeInstanceOf(
      SettingsWriteError,
    );
    expect(settings.values().LUOLI_MAX_STEPS).toBe(50);
    expect(changes).toEqual([]);

    fail = false;
    expect((await settings.update({ LUOLI_MAX_STEPS: 80 })).ok).toBe(true);
    expect(settings.values().LUOLI_MAX_STEPS).toBe(80);
  });

  it('订阅的人抛错不影响修改和别的订阅者；取消订阅以后不再收到', async () => {
    const { settings, changes } = settingsOf();
    const unsubscribe = settings.subscribe(() => {
      throw new Error('订阅者出错');
    });

    expect((await settings.update({ LUOLI_MAX_STEPS: 80 })).ok).toBe(true);
    expect(changes).toHaveLength(1);

    unsubscribe();
    const seen: SettingsChange[] = [];
    const stop = settings.subscribe((change) => seen.push(change));
    stop();
    await settings.update({ LUOLI_MAX_STEPS: 90 });
    expect(seen).toEqual([]);
  });

  it('设置文件的权限是 0600，键照表里的次序', async () => {
    const { settings, path } = settingsOf();

    await settings.update({ LUOLI_TOOL_HISTORY_CHARS: 500, LUOLI_NAME: '小璃' });

    expect(readFileSync(path, 'utf8')).toBe(
      '{\n  "LUOLI_NAME": "小璃",\n  "LUOLI_TOOL_HISTORY_CHARS": "500"\n}\n',
    );
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });
});

describe('模型的接口三项、请求记录能在运行中改', () => {
  it('五项都收；必填的两项清空、恢复以后没有值时回 required，不存', async () => {
    const { settings, fileContent } = settingsOf();

    const result = await settings.update({
      LUOLI_BASE_URL: 'https://other.example.com/v1',
      LUOLI_API_KEY: 'sk-other-0123456789',
      LUOLI_MODEL: 'other-model',
      LUOLI_REQUEST_LOG: false,
      LUOLI_REQUEST_LOG_DAYS: 7,
    });
    expect(result.ok).toBe(true);
    const values = settings.values();
    expect([
      values.LUOLI_BASE_URL,
      values.LUOLI_API_KEY,
      values.LUOLI_MODEL,
      values.LUOLI_REQUEST_LOG,
      values.LUOLI_REQUEST_LOG_DAYS,
    ]).toEqual(['https://other.example.com/v1', 'sk-other-0123456789', 'other-model', false, 7]);

    // 设置文件里写了、环境变量里也有：恢复以后退回环境变量里的，过
    expect((await settings.update({ LUOLI_MODEL: null })).ok).toBe(true);
    expect(settings.values().LUOLI_MODEL).toBe('some-model');
    // 清空：没有值
    const before = fileContent();
    expect(problemsOf(await settings.update({ LUOLI_MODEL: '', LUOLI_BASE_URL: ' ' }))).toEqual([
      'LUOLI_BASE_URL required：须填写',
      'LUOLI_MODEL required：须填写',
    ]);
    expect(fileContent()).toEqual(before);
  });

  it('只在设置文件里有的必填项：恢复以后没有值，回 required', async () => {
    const { settings } = settingsOf({
      env: { LUOLI_MODEL: '' },
      file: { LUOLI_MODEL: 'file-model' },
    });

    expect(problemsOf(await settings.update({ LUOLI_MODEL: null }))).toEqual([
      'LUOLI_MODEL required：须填写',
    ]);
    expect(settings.values().LUOLI_MODEL).toBe('file-model');
  });
});

describe('副作用：先准备、再写文件、再生效', () => {
  it('按登记的先后准备、生效；准备时拿到改完以后的值；生效在换好内存之后、通知之前', async () => {
    const { settings } = settingsOf();
    const steps: string[] = [];
    for (const name of ['甲', '乙']) {
      settings.addEffect((after) => {
        steps.push(
          `${name}准备 ${after.LUOLI_MAX_STEPS} 内存 ${settings.values().LUOLI_MAX_STEPS}`,
        );
        return {
          commit: () => {
            steps.push(`${name}生效 内存 ${settings.values().LUOLI_MAX_STEPS}`);
          },
          abort: () => {
            steps.push(`${name}放弃`);
          },
        };
      });
    }
    settings.subscribe(() => steps.push('通知'));

    await settings.update({ LUOLI_MAX_STEPS: 80 });

    expect(steps).toEqual([
      '甲准备 80 内存 50',
      '乙准备 80 内存 50',
      '甲生效 内存 80',
      '乙生效 内存 80',
      '通知',
    ]);
  });

  it('没有变化、校验不过时不准备', async () => {
    const { settings } = settingsOf();
    let prepared = 0;
    settings.addEffect(() => {
      prepared++;
      return undefined;
    });

    await settings.update({ LUOLI_MAX_STEPS: 1 });
    // 恢复一个本来就不在设置文件里的项：没有变化
    await settings.update({ LUOLI_MAX_STEPS: null });

    expect(prepared).toBe(0);
  });

  it('准备失败：已准备好的放弃，抛 SettingsApplyError，文件、内存都不变，不通知；之后照常能改', async () => {
    const { settings, changes, fileContent } = settingsOf();
    const steps: string[] = [];
    let fail = true;
    settings.addEffect(() => ({
      commit: () => void steps.push('甲生效'),
      abort: () => void steps.push('甲放弃'),
    }));
    settings.addEffect(() => {
      if (fail) throw new SettingsApplyError('请求记录打开失败', new Error('EACCES'));
      return undefined;
    });

    const error = await settings.update({ LUOLI_MAX_STEPS: 80 }).catch((caught) => caught);
    expect(error).toBeInstanceOf(SettingsApplyError);
    expect(error.reason).toBe('请求记录打开失败');
    expect(steps).toEqual(['甲放弃']);
    expect(fileContent()).toEqual({ ok: true });
    expect(settings.values().LUOLI_MAX_STEPS).toBe(50);
    expect(changes).toEqual([]);

    fail = false;
    expect((await settings.update({ LUOLI_MAX_STEPS: 80 })).ok).toBe(true);
    expect(steps).toEqual(['甲放弃', '甲生效']);
  });

  it('写文件失败：准备好的放弃，不生效', async () => {
    const { settings } = settingsOf({
      write: async () => {
        throw new Error('ENOSPC');
      },
    });
    const steps: string[] = [];
    settings.addEffect(() => ({
      commit: () => void steps.push('生效'),
      abort: () => void steps.push('放弃'),
    }));

    await expect(settings.update({ LUOLI_MAX_STEPS: 80 })).rejects.toBeInstanceOf(
      SettingsWriteError,
    );
    expect(steps).toEqual(['放弃']);
  });

  it('一次修改从准备到生效做完，下一次才开始；settled 等排着的都做完', async () => {
    const { settings } = settingsOf();
    const steps: string[] = [];
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    settings.addEffect((after) => ({
      commit: async () => {
        steps.push(`生效开始 ${after.LUOLI_MAX_STEPS}`);
        if (after.LUOLI_MAX_STEPS === 80) await held;
        steps.push(`生效结束 ${after.LUOLI_MAX_STEPS}`);
      },
      abort: () => {},
    }));

    const first = settings.update({ LUOLI_MAX_STEPS: 80 });
    const second = settings.update({ LUOLI_MAX_STEPS: 90 });
    let settled = false;
    void settings.settled().then(() => {
      settled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(steps).toEqual(['生效开始 80']);
    expect(settled).toBe(false);

    release();
    await Promise.all([first, second]);
    await settings.settled();
    expect(steps).toEqual(['生效开始 80', '生效结束 80', '生效开始 90', '生效结束 90']);
    expect(settled).toBe(true);
  });

  it('取消登记以后不再准备', async () => {
    const { settings } = settingsOf();
    let prepared = 0;
    const remove = settings.addEffect(() => {
      prepared++;
      return undefined;
    });

    await settings.update({ LUOLI_MAX_STEPS: 80 });
    remove();
    await settings.update({ LUOLI_MAX_STEPS: 90 });

    expect(prepared).toBe(1);
  });
});

describe('只看不存（测试连接）', () => {
  const only = ['LUOLI_BASE_URL', 'LUOLI_API_KEY', 'LUOLI_MODEL'] as const;

  it('叠到当前的设置上：没送的用当前的；不写文件、不换内存、不准备副作用、不通知', async () => {
    const { settings, changes, fileContent } = settingsOf({ file: { LUOLI_MODEL: 'file-model' } });
    let prepared = 0;
    settings.addEffect(() => {
      prepared++;
      return undefined;
    });

    const result = settings.preview({ LUOLI_BASE_URL: 'http://127.0.0.1:9/v1' }, only);
    expect(result.ok && [result.values.LUOLI_BASE_URL, result.values.LUOLI_MODEL]).toEqual([
      'http://127.0.0.1:9/v1',
      'file-model',
    ]);
    // 空的：测当前的
    const current = settings.preview({}, only);
    expect(current.ok && current.values.LUOLI_BASE_URL).toBe('https://api.example.com/v1');
    // null 是恢复：退回环境变量里的
    const restored = settings.preview({ LUOLI_MODEL: null }, only);
    expect(restored.ok && restored.values.LUOLI_MODEL).toBe('some-model');

    expect(settings.values().LUOLI_BASE_URL).toBe('https://api.example.com/v1');
    // 没有写过设置文件（启动时的内容只在内存里）
    expect(fileContent()).toEqual({ ok: true });
    expect(prepared).toBe(0);
    expect(changes).toEqual([]);
  });

  it('照 update 的规矩校验；三项以外的名字（含不认识的、启动项）是 not-testable', () => {
    const { settings } = settingsOf();

    const result = settings.preview(
      {
        LUOLI_BASE_URL: 'ftp://example.com',
        LUOLI_MODEL: '',
        LUOLI_API_KEY: 5,
        LUOLI_MAX_STEPS: 80,
        LUOLI_FOO: 'x',
        LUOLI_WEB_PORT: '1',
      },
      only,
    );

    expect(
      result.ok ? [] : result.problems.map(({ name, problem }) => `${name} ${problem.code}`),
    ).toEqual([
      'LUOLI_BASE_URL url-scheme',
      'LUOLI_API_KEY type',
      'LUOLI_MAX_STEPS not-testable',
      'LUOLI_FOO not-testable',
      'LUOLI_WEB_PORT not-testable',
      'LUOLI_MODEL required',
    ]);
    expect(problemText({ code: 'not-testable' })).toBe('测试连接仅可指定接口地址、API key、模型');
  });
});
