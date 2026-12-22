import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { silentLogger } from '../../core/index.js';
import { createRequester } from '../../net/index.js';
import { closeAll, ok, onClose, onlyLoopback, serve } from '../../net/test-server.js';
import { openWorkersDb } from '../worker/workers-db.js';
import { prepareUrls } from './download.js';
import { createSavedFiles } from './saved-files.js';
import { png, samples, utf8 } from './test-files.js';
import type { SavedFile } from './types.js';

// worker 存的文件：存、按编号找、读、清理，和网址混着填时怎么算。工具、结论里怎么列、她怎么发见 worker/files.test.ts

const dirs: string[] = [];
afterEach(async () => {
  await closeAll();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'luoli-saved-files-'));
  dirs.push(dir);
  return dir;
}

const owner = { workerId: 'w1', conversationId: 'c1' };
const note = {
  name: '比较.md',
  mediaType: 'text/markdown',
  category: 'text',
  bytes: 6,
  data: utf8('你好'),
  send: 'document',
} as const;
const cat = {
  name: 'cat.png',
  mediaType: 'image/png',
  category: 'image',
  bytes: 30,
  data: png(800, 600),
  width: 800,
  height: 600,
  send: 'photo',
} as const;

function open(root = tempDir()) {
  const db = openWorkersDb(join(root, 'workers.db'));
  const dir = join(root, 'worker-files');
  return { root, db, dir, saved: createSavedFiles({ dir, db, logger: silentLogger }) };
}

describe('存、找、读', () => {
  it('编号是 6 位小写十六进制，也是文件名；重开以后还在，只有同一个会话找得到', async () => {
    const { root, db, dir, saved } = open();
    const first = await saved.save(owner, cat);
    const second = await saved.save(owner, note);
    expect(first.ref).toMatch(/^[0-9a-f]{6}$/);
    expect(readdirSync(dir).sort()).toEqual([first.ref, second.ref].sort());
    expect(new Uint8Array(readFileSync(join(dir, second.ref)))).toEqual(note.data);
    // 只有核心服务自己的用户读得到
    expect([dir, join(dir, first.ref)].map((path) => statSync(path).mode & 0o777)).toEqual([
      0o700, 0o600,
    ]);
    db.close();

    const again = open(root);
    expect(again.saved.of('w1')).toEqual([first, second]);
    expect(again.saved.find('c1', first.ref)).toEqual(first);
    expect(first).toMatchObject({ name: 'cat.png', width: 800, height: 600, send: 'photo' });
    expect(new Uint8Array((await again.saved.read(first))!)).toEqual(cat.data);
    expect(again.saved.find('c2', first.ref)).toBeUndefined();
    expect(again.saved.find('c1', 'ffffff')).toBeUndefined();
    again.db.close();
  });

  it('文件被删、被截短：读不到', async () => {
    const { dir, saved } = open();
    const [gone, short] = [await saved.save(owner, note), await saved.save(owner, note)];
    rmSync(join(dir, gone.ref));
    truncateSync(join(dir, short.ref), 3);
    expect([await saved.read(gone), await saved.read(short)]).toEqual([undefined, undefined]);
  });

  it('写不进去、记不进库：抛错，不留记录，也不留文件', async () => {
    const { root, db } = open();
    writeFileSync(join(root, 'file'), '');
    const blocked = createSavedFiles({ dir: join(root, 'file'), db, logger: silentLogger });
    await expect(blocked.save(owner, note)).rejects.toThrow();
    expect(db.filesOf('w1')).toEqual([]);

    const dir = join(root, 'other');
    const addFile = () => {
      throw new Error('database is locked');
    };
    const locked = createSavedFiles({ dir, db: { ...db, addFile }, logger: silentLogger });
    await expect(locked.save(owner, note)).rejects.toThrow('database is locked');
    expect(readdirSync(dir)).toEqual([]);
  });
});

it('清理只删没有记录、又放了一天以上的；刚写完还没记的、有记录的、不是编号的都不动', async () => {
  const { dir, saved } = open();
  await saved.sweep();
  expect(existsSync(dir)).toBe(false);

  mkdirSync(dir);
  const kept = await saved.save(owner, note);
  const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000);
  const put = (name: string, hours: number) => {
    writeFileSync(join(dir, name), 'x');
    utimesSync(join(dir, name), hoursAgo(hours), hoursAgo(hours));
  };
  put('0000a1', 25);
  put('0000a2', 23);
  put('README.md', 100);
  utimesSync(join(dir, kept.ref), hoursAgo(1000), hoursAgo(1000));

  await saved.sweep();
  expect(readdirSync(dir).sort()).toEqual(['0000a2', 'README.md', kept.ref].sort());
});

describe('编号和网址混着填', () => {
  const big = (ref: string, megabytes: number): SavedFile => ({
    ref,
    name: `${ref}.pdf`,
    mediaType: 'application/pdf',
    category: 'document',
    bytes: megabytes * 1024 * 1024,
    send: 'document',
  });
  /** files 是这个会话里有的；read 过哪几个记在 read 里 */
  async function prepare(files: SavedFile[], urls: (origin: string) => string[]) {
    const { origin, requests } = await serve(ok(Buffer.from(samples['application/pdf'])));
    const requester = createRequester({ isBlocked: onlyLoopback });
    onClose(() => requester.close());
    const read: string[] = [];
    const result = await prepareUrls(urls(origin), {
      requester,
      saved: {
        find: (ref) => files.find((file) => file.ref === ref),
        read: async ({ ref }) => (read.push(ref), utf8(ref)),
      },
    });
    return {
      files: result.files.map(({ index, name }) => [index, name]),
      failed: result.failed,
      read,
      requests,
    };
  }

  it('照填的先后；带不带 #、大小写都认，同一个只算一个；没有的写明，别的照样准备好', async () => {
    const { files, failed, requests } = await prepare([big('5e1b90', 1)], (origin) => [
      '#5E1B90',
      `${origin}/b.pdf`,
      '5e1b90',
      '#0b71de',
    ]);
    expect(files).toEqual([
      [0, '5e1b90.pdf'],
      [1, 'b.pdf'],
    ]);
    expect(failed).toEqual([{ index: 3, url: '#0b71de', reason: '不存在或已过期' }]);
    expect(requests).toHaveLength(1);
  });

  it('合计照先后一起算：放不下的跳过、不读进内存，后面放得下的照样要', async () => {
    const { files, failed, read } = await prepare(
      [big('00000a', 50), big('00000b', 50), big('00000c', 49)],
      (origin) => [`${origin}/b.pdf`, '#00000a', '#00000b', '#00000c'],
    );
    expect(files.map(([, name]) => name)).toEqual(['b.pdf', '00000a.pdf', '00000c.pdf']);
    expect(failed).toEqual([{ index: 2, url: '#00000b', reason: '超出一次合计 100 MB 的上限' }]);
    expect(read).toEqual(['00000a', '00000c']);
  });
});
