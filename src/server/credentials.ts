import { readFileSync } from 'node:fs';
import type { Env } from '../shared/config.js';
import { normalizeRaw } from './settings/definitions.js';
import type { Settings } from './settings/settings.js';

// 插件的凭据（ADR-0023）：值取合并以后的设置（设置文件的盖过环境变量）。能由文件给出的凭据（声明了 fileEnv）
// 有两种给法：自己有值时用自己的，不读文件；自己没有值、fileEnv 那个环境变量设了时读那个文件，内容就是值。
// 读文件是核心服务这边的事，插件拿到的就是内容。服务、工具装配时都经这里取凭据

/** 由文件给出的凭据读不了（文件读不了、是空的）。说明里有变量名和错误码，没有路径和内容 */
export class CredentialError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CredentialError';
  }
}

/** 取凭据的口子 */
export type CredentialSource = {
  /** 这一项有没有值：自己有值，或者能由文件给出、那个环境变量设了（这时不读文件） */
  has(name: string): boolean;
  /**
   * 这一项的值：自己有值时是它；能由文件给出的读那个文件（同一个文件只读一次）。没有值时 undefined。
   * 文件读不了、是空的时抛 CredentialError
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
 * 插件的凭据：自己的值取当前设置里插件的那一项；能由文件给出的，自己没有值时读 env 里 fileEnv 指的文件。
 * 文件的内容去掉开头的 BOM、\r\n 换成 \n、去掉首尾空白（同设置的值）
 */
export function settingsCredentials({
  settings,
  env,
  readFile = (path) => readFileSync(path, 'utf8'),
}: {
  settings: Pick<Settings, 'pluginValue' | 'catalog'>;
  /** 启动时的环境变量（fileEnv 只认环境变量） */
  env: Env;
  /** 读文件；测试里可以换 */
  readFile?: (path: string) => string;
}): CredentialSource {
  // 读过的文件：路径 → 内容
  const files = new Map<string, string>();
  const own = (name: string) => {
    const value = settings.pluginValue(name);
    return typeof value === 'string' && value !== '' ? value : undefined;
  };
  const fileOf = (name: string) => {
    const fileEnv = settings.catalog.pluginOf(name)?.fileEnv;
    const path = fileEnv ? normalizeRaw(env[fileEnv]) : undefined;
    return fileEnv && path ? { fileEnv, path } : undefined;
  };
  return {
    has: (name) => own(name) !== undefined || fileOf(name) !== undefined,
    read(name) {
      const value = own(name);
      if (value !== undefined) return value;
      const file = fileOf(name);
      if (!file) return undefined;
      let text = files.get(file.path);
      if (text === undefined) {
        try {
          text = readFile(file.path);
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          throw new CredentialError(`${file.fileEnv} 指向的文件读不了${code ? `（${code}）` : ''}`);
        }
        files.set(file.path, text);
      }
      const content = text
        .replace(/^\uFEFF/, '')
        .replace(/\r\n?/g, '\n')
        .trim();
      if (!content) throw new CredentialError(`${file.fileEnv} 指向的文件是空的`);
      return content;
    },
  };
}
