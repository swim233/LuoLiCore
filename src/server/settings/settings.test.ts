import { chmodSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Env } from '../../shared/config.js';
import { recordingLogger } from '../test-kit.js';
import { problemText } from './definitions.js';
import { readSettingsFile, writeSettingsFile } from './file.js';
import type { FileLayout, KeptSettings } from './layout.js';
import { patchSource } from './model-sources.js';
import {
  createSettings,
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

/** 照启动时的做法建当前的设置；日志记在 logs 里 */
function settingsOf({
  env = {},
  file,
  kept,
  write,
}: {
  env?: Env;
  file?: Record<string, string>;
  kept?: KeptSettings;
  write?: typeof writeSettingsFile;
} = {}) {
  const path = join(tempDir(), 'settings.json');
  const { logger, entries } = recordingLogger();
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
    ...(kept ? { kept } : {}),
    ...(write ? { write } : {}),
    logger: () => logger,
  });
  const changes: SettingsChange[] = [];
  settings.subscribe((change) => changes.push(change));
  const fileContent = () => readSettingsFile(path);
  const logs = (msg: string) => entries.filter((entry) => entry.msg === msg);
  return { settings, path, changes, fileContent, logs };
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

  it('值的写法：整数给数字、开关给布尔、列表给字符串数组、文字给字符串，不对时是 type；列表的项里有逗号是 comma', async () => {
    const { settings } = settingsOf();

    const result = await settings.update({
      LUOLI_MAX_STEPS: '80',
      LUOLI_KEEP_MESSAGES: 1.5,
      LUOLI_REQUEST_LOG: 'on',
      LUOLI_TELEGRAM_CHATS: '-1001',
      LUOLI_TELEGRAM_USERS: [11],
      LUOLI_WAKE_WORDS: ['nori', '小诺,洛璃'],
      LUOLI_NAME: ['小璃'],
      LUOLI_EMBEDDING_API_KEY: 42,
    });

    expect(problemsOf(result)).toEqual([
      'LUOLI_MAX_STEPS type：值的类型有误',
      'LUOLI_KEEP_MESSAGES type：值的类型有误',
      'LUOLI_REQUEST_LOG type：值的类型有误',
      'LUOLI_TELEGRAM_CHATS type：值的类型有误',
      'LUOLI_TELEGRAM_USERS type：值的类型有误',
      'LUOLI_WAKE_WORDS comma：不可包含逗号',
      'LUOLI_NAME type：值的类型有误',
      'LUOLI_EMBEDDING_API_KEY type：值的类型有误',
    ]);
  });

  it('换成原始值的写法再走启动时那一套：开关写成 on/off，列表用逗号连起来、照样规范，整数写成十进制', async () => {
    const { settings, fileContent } = settingsOf();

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
        // 列表存规范的写法
        LUOLI_TELEGRAM_CHATS: '-1001,22',
        LUOLI_WAKE_WORDS: 'nori,小诺',
        LUOLI_TELEGRAM_RICH: 'off',
      },
    });
    const values = settings.values();
    expect(values.LUOLI_TELEGRAM_CHATS).toEqual(['-1001', '22']);
    expect(values.LUOLI_WAKE_WORDS).toEqual(['nori', '小诺']);
    expect(values.LUOLI_TELEGRAM_RICH).toBe(false);
  });
});

describe('订阅', () => {
  it('订阅的人抛错不影响修改和别的订阅者，记一行 settings.listener_failed；取消订阅以后不再收到', async () => {
    const { settings, changes, logs } = settingsOf();
    const unsubscribe = settings.subscribe(() => {
      throw new Error('订阅者出错');
    });
    const later: SettingsChange[] = [];
    settings.subscribe((change) => later.push(change));

    expect((await settings.update({ LUOLI_MAX_STEPS: 80 })).ok).toBe(true);
    expect([changes.length, later.length]).toEqual([1, 1]);
    expect(logs('settings.listener_failed').map(({ fields }) => fields)).toEqual([
      { error: '订阅者出错' },
    ]);

    unsubscribe();
    const seen: SettingsChange[] = [];
    const stop = settings.subscribe((change) => seen.push(change));
    stop();
    await settings.update({ LUOLI_MAX_STEPS: 90 });
    expect(seen).toEqual([]);
    expect(logs('settings.listener_failed')).toHaveLength(1);
  });

  it('留着的部分被删时订阅的人抛错：照样删掉、别的订阅者照常，记一行 settings.listener_failed', async () => {
    const { settings, logs } = settingsOf({
      kept: { blocks: [['gone', { GONE_KEY: 'x' }]], keys: new Map() },
    });
    settings.subscribeKept(() => {
      throw new Error('订阅者出错');
    });
    let notified = 0;
    settings.subscribeKept(() => notified++);

    expect(await settings.forget({ block: 'gone' })).toBe(true);

    expect(settings.kept().blocks).toEqual([]);
    expect(notified).toBe(1);
    expect(logs('settings.listener_failed').map(({ fields }) => fields)).toEqual([
      { error: '订阅者出错' },
    ]);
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

  it('改模型来源也这样：副作用拿到改完以后的来源；第一次改时合出来的来源、修改、去掉原来的几项是一次写文件', async () => {
    const written: Array<[object, FileLayout | undefined]> = [];
    const { settings, changes } = settingsOf({
      file: { LUOLI_MODEL: 'file-model', LUOLI_NAME: '小璃' },
      write: async (_path, values, layout) => void written.push([values, layout]),
    });
    const names: string[][] = [];
    settings.addEffect((after, { modelSources: { sources } }) => {
      names.push([after.LUOLI_BASE_URL!, ...sources.map(({ name }) => name)]);
      return undefined;
    });

    const baseURL = 'http://b.test/v1';
    expect(await settings.updateModelSources(patchSource('default', { baseURL }))).toMatchObject({
      ok: true,
      diff: { changed: { default: ['baseURL'] } },
    });

    expect(names).toEqual([[baseURL, '默认']]);
    expect(written).toEqual([
      [{ LUOLI_NAME: '小璃' }, expect.objectContaining({ modelSources: settings.modelSources() })],
    ]);
    // 生效时出问题：改回去，设置文件也写回原来的
    settings.addApplier(async () => [{ name: 'name', problem: { code: 'type' } }]);
    const kept = settings.modelSources();
    const refused = await settings.updateModelSources(patchSource('default', { name: '改名' }));
    expect(refused.ok).toBe(false);
    expect(settings.modelSources()).toBe(kept);
    expect(written).toHaveLength(3);
    expect(written[2]).toEqual(written[0]);
    expect(
      changes.map(({ before, after }) => [before.LUOLI_BASE_URL, after.LUOLI_BASE_URL]),
    ).toEqual([[baseEnv.LUOLI_BASE_URL, baseURL]]);
  });

  it('生效、放弃时抛错：别的副作用、订阅者照常，修改照常成败；各记一行 settings.effect_failed', async () => {
    let fail = true;
    const { settings, changes, logs } = settingsOf({
      write: async (path, values) => {
        if (fail) throw new Error('ENOSPC');
        await writeSettingsFile(path, values);
      },
    });
    const steps: string[] = [];
    // 中间那个抛错：生效照登记的先后、放弃倒着来，两种都有排在它后面的
    settings.addEffect(() => ({
      commit: () => void steps.push('甲生效'),
      abort: () => void steps.push('甲放弃'),
    }));
    settings.addEffect(() => ({
      commit: () => {
        throw new Error('乙生效出错');
      },
      abort: () => {
        throw new Error('乙放弃出错');
      },
    }));
    settings.addEffect(() => ({
      commit: () => void steps.push('丙生效'),
      abort: () => void steps.push('丙放弃'),
    }));

    // 写文件失败：放弃时乙抛错，在它后面放弃的甲照样放弃，照旧抛 SettingsWriteError
    await expect(settings.update({ LUOLI_MAX_STEPS: 80 })).rejects.toBeInstanceOf(
      SettingsWriteError,
    );
    // 写成了：生效时乙抛错，在它后面的丙照样生效，订阅的人照样收到
    fail = false;
    expect((await settings.update({ LUOLI_MAX_STEPS: 80 })).ok).toBe(true);

    expect(steps).toEqual(['丙放弃', '甲放弃', '甲生效', '丙生效']);
    expect(settings.values().LUOLI_MAX_STEPS).toBe(80);
    expect(changes).toHaveLength(1);
    expect(logs('settings.effect_failed').map(({ fields }) => fields)).toEqual([
      { stage: 'abort', error: '乙放弃出错' },
      { stage: 'commit', error: '乙生效出错' },
    ]);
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
});
