import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { backupData, backupSources } from './backup-data.js';

// 每天的备份：临时的数据目录，库开着（WAL、还没写回主文件）时备份

const dirs: string[] = [];
const open: DatabaseSync[] = [];
afterEach(() => {
  for (const db of open.splice(0)) db.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'luoli-backup-'));
  dirs.push(dir);
  return dir;
}

/** 建一个 WAL 的库，写一行，连接留着（像核心服务开着时） */
function liveDatabase(path: string, value: string): void {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; CREATE TABLE t (v TEXT)');
  db.prepare('INSERT INTO t VALUES (?)').run(value);
  open.push(db);
}

const rows = (path: string) => {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return db
      .prepare('SELECT v FROM t')
      .all()
      .map((row) => row.v);
  } finally {
    db.close();
  }
};

const mode = (path: string) => statSync(path).mode & 0o777;

describe('备份', () => {
  it('四个库、设置文件、prompts/、plugins/、人设：开着的库也拷得到最新的，拷出来是单个文件；目录 700、文件 600', async () => {
    const data = tempDir();
    const elsewhere = tempDir();
    const to = join(tempDir(), 'backups');
    for (const name of ['luoli', 'web', 'feeds', 'workers', 'location'])
      liveDatabase(join(data, `${name}.db`), name);
    writeFileSync(join(data, 'settings.json'), '{"LUOLI_NAME":"小璃"}');
    mkdirSync(join(data, 'prompts'));
    writeFileSync(join(data, 'prompts', 'summary.md'), '改过的摘要提示词');
    mkdirSync(join(data, 'plugins', 'hello', 'lib'), { recursive: true });
    writeFileSync(join(data, 'plugins', 'package.json'), '{"type":"module"}');
    writeFileSync(join(data, 'plugins', 'hello', 'index.ts'), 'export const name = "hello";');
    writeFileSync(join(data, 'plugins', 'hello', 'lib', 'util.ts'), 'export {};');
    // 插件目录里的相对链接
    symlinkSync('hello', join(data, 'plugins', 'hello-link'));
    // 人设可以在数据目录外面
    writeFileSync(join(elsewhere, 'persona.md'), '测试用的人设');
    // 别的不拷
    liveDatabase(join(data, 'requests.db'), 'requests');
    liveDatabase(join(data, 'search.db'), 'search');
    liveDatabase(join(data, 'telegram.db'), 'telegram');
    mkdirSync(join(data, 'files'));
    writeFileSync(join(data, 'cli-token'), 'token');

    const report = await backupData({
      env: { LUOLI_DB: join(data, 'luoli.db'), LUOLI_PROMPT: join(elsewhere, 'persona.md') },
      to,
      now: new Date('2026-12-18T04:30:00.000Z'),
    });

    const dir = join(to, '20261218-043000');
    expect(report).toEqual({
      dir,
      copied: [
        'luoli.db',
        'web.db',
        'feeds.db',
        'workers.db',
        'location.db',
        'settings.json',
        'prompts/',
        'plugins/',
        'persona.md',
      ],
      skipped: [],
      pruned: [],
    });
    expect(readdirSync(dir).sort()).toEqual([
      'feeds.db',
      'location.db',
      'luoli.db',
      'persona.md',
      'plugins',
      'prompts',
      'settings.json',
      'web.db',
      'workers.db',
    ]);
    expect(rows(join(dir, 'luoli.db'))).toEqual(['luoli']);
    expect(rows(join(dir, 'feeds.db'))).toEqual(['feeds']);
    expect(rows(join(dir, 'workers.db'))).toEqual(['workers']);
    expect(rows(join(dir, 'location.db'))).toEqual(['location']);
    expect(readFileSync(join(dir, 'settings.json'), 'utf8')).toBe('{"LUOLI_NAME":"小璃"}');
    expect(readFileSync(join(dir, 'prompts', 'summary.md'), 'utf8')).toBe('改过的摘要提示词');
    expect(readFileSync(join(dir, 'plugins', 'package.json'), 'utf8')).toBe('{"type":"module"}');
    expect(readFileSync(join(dir, 'plugins', 'hello', 'lib', 'util.ts'), 'utf8')).toBe(
      'export {};',
    );
    // 链接照原样：还是相对的，指向备份里的那一份
    expect(readlinkSync(join(dir, 'plugins', 'hello-link'))).toBe('hello');
    expect(readFileSync(join(dir, 'plugins', 'hello-link', 'index.ts'), 'utf8')).toBe(
      'export const name = "hello";',
    );
    expect(readFileSync(join(dir, 'persona.md'), 'utf8')).toBe('测试用的人设');
    expect(readdirSync(dir).some((file) => file.endsWith('-wal'))).toBe(false);
    expect(mode(to)).toBe(0o700);
    expect(mode(dir)).toBe(0o700);
    for (const file of readdirSync(dir)) {
      const directory = statSync(join(dir, file)).isDirectory();
      expect(mode(join(dir, file))).toBe(directory ? 0o700 : 0o600);
    }
  });

  it('不存在的跳过（第一次部署时还没有库）', async () => {
    const data = tempDir();
    const to = join(tempDir(), 'backups');

    const report = await backupData({ env: { LUOLI_DB: join(data, 'luoli.db') }, to });

    expect(report.copied).toEqual([]);
    expect(report.skipped).toEqual([
      'luoli.db',
      'web.db',
      'feeds.db',
      'workers.db',
      'location.db',
      'settings.json',
      'prompts/',
      'plugins/',
    ]);
    expect(readdirSync(report.dir)).toEqual([]);
  });

  it('人设：没设（或设成空的）时不备份（用的是仓库里的）；设了、文件不在时跳过', async () => {
    const data = tempDir();
    const to = tempDir();
    const env = { LUOLI_DB: join(data, 'luoli.db') };
    const names = (extra: Record<string, string>) =>
      backupSources({ ...env, ...extra }).map((source) => source.path);

    expect(names({})).toHaveLength(8);
    expect(names({ LUOLI_PROMPT: '' })).toEqual(names({}));
    expect(names({ LUOLI_PROMPT: 'data/persona.md' }).at(-1)).toBe('data/persona.md');

    const report = await backupData({
      env: { ...env, LUOLI_PROMPT: join(data, 'persona.md') },
      to,
    });
    expect(report.skipped.at(-1)).toBe('persona.md');
  });

  it('超过保留天数的删掉，没到的、不是备份的名字不动', async () => {
    const data = tempDir();
    const to = tempDir();
    liveDatabase(join(data, 'luoli.db'), 'x');
    for (const name of ['20261210-043000', '20261211-043001', '20261212-000000', 'notes']) {
      mkdirSync(join(to, name));
    }

    const report = await backupData({
      env: { LUOLI_DB: join(data, 'luoli.db') },
      to,
      now: new Date('2026-12-18T04:30:00.000Z'),
      keepDays: 7,
    });

    expect(report.pruned).toEqual(['20261210-043000']);
    expect(readdirSync(to).sort()).toEqual([
      '20261211-043001',
      '20261212-000000',
      '20261218-043000',
      'notes',
    ]);
  });

  it('拷的时候出错：抛错，这次的不留，旧的不删', async () => {
    const data = tempDir();
    const to = tempDir();
    writeFileSync(join(data, 'luoli.db'), '这不是 SQLite 的库'.repeat(100));
    mkdirSync(join(to, '20261201-000000'));

    await expect(
      backupData({
        env: { LUOLI_DB: join(data, 'luoli.db') },
        to,
        now: new Date('2026-12-18T04:30:00.000Z'),
      }),
    ).rejects.toThrow(/^备份 luoli\.db 失败：/);

    expect(readdirSync(to)).toEqual(['20261201-000000']);
  });

  it('路径照核心服务的规矩：各自的环境变量，没设时在主库所在目录下', () => {
    expect(
      backupSources({ LUOLI_DB: '/srv/luoli/data/luoli.db' }).map((source) => source.path),
    ).toEqual([
      '/srv/luoli/data/luoli.db',
      '/srv/luoli/data/web.db',
      '/srv/luoli/data/feeds.db',
      '/srv/luoli/data/workers.db',
      '/srv/luoli/data/location.db',
      '/srv/luoli/data/settings.json',
      '/srv/luoli/data/prompts',
      '/srv/luoli/data/plugins',
    ]);
    expect(
      backupSources({
        LUOLI_DB: '/a/luoli.db',
        LUOLI_WEB_DB: '/b/web.db',
        LUOLI_FEEDS_DB: '/c/feeds.db',
        LUOLI_WORKERS_DB: '/f/workers.db',
        LUOLI_LOCATION_DB: '/g/location.db',
        LUOLI_SETTINGS_FILE: '/d/settings.json',
        LUOLI_PROMPT: '/e/persona.md',
      }).map((source) => source.path),
    ).toEqual([
      '/a/luoli.db',
      '/b/web.db',
      '/c/feeds.db',
      '/f/workers.db',
      '/g/location.db',
      '/d/settings.json',
      '/a/prompts',
      '/a/plugins',
      '/e/persona.md',
    ]);
  });
});
