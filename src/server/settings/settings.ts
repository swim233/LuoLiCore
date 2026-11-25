import type { Env } from '../../shared/config.js';
import type { SettingSource } from '../types.js';
import {
  defaultOf,
  isSettingName,
  normalizeRaw,
  parseSetting,
  problemText,
  settingDefinitions,
  type SettingName,
  type SettingProblem,
  type SettingValues,
} from './definitions.js';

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
 * 当前的设置：各项的原始值、解析好的值、来历。现在只在启动时定下来；以后（运行中修改）也从它取当时的值
 */
export type Settings = {
  /** 设置文件的路径（照 LUOLI_SETTINGS_FILE，没设时在数据库所在目录下） */
  readonly path: string;
  /** 各项此刻的样子，照表里的次序 */
  items(): readonly SettingState[];
  /** 各项解析好的值 */
  values(): SettingValues;
  /** 一项的默认值（LUOLI_WEB_NAME 是系统用户名）；没有默认值的是 undefined */
  defaultOf<N extends SettingName>(name: N): SettingValues[N];
};

export function createSettings({
  path,
  items,
  systemUser,
}: {
  path: string;
  /** resolveSettings 得出的各项 */
  items: readonly SettingState[];
  systemUser: () => string;
}): Settings {
  const current = [...items];
  const values = Object.fromEntries(
    current.map((item) => [item.name, item.value]),
  ) as SettingValues;
  return {
    path,
    items: () => current,
    values: () => values,
    defaultOf: (name) => defaultOf(name, systemUser),
  };
}
