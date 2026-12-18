import { readdirSync, readFileSync, rmSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { dataPaths, type Env } from '../../shared/config.js';
import { writeFileAtomic } from '../atomic-file.js';
import { settingDefinitions } from './definitions.js';
import { layoutSettingsFile, type FileLayout } from './layout.js';

/** 没有插件时的排法：原有的 42 项照表里的次序，都在最外层 */
const coreLayout: FileLayout = {
  order: settingDefinitions.map((definition) => definition.name),
  blockOf: () => undefined,
  plugins: [],
};

// 设置文件（ADR-0016）：洛璃服务自己的一个 JSON 对象，键是设置的名字（环境变量名），值是字符串，
// 写法和 .env 里一样；插件的项写在 plugins.<插件名> 那一块里（ADR-0030，见 layout.ts）。启动时读一次，
// 叠在环境变量上面；不盯着文件，手改以后重启才生效。
// 只有洛璃服务写它：先写同目录下的临时文件（权限只有自己能读写），再改名盖过去

/** 设置文件的路径：LUOLI_SETTINGS_FILE，没设（或为空）时是数据库所在目录下的 settings.json */
export function settingsFilePath(env: Env): string {
  return env.LUOLI_SETTINGS_FILE || join(dirname(dataPaths(env).dbPath), 'settings.json');
}

/**
 * 读设置文件的结果：文件不存在时 content 为 undefined（不创建）；读得出、是一个 JSON 对象时是那个对象
 * （键和值还没检查）。读不了、不是合法的 JSON、不是对象时 ok 为 false，problem 是给人看的一句（不带值）
 */
export type SettingsFileRead =
  { ok: true; content?: Readonly<Record<string, unknown>> } | { ok: false; problem: string };

/** 启动时读一次设置文件。开头的 BOM（有的编辑器存文件时会加）去掉再解析 */
export function readSettingsFile(path: string): SettingsFileRead {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { ok: true };
    return { ok: false, problem: `无法读取：${(error as Error).message}` };
  }
  let content: unknown;
  try {
    content = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    return { ok: false, problem: '不是合法的 JSON' };
  }
  if (typeof content !== 'object' || content === null || Array.isArray(content)) {
    return { ok: false, problem: '须为一个 JSON 对象' };
  }
  return { ok: true, content: content as Record<string, unknown> };
}

/**
 * 清掉写设置文件时崩溃留下的临时文件（启动时、读设置文件之前调用）：只删同目录下 `.{设置文件名}.*.tmp`
 * 这个样子的（里面可能有明文的密钥）。目录不存在、删不掉时不管
 */
export function removeStaleTemps(path: string): void {
  const prefix = `.${basename(path)}.`;
  let names: string[];
  try {
    names = readdirSync(dirname(path));
  } catch {
    return;
  }
  for (const name of names) {
    if (name.startsWith(prefix) && name.endsWith('.tmp') && name.length > prefix.length + 4) {
      try {
        rmSync(join(dirname(path), name), { force: true });
      } catch {
        // 删不掉（权限、是目录）：下次再说
      }
    }
  }
}

/**
 * 写设置文件：values 是完整的一份平的（没写的项就是不在文件里），照 layout 分块排好（见 layoutSettingsFile；
 * 不给时是原有的 42 项、都在最外层），两个空格缩进、结尾一个换行；空对象也照写（不删文件）。先写同目录下的
 * 临时文件（权限 0600）、再改名盖过去，原来的文件权限更宽时写完也是 0600；目录不存在时创建。改名以后对所在
 * 目录 fsync 一次（改名本身也落盘；做不到的平台不管）。写失败时抛错，临时文件不留下，原来的文件不动
 */
export async function writeSettingsFile(
  path: string,
  values: Readonly<Partial<Record<string, string>>>,
  layout: FileLayout = coreLayout,
): Promise<void> {
  const text = `${JSON.stringify(layoutSettingsFile(values, layout), null, 2)}\n`;

  await mkdir(dirname(path), { recursive: true });
  await writeFileAtomic(path, text, 0o600);
}
