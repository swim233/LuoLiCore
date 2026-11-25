import type { Env } from '../../shared/config.js';
import type { SettingSource } from '../types.js';
import {
  defaultOf,
  isSettingName,
  normalizeRaw,
  parseSetting,
  problemText,
  rawFromValue,
  settingDefinitions,
  type SettingName,
  type SettingProblem,
  type SettingValues,
} from './definitions.js';
import { writeSettingsFile } from './file.js';

// 三层（ADR-0016）：默认值、环境变量、设置文件，后面的盖过前面的。
// 一项的原始值：设置文件里有这个键就用设置文件里的（值是空字符串时就是「未设置」，用默认值，不退回环境变量），
// 没有时用环境变量里的。校验分三处，问题一次列全：环境变量里设了的每一项（被设置文件盖住的也查，
// 恢复时要退回它）；设置文件里的每一项；合并以后（必填的两项有值、等待合并不大于最长等待）

/** 一项设置此刻的样子 */
export type SettingState<N extends SettingName = SettingName> = {
  readonly name: N;
  readonly source: SettingSource;
  /** 生效的原始值（去掉了首尾空白）；未设置（用默认值）时没有 */
  readonly raw?: string;
  /** 解析好的值；未设置时是默认值 */
  readonly value: SettingValues[N];
  /** 来历是 file 时：从设置文件里拿掉以后（恢复）是什么 */
  readonly fallback?: {
    readonly source: 'env' | 'default';
    readonly raw?: string;
    readonly value: SettingValues[N];
  };
};

/** 设置文件里一个键的问题（不是哪一项的值不合规） */
export type FileKeyIssue =
  | { kind: 'not-string'; name: SettingName }
  | { kind: 'unknown'; key: string }
  | { kind: 'startup'; key: string };

/** 一项的值不合规 */
export type SettingIssue = { name: SettingName; problem: SettingProblem };

export type ResolveResult =
  | { ok: true; items: SettingState[] }
  | {
      ok: false;
      /** 环境变量里设了、不合规的项（照表里的次序） */
      env: SettingIssue[];
      /** 设置文件里的问题：表里的项照表里的次序在前，不认识的键照文件里的次序在后 */
      file: Array<SettingIssue | FileKeyIssue>;
      /** 合并以后的问题 */
      merged: SettingIssue[];
    };

/**
 * 合并三层，得出每一项的值和来历。file 是设置文件里的对象（没有设置文件时不给）；
 * startupNames：启动项的名字，写进设置文件时单独说一句
 */
export function resolveSettings({
  env,
  file,
  systemUser,
  startupNames = [],
}: {
  env: Env;
  file?: Readonly<Record<string, unknown>>;
  systemUser: () => string;
  startupNames?: readonly string[];
}): ResolveResult {
  const envIssues: SettingIssue[] = [];
  const fileIssues: Array<SettingIssue | FileKeyIssue> = [];
  const keyIssues: FileKeyIssue[] = [];
  const merged: SettingIssue[] = [];

  // 设置文件里表里有的键：值是字符串的留下来
  const fromFile = new Map<SettingName, string>();
  const notString = new Set<SettingName>();
  for (const [key, value] of Object.entries(file ?? {})) {
    if (!isSettingName(key)) {
      keyIssues.push({ kind: startupNames.includes(key) ? 'startup' : 'unknown', key });
    } else if (typeof value !== 'string') {
      notString.add(key);
    } else {
      fromFile.set(key, value);
    }
  }

  const items: SettingState[] = [];
  // 生效的那一层合规的项（合并以后的检查只看它们）
  const valid = new Map<SettingName, SettingState>();
  for (const { name } of settingDefinitions) {
    const defaultValue = defaultOf(name, systemUser);

    const envRaw = normalizeRaw(env[name]);
    let envValue: unknown;
    let envOk = true;
    if (envRaw !== undefined) {
      const parsed = parseSetting(name, envRaw);
      if (parsed.ok) envValue = parsed.value;
      else {
        envOk = false;
        envIssues.push({ name, problem: parsed.problem });
      }
    }
    const below =
      envRaw === undefined
        ? ({ source: 'default', value: defaultValue } as const)
        : ({ source: 'env', raw: envRaw, value: envValue } as const);

    if (notString.has(name)) {
      fileIssues.push({ kind: 'not-string', name });
      continue;
    }
    if (!fromFile.has(name)) {
      if (!envOk) continue;
      const state = { name, ...below } as SettingState;
      items.push(state);
      valid.set(name, state);
      continue;
    }

    const fileRaw = normalizeRaw(fromFile.get(name));
    let state: SettingState;
    if (fileRaw === undefined) {
      state = { name, source: 'file', value: defaultValue, fallback: below } as SettingState;
    } else {
      const parsed = parseSetting(name, fileRaw);
      if (!parsed.ok) {
        fileIssues.push({ name, problem: parsed.problem });
        continue;
      }
      state = {
        name,
        source: 'file',
        raw: fileRaw,
        value: parsed.value,
        fallback: below,
      } as SettingState;
    }
    items.push(state);
    valid.set(name, state);
  }
  fileIssues.push(...keyIssues);

  // 合并以后：必填的有值；等待合并不大于最长等待
  for (const definition of settingDefinitions) {
    const state = valid.get(definition.name);
    if ('required' in definition && state && state.raw === undefined) {
      merged.push({ name: definition.name, problem: { code: 'required' } });
    }
  }
  const wait = valid.get('LUOLI_TELEGRAM_WAIT_SECONDS');
  const maxWait = valid.get('LUOLI_TELEGRAM_MAX_WAIT_SECONDS');
  if (wait && maxWait && (wait.value as number) > (maxWait.value as number)) {
    merged.push({ name: 'LUOLI_TELEGRAM_WAIT_SECONDS', problem: { code: 'wait-order' } });
  }

  if (envIssues.length > 0 || fileIssues.length > 0 || merged.length > 0) {
    return { ok: false, env: envIssues, file: fileIssues, merged };
  }
  return { ok: true, items };
}

/** 一项设置的问题写成一行（启动时打到终端）：变量名接原因；不带值 */
export function issueLine(issue: SettingIssue | FileKeyIssue): string {
  if (!('kind' in issue)) return `${issue.name} ${problemText(issue.problem)}`;
  switch (issue.kind) {
    case 'not-string':
      return `${issue.name} 的值须为字符串`;
    case 'unknown':
      return `不认识的项 ${issue.key}`;
    case 'startup':
      return `${issue.key} 是启动项，不可写在设置文件中`;
  }
}

/**
 * 这一步还不能在运行中改的项（ADR-0016）：改它们时回 not-live，不存。设计里没有「存了、重启后才生效」，
 * 能存的必须马上生效。第 4 步放开模型和请求记录，第 5 步放开 Telegram，放开一组就从这里删掉一组
 */
export const notLiveYet: ReadonlySet<SettingName> = new Set<SettingName>([
  'LUOLI_REQUEST_LOG',
  'LUOLI_REQUEST_LOG_DAYS',
  'LUOLI_BASE_URL',
  'LUOLI_API_KEY',
  'LUOLI_MODEL',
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

/** 一次成功的修改：改了哪几项、恢复了哪几项（按请求里的次序），改之前和之后的值 */
export type SettingsChange = {
  /** 设置文件里写了新值的项 */
  readonly changed: readonly SettingName[];
  /** 从设置文件里拿掉的项 */
  readonly restored: readonly SettingName[];
  readonly before: SettingValues;
  readonly after: SettingValues;
};

/** 修改里不过的一项：name 是请求里的名字（不认识的也照原样） */
export type UpdateProblem = { name: string; problem: SettingProblem };

/**
 * 修改的结果。ok 时 change 是这次的变化；这次没有让任何一项变（值和原来存的一样、恢复一个本来就不在
 * 设置文件里的项）时没有 change，什么都没做。不 ok 时什么都没动，problems 一次列全
 */
export type UpdateResult =
  { ok: true; change?: SettingsChange } | { ok: false; problems: UpdateProblem[] };

/** 写设置文件失败：内存里的设置没变。message 是系统给的原因（不带值） */
export class SettingsWriteError extends Error {
  constructor(readonly cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.name = 'SettingsWriteError';
  }
}

/**
 * 当前的设置：各项的原始值、解析好的值、来历。启动时定下来，运行中经 update 改（ADR-0016）；
 * 用到设置的地方都在用到时取当时的值
 */
export type Settings = {
  /** 设置文件的路径（照 LUOLI_SETTINGS_FILE，没设时在数据库所在目录下） */
  readonly path: string;
  /** 各项此刻的样子，照表里的次序 */
  items(): readonly SettingState[];
  /** 各项此刻解析好的值 */
  values(): SettingValues;
  /** 一项的默认值（LUOLI_WEB_NAME 是系统用户名）；没有默认值的是 undefined */
  defaultOf<N extends SettingName>(name: N): SettingValues[N];
  /**
   * 修改：values 是「名字 → 新的值」（写法同 GET 的 items，见 rawFromValue）或「名字 → null」（恢复：
   * 从设置文件里拿掉，退回环境变量里的值或默认值）。空字符串、空数组在设置文件里写成 ""，算未设置、
   * 用默认值，不退回环境变量。
   * 先校验（不认识的、启动项、还不能改的、类型、和启动时同一套解析，改完以后两项之间的约束），问题一次
   * 列全，有一项不过就都不动；都过了才写设置文件、换掉内存里的、通知订阅的人。
   * 修改一个一个做：校验、写文件、换内存在同一串里，同时来的两次都落得下，后一次看得到前一次的结果。
   * 写文件失败时抛 SettingsWriteError，内存里的不变
   */
  update(values: Readonly<Record<string, unknown>>): Promise<UpdateResult>;
  /**
   * 订阅成功的修改（内存已经换好之后，在修改的那一串里调用）。订阅者自己处理出错：它抛的错这里忽略，
   * 不影响修改本身和别的订阅者。返回取消订阅的函数
   */
  subscribe(listener: (change: SettingsChange) => void): () => void;
};

export function createSettings({
  path,
  items,
  systemUser,
  env = {},
  file = {},
  startupNames = [],
  notLive = notLiveYet,
  write = writeSettingsFile,
}: {
  path: string;
  /** resolveSettings 得出的各项 */
  items: readonly SettingState[];
  systemUser: () => string;
  /** 启动时的环境变量（恢复时退回它） */
  env?: Env;
  /** 启动时设置文件里的内容（都是表里的项、值都是字符串）；没有设置文件时是空的 */
  file?: Readonly<Record<string, string>>;
  /** 启动项的名字（含插件声明的环境变量）：改它们时回 startup */
  startupNames?: readonly string[];
  /** 还不能在运行中改的项，默认 notLiveYet；测试里可以全部放开 */
  notLive?: ReadonlySet<SettingName>;
  /** 写设置文件；测试里可以换 */
  write?: typeof writeSettingsFile;
}): Settings {
  let current = [...items];
  let values = valuesOf(current);
  // 设置文件里此刻的内容：表里的名字 → 原始值（写回文件时整份写）
  let saved = new Map<SettingName, string>(
    Object.entries(file).flatMap(([key, value]) => (isSettingName(key) ? [[key, value]] : [])),
  );
  const listeners = new Set<(change: SettingsChange) => void>();
  // 修改排成一串
  let queue: Promise<unknown> = Promise.resolve();

  async function apply(request: Readonly<Record<string, unknown>>): Promise<UpdateResult> {
    const problems: UpdateProblem[] = [];
    const next = new Map(saved);
    const touched: SettingName[] = [];
    for (const [key, value] of Object.entries(request)) {
      if (!isSettingName(key)) {
        problems.push({
          name: key,
          problem: { code: startupNames.includes(key) ? 'startup' : 'unknown' },
        });
        continue;
      }
      if (notLive.has(key)) {
        problems.push({ name: key, problem: { code: 'not-live' } });
        continue;
      }
      if (value === null) {
        next.delete(key);
        touched.push(key);
        continue;
      }
      const converted = rawFromValue(key, value);
      if (!converted.ok) {
        problems.push({ name: key, problem: converted.problem });
        continue;
      }
      const raw = normalizeRaw(converted.raw);
      if (raw !== undefined) {
        const parsed = parseSetting(key, raw);
        if (!parsed.ok) {
          problems.push({ name: key, problem: parsed.problem });
          continue;
        }
      }
      next.set(key, raw ?? '');
      touched.push(key);
    }

    // 改完以后（只算过了的那几项）：两项之间的约束。问题记在这次请求里改的那一项上
    const resolved = resolveSettings({
      env,
      file: Object.fromEntries(next),
      systemUser,
      startupNames,
    });
    if (!resolved.ok) {
      const flagged = new Set(problems.map((entry) => entry.name));
      for (const issue of [...resolved.env, ...resolved.file, ...resolved.merged]) {
        if ('kind' in issue) continue;
        let entry: UpdateProblem = issue;
        if (issue.problem.code === 'wait-order') {
          const movedMax =
            touched.includes('LUOLI_TELEGRAM_MAX_WAIT_SECONDS') &&
            !touched.includes('LUOLI_TELEGRAM_WAIT_SECONDS');
          entry = movedMax
            ? { name: 'LUOLI_TELEGRAM_MAX_WAIT_SECONDS', problem: { code: 'max-wait-order' } }
            : issue;
        }
        if (!flagged.has(entry.name)) {
          problems.push(entry);
          flagged.add(entry.name);
        }
      }
    }
    if (problems.length > 0 || !resolved.ok) return { ok: false, problems };

    // 有没有变：和原来存的比（都按规整过的写法）
    const same = (name: SettingName) =>
      saved.has(name) === next.has(name) &&
      (normalizeRaw(saved.get(name)) ?? '') === (normalizeRaw(next.get(name)) ?? '');
    const changed = touched.filter((name) => next.has(name) && !same(name));
    const restored = touched.filter((name) => !next.has(name) && saved.has(name));
    if (changed.length === 0 && restored.length === 0) return { ok: true };

    try {
      await write(path, Object.fromEntries(next));
    } catch (error) {
      throw new SettingsWriteError(error);
    }
    const before = values;
    saved = next;
    current = resolved.items;
    values = valuesOf(current);
    const change: SettingsChange = {
      changed: [...new Set(changed)],
      restored: [...new Set(restored)],
      before,
      after: values,
    };
    for (const listener of listeners) {
      try {
        listener(change);
      } catch {
        // 订阅者自己处理出错（见 subscribe）
      }
    }
    return { ok: true, change };
  }

  return {
    path,
    items: () => current,
    values: () => values,
    defaultOf: (name) => defaultOf(name, systemUser),
    update(request) {
      const run = queue.then(() => apply(request));
      queue = run.catch(() => {});
      return run;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

function valuesOf(items: readonly SettingState[]): SettingValues {
  return Object.fromEntries(items.map((item) => [item.name, item.value])) as SettingValues;
}
