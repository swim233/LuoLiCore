import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { chmod, mkdir, open, rename, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { dataPaths, type Env } from '../../shared/config.js';
import { settingDefinitions, type SettingName } from './definitions.js';

// 设置文件（ADR-0016）：洛璃服务自己的一个 JSON 对象，键是设置的名字（环境变量名），值是字符串，
// 写法和 .env 里一样。启动时读一次，叠在环境变量上面；不盯着文件，手改以后重启才生效。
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

/** 启动时读一次设置文件 */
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
    content = JSON.parse(text);
  } catch {
    return { ok: false, problem: '不是合法的 JSON' };
  }
  if (typeof content !== 'object' || content === null || Array.isArray(content)) {
    return { ok: false, problem: '须为一个 JSON 对象' };
  }
  return { ok: true, content: content as Record<string, unknown> };
}

/**
 * 写设置文件：values 是完整的一份（没写的项就是不在文件里），键照表里的次序，两个空格缩进、结尾一个换行；
 * 空对象也照写（不删文件）。先写同目录下的临时文件（权限 0600）、再改名盖过去，原来的文件权限更宽时
 * 写完也是 0600；目录不存在时创建。写失败时抛错，临时文件不留下，原来的文件不动
 */
export async function writeSettingsFile(
  path: string,
  values: Readonly<Partial<Record<SettingName, string>>>,
): Promise<void> {
  const ordered: Record<string, string> = {};
  for (const { name } of settingDefinitions) {
    const value = values[name];
    if (value !== undefined) ordered[name] = value;
  }
  const text = `${JSON.stringify(ordered, null, 2)}\n`;

  const dir = dirname(path);
  await mkdir(dir, { recursive: true });
  const temp = join(dir, `.${basename(path)}.${randomUUID()}.tmp`);
  try {
    const handle = await open(temp, 'wx', 0o600);
    try {
      await handle.writeFile(text, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    // 创建时的权限受 umask 影响，只会更严；这里再设一次，确保是 0600
    await chmod(temp, 0o600);
    await rename(temp, path);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}
