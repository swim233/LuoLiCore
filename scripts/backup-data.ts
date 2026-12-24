import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { basename, join } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import {
  dataPaths,
  dataPluginsDirOf,
  feedsDbPathOf,
  locationDbPathOf,
  promptsDirOf,
  webDbPathOf,
  workersDbPathOf,
  type Env,
} from '../src/shared/config.js';
import { settingsFilePath } from '../src/server/settings/file.js';

// 每天的备份（ADR-0034）：用 SQLite 的在线备份拷主库、web.db、feeds.db、workers.db、location.db，再拷设置文件、数据目录的
// prompts/ 和 plugins/、人设文件（LUOLI_PROMPT 指向的；没设时用的是仓库里的，不用备份），放进备份目录下以时间命名的一个子目录；
// 超过保留天数的子目录删掉。requests.db（最大、只是记录）、search.db（能从主库重建）、telegram.db（丢了只是几张图不补、
// 贴纸重新下载一次）、文件目录和 worker 存的文件不备份（用户定的）。
// 核心服务开着时也能备份：在线备份读的是一个一致的快照，不挡核心服务写。每个库拷完用 quick_check 查一遍，再改成
// 不带 -wal 的单个文件。先写进 .partial 目录，全部成了才改名，中途失败不留半份。文件权限 600、目录 700（同数据）

/** 默认保留几天 */
export const defaultKeepDays = 7;

/** 备份子目录的名字：UTC 时间 20261218-043000 */
const stampPattern = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/;

function stampOf(at: Date): string {
  const iso = at.toISOString();
  return `${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}-${iso.slice(11, 13)}${iso.slice(14, 16)}${iso.slice(17, 19)}`;
}

function timeOfStamp(name: string): number | undefined {
  const match = stampPattern.exec(name);
  if (!match) return undefined;
  const [, y, mo, d, h, mi, s] = match.map(Number) as [number, ...number[]];
  return Date.UTC(y!, mo! - 1, d!, h!, mi!, s!);
}

/**
 * 要备份的几样：照核心服务的规矩算路径（同一份 .env，相对路径按工作目录）；kind 是怎么拷：sqlite 在线备份，file
 * 拷文件，dir 整个目录拷过去
 */
export function backupSources(env: Env): Array<{ path: string; kind: 'sqlite' | 'file' | 'dir' }> {
  return [
    { path: dataPaths(env).dbPath, kind: 'sqlite' },
    { path: webDbPathOf(env), kind: 'sqlite' },
    { path: feedsDbPathOf(env), kind: 'sqlite' },
    { path: workersDbPathOf(env), kind: 'sqlite' },
    { path: locationDbPathOf(env), kind: 'sqlite' },
    { path: settingsFilePath(env), kind: 'file' },
    // 面板里改过的提示词（覆盖目录）、数据目录的插件
    { path: promptsDirOf(env), kind: 'dir' },
    { path: dataPluginsDirOf(env), kind: 'dir' },
    ...(env.LUOLI_PROMPT ? [{ path: env.LUOLI_PROMPT, kind: 'file' as const }] : []),
  ];
}

/** 在线备份一个库，查一遍，改成单个文件 */
async function copyDatabase(source: string, target: string): Promise<void> {
  const db = new DatabaseSync(source, { readOnly: true });
  try {
    // 一步拷完（一次读事务）：分批拷时核心服务一写就要从头再来
    await backup(db, target, { rate: 2 ** 31 - 1 });
  } finally {
    db.close();
  }
  const copy = new DatabaseSync(target);
  try {
    const row = copy.prepare('PRAGMA quick_check').get() as { quick_check?: unknown } | undefined;
    if (row?.quick_check !== 'ok') throw new Error('备份的数据库未通过 quick_check');
    copy.exec('PRAGMA journal_mode = DELETE');
  } finally {
    copy.close();
  }
}

export type BackupReport = {
  /** 这次的备份目录 */
  dir: string;
  /** 拷了的（文件名；目录带 /）、因为不存在跳过的 */
  copied: string[];
  skipped: string[];
  /** 删掉的旧备份（子目录名） */
  pruned: string[];
};

/**
 * 备份一次：to 是备份目录（没有时建，权限 700），now 是「现在」（测试里给定）。不存在的文件跳过（第一次部署时
 * 还没有库）；拷的时候出错抛错，这次的不留，旧的不删
 */
export async function backupData({
  env,
  to,
  now = new Date(),
  keepDays = defaultKeepDays,
}: {
  env: Env;
  to: string;
  now?: Date;
  keepDays?: number;
}): Promise<BackupReport> {
  mkdirSync(to, { recursive: true, mode: 0o700 });
  const name = stampOf(now);
  const dir = join(to, name);
  const partial = `${dir}.partial`;
  rmSync(partial, { recursive: true, force: true });
  mkdirSync(partial, { mode: 0o700 });
  chmodSync(partial, 0o700);
  const copied: string[] = [];
  const skipped: string[] = [];
  try {
    for (const { path, kind } of backupSources(env)) {
      const name = basename(path);
      const file = kind === 'dir' ? `${name}/` : name;
      if (!existsSync(path)) {
        skipped.push(file);
        continue;
      }
      const target = join(partial, name);
      try {
        if (kind === 'sqlite') await copyDatabase(path, target);
        // 链接照原样拷，不跟过去，相对的也不改写成绝对路径（不然备份里的链接指回原来的数据目录，备份不能单独用）；
        // 里面的文件权限照原样（数据目录本来就只有自己能读），外面一层 700
        else if (kind === 'dir') cpSync(path, target, { recursive: true, verbatimSymlinks: true });
        else copyFileSync(path, target);
      } catch (error) {
        throw new Error(`备份 ${file} 失败：${(error as Error).message}`, { cause: error });
      }
      chmodSync(target, kind === 'dir' ? 0o700 : 0o600);
      copied.push(file);
    }
    // 同一秒里又备份了一次（手动连着两次）：后一次盖掉前一次
    rmSync(dir, { recursive: true, force: true });
    renameSync(partial, dir);
  } catch (error) {
    rmSync(partial, { recursive: true, force: true });
    throw error;
  }

  // 超过保留天数的删掉；别的（不是这个格式的名字）不动
  const pruned: string[] = [];
  const oldest = now.getTime() - keepDays * 24 * 60 * 60_000;
  for (const entry of readdirSync(to)) {
    const time = timeOfStamp(entry);
    if (time !== undefined && time < oldest) {
      rmSync(join(to, entry), { recursive: true, force: true });
      pruned.push(entry);
    }
  }
  return { dir, copied, skipped, pruned };
}
