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

  it('不认识的、启动项（含插件声明的）、这一步还不收的 14 项都被拒绝', async () => {
    const { settings, fileContent } = settingsOf();

    const notLive = Object.fromEntries([...notLiveYet].map((name) => [name, 'x']));
    const result = await settings.update({
      LUOLI_FOO: '1',
      LUOLI_WEB_PORT: '8080',
      QWEATHER_KEY_ID: 'x',
      ...notLive,
    });

    expect([...notLiveYet]).toHaveLength(14);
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
