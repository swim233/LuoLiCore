import { readFileSync } from 'node:fs';
import type { Env } from '../shared/config.js';
import { minSecretChars } from './services/redact.js';
import {
  normalizeRaw,
  parseValue,
  problemText,
  type SettingCatalog,
} from './settings/definitions.js';
import type { PluginSettingState, Settings } from './settings/settings.js';

// 插件的凭据（ADR-0023）：值取合并以后的设置（设置文件的盖过环境变量）。能由文件给出的凭据（声明了 fileEnv）
// 有两种给法：自己有值时用自己的，不读文件；自己没有值、fileEnv 那个环境变量设了时读那个文件，内容就是值。
// 设置文件里把这一项写成 ""（清除）时算未设置，也不读文件；从设置文件里拿掉（恢复）以后才又认文件。
// 读文件是核心服务这边的事，插件拿到的就是内容。服务、工具装配（启动时、运行中）都经这里取凭据

/**
 * 由文件给出的凭据读不了（文件读不了、是空的、内容不合这一项的规矩）。说明里有变量名和错误码，没有路径和内容；
 * variable 是这一项凭据的名字
 */
export class CredentialError extends Error {
  constructor(
    message: string,
    readonly variable: string,
  ) {
    super(message);
    this.name = 'CredentialError';
  }
}

/** 取凭据的口子 */
export type CredentialSource = {
  /** 这一项有没有值：自己有值，或者能由文件给出、那个环境变量设了（这时不读文件） */
  has(name: string): boolean;
  /**
   * 这一项的值：自己有值时是它；能由文件给出的读那个文件（每次都读）。没有值时 undefined。
   * 文件读不了、是空的、内容不合规时抛 CredentialError
   */
  read(name: string): string | undefined;
};

/** 直接给出值的凭据（没有文件的那种；空字符串算没有）。测试里装服务、工具用 */
export function plainCredentials(
  values: Readonly<Record<string, string | undefined>>,
): CredentialSource {
  return {
    has: (name) => Boolean(values[name]),
    read: (name) => values[name] || undefined,
  };
}

/**
 * 插件的凭据：自己的值取 items 给的那一项（合并好的插件的项）；能由文件给出的，自己没有值、也没有在设置文件里
 * 写成 "" 时，读 env 里 fileEnv 指的文件。文件的内容去掉开头的 BOM、\r\n 换成 \n、去掉首尾空白（同设置的值），
 * 再照这一项的规矩查长度和控制字符
 */
export function pluginCredentials({
  items,
  catalog,
  env,
  readFile = (path) => readFileSync(path, 'utf8'),
}: {
  /** 插件的各项（当前的，或者一次修改改完以后的） */
  items: () => readonly PluginSettingState[];
  catalog: SettingCatalog;
  /** 启动时的环境变量（fileEnv 只认环境变量） */
  env: Env;
  /** 读文件；测试里可以换 */
  readFile?: (path: string) => string;
}): CredentialSource {
  const stateOf = (name: string) => items().find((item) => item.name === name);
  const own = (state: PluginSettingState | undefined) =>
    typeof state?.value === 'string' && state.value !== '' ? state.value : undefined;
  const fileOf = (name: string, state: PluginSettingState | undefined) => {
    // 设置文件里有这一项（写成 "" 也算）：不退回文件，和「空字符串不退回环境变量」同一个道理
    if (state?.source === 'file') return undefined;
    const definition = catalog.pluginOf(name);
    const fileEnv = definition?.fileEnv;
    const path = fileEnv ? normalizeRaw(env[fileEnv]) : undefined;
    return definition && fileEnv && path ? { definition, fileEnv, path } : undefined;
  };
  return {
    has(name) {
      const state = stateOf(name);
      return own(state) !== undefined || fileOf(name, state) !== undefined;
    },
    read(name) {
      const state = stateOf(name);
      const value = own(state);
      if (value !== undefined) return value;
      const file = fileOf(name, state);
      if (!file) return undefined;
      let text: string;
      try {
        text = readFile(file.path);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        throw new CredentialError(
          `无法读取 ${file.fileEnv} 指向的文件${code ? `（${code}）` : ''}`,
          name,
        );
      }
      const content = (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text)
        .replace(/\r\n?/g, '\n')
        .trim();
      if (!content) throw new CredentialError(`${file.fileEnv} 指向的文件是空的`, name);
      const parsed = parseValue(file.definition, content);
      if (!parsed.ok) {
        throw new CredentialError(
          `${file.fileEnv} 指向的文件的内容${problemText(parsed.problem)}`,
          name,
        );
      }
      return content;
    },
  };
}

/** 插件的凭据：取当前设置里插件的项（见 pluginCredentials） */
export function settingsCredentials({
  settings,
  env,
  readFile,
}: {
  settings: Pick<Settings, 'pluginItems' | 'catalog'>;
  env: Env;
  readFile?: (path: string) => string;
}): CredentialSource {
  return pluginCredentials({
    items: () => settings.pluginItems(),
    catalog: settings.catalog,
    env,
    ...(readFile ? { readFile } : {}),
  });
}

/**
 * 这次运行里见过的凭据的值（ADR-0023），只增不减：启动时的、运行中改成的、被换掉的旧值、由文件读来的内容，
 * 连同由凭据算出的主机名。服务层交出去的文字照它抹（见 createServiceLayer 的 secrets）；不短于 minSecretChars
 * 个字符的另交给 forward（洛璃服务里是日志、出错文字共用的那一份秘密）
 */
export type CredentialSecrets = {
  add(value: string | undefined): void;
  /** 记下的全部值 */
  list(): readonly string[];
};

export function createCredentialSecrets(
  forward: (value: string) => void = () => {},
): CredentialSecrets {
  const values = new Set<string>();
  let listed: readonly string[] = [];
  return {
    add(value) {
      if (!value || values.has(value)) return;
      values.add(value);
      listed = [...values];
      if (value.length >= minSecretChars) forward(value);
    },
    list: () => listed,
  };
}

/**
 * 插件的凭据的值都记进 secrets：启动时设置文件里的和环境变量里的（被设置文件盖住的也记），以后每次修改改成的
 * 在写设置文件、生效之前记
 */
export function trackCredentials(
  settings: Pick<Settings, 'pluginItems' | 'catalog' | 'addEffect'>,
  secrets: Pick<CredentialSecrets, 'add'>,
): void {
  const isCredential = (name: string) =>
    settings.catalog.pluginOf(name)?.owner.role === 'credential';
  const record = (items: readonly PluginSettingState[]) => {
    for (const item of items) {
      if (!isCredential(item.name)) continue;
      // 原始值和解析好的值（多行的换行规整过）都记
      for (const value of [item.raw, item.value, item.fallback?.raw, item.fallback?.value]) {
        if (typeof value === 'string') secrets.add(value);
      }
    }
  };
  record(settings.pluginItems());
  settings.addEffect((_after, next) => {
    record(next.plugin);
    return undefined;
  });
}
