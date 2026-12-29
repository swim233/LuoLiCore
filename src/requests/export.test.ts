import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  openFileStore,
  openRequestLog,
  openSqliteStorage,
  type NewFile,
  type NewRequest,
} from '../core/index.js';
import { runExport } from './export.js';

// 固定本机时区：输出的 time 按东八区
let originalTz: string | undefined;
beforeAll(() => {
  originalTz = process.env.TZ;
  process.env.TZ = 'Asia/Shanghai';
});
afterAll(() => {
  if (originalTz === undefined) delete process.env.TZ;
  else process.env.TZ = originalTz;
});

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'luolicore-export-'));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

const now = new Date('2026-11-04T10:00:00.000Z');
const hoursAgo = (hours: number) => new Date(now.getTime() - hours * 3_600_000).toISOString();

const red: NewFile = {
  data: Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]),
  mediaType: 'image/png',
};
const dataUrl = (file: NewFile) =>
  `data:${file.mediaType};base64,${Buffer.from(file.data).toString('base64')}`;

const system = { role: 'system', content: '你是测试助手' };
const user = (text: string) => ({ role: 'user', content: text });
const body = (...messages: object[]) =>
  JSON.stringify({ model: 'm', messages: [system, ...messages], stream: true });

function request(fields: Partial<NewRequest>): NewRequest {
  return {
    conversationId: 'missing',
    purpose: 'reply',
    replyId: 'r1',
    step: 1,
    attempt: 1,
    startedAt: hoursAgo(1),
    durationMs: 1200,
    outcome: 'completed',
    body: body(user('你好')),
    response: { status: 200, text: '好', finishReason: 'stop' },
    ...fields,
  };
}

/** 临时目录里的主库、请求记录与文件存储；requests 是要写进请求记录的请求 */
async function fixture(
  build: (ids: { group: string; other: string; cli: string }) => NewRequest[],
) {
  const dir = await tempDir();
  const dbPath = join(dir, 'luoli.db');
  const filesDir = join(dir, 'files');
  const storage = openSqliteStorage(dbPath);
  const group = await storage.createConversation({
    platform: 'telegram',
    platformConversationId: '-1001',
    title: '读书会 Book Club',
  });
  const other = await storage.createConversation({
    platform: 'telegram',
    platformConversationId: '-1002',
    title: '读书会二群',
  });
  const cli = await storage.createConversation({ platform: 'cli' });
  // 标题里写着另一个群的 id：按 id 认出时不该把它也算上
  await storage.createConversation({
    platform: 'telegram',
    platformConversationId: '-1003',
    title: '旧群 -1001 的备份',
  });
  storage.close();
  const fileStore = openFileStore(filesDir);
  const imageUrl = await fileStore.save(red);
  const requestsPath = join(dir, 'requests.db');
  const log = openRequestLog({ path: requestsPath, fileStore, retentionDays: 0 });
  const requests = build({ group, other, cli });
  for (const item of requests) await log.record(item);
  log.close();
  return { dir, dbPath, filesDir, requestsPath, imageUrl, ids: { group, other, cli }, requests };
}

function sink() {
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(String(chunk));
      callback();
    },
  });
  return { stream, text: () => chunks.join('') };
}

/** 跑一次导出：LUOLI_DB 指向 dir 里的主库 */
async function run(dir: string, ...argv: string[]) {
  const stdout = sink();
  const stderr = sink();
  const code = await runExport({
    argv,
    env: { LUOLI_DB: join(dir, 'luoli.db') },
    now,
    stdout: stdout.stream,
    stderr: stderr.stream,
  });
  return { code, stdout: stdout.text(), stderr: stderr.text() };
}

/** 导出的各项 */
async function exported(dir: string, ...argv: string[]) {
  const result = await run(dir, ...argv);
  expect(result.code, result.stderr).toBe(0);
  return JSON.parse(result.stdout) as Array<Record<string, unknown>>;
}

describe('默认范围', () => {
  it('不给时间与回复：只导出最近 24 小时的', async () => {
    const f = await fixture(({ group }) => [
      request({ conversationId: group, replyId: 'old', startedAt: hoursAgo(25) }),
      request({ conversationId: group, replyId: 'edge', startedAt: hoursAgo(24) }),
      request({ conversationId: group, replyId: 'new', startedAt: hoursAgo(1) }),
    ]);

    const result = await run(f.dir);
    const items = JSON.parse(result.stdout) as Array<{ replyId: string }>;

    expect(items.map((item) => item.replyId)).toEqual(['edge', 'new']);
    expect(result.stderr).toBe(
      '导出 2 条请求（最近 24 小时，开始时间 2026-11-03 18:00:00 至 不限），写到标准输出\n',
    );
  });
});

describe('会话', () => {
  async function three() {
    return fixture(({ group, other, cli }) => [
      request({ conversationId: group, replyId: 'g' }),
      request({ conversationId: other, replyId: 'o' }),
      request({ conversationId: cli, replyId: 'c' }),
    ]);
  }
  const replies = (items: Array<Record<string, unknown>>) => items.map((item) => item.replyId);

  it('按会话 id、Telegram 群 id（负数）、标题片段（不分大小写）', async () => {
    const f = await three();

    expect(replies(await exported(f.dir, '--conversation', f.ids.cli))).toEqual(['c']);
    expect(replies(await exported(f.dir, '--conversation', '-1002'))).toEqual(['o']);
    expect(replies(await exported(f.dir, '--conversation', 'book CLUB'))).toEqual(['g']);
  });
});

describe('输出的每一项', () => {
  it('字段与顺序、本机时区的 time、请求体完整拼回', async () => {
    const f = await fixture(({ group }) => [
      request({
        conversationId: group,
        replyId: 'r1',
        step: 2,
        attempt: 3,
        startedAt: '2026-11-04T09:42:52.123Z',
        durationMs: 1240,
        body: body(user('第一句'), { role: 'assistant', content: '嗯' }, user('第二句')),
        response: {
          status: 200,
          text: '好',
          reasoning: '想',
          toolCalls: [{ id: 't1', name: 'fetch', arguments: '{}' }],
          finishReason: 'stop',
          usage: { input: 10, cacheRead: 8, output: 2 },
        },
      }),
    ]);

    const [item] = await exported(f.dir);

    expect(Object.keys(item!)).toEqual([
      'time',
      'conversation',
      'purpose',
      'replyId',
      'step',
      'attempt',
      'durationMs',
      'outcome',
      'request',
      'response',
    ]);
    expect(item).toEqual({
      time: '2026-11-04 17:42:52',
      conversation: { id: f.ids.group, platform: 'telegram', title: '读书会 Book Club' },
      purpose: 'reply',
      replyId: 'r1',
      step: 2,
      attempt: 3,
      durationMs: 1240,
      outcome: 'completed',
      request: JSON.parse(f.requests[0]!.body),
      response: f.requests[0]!.response,
    });
    expect(Object.keys(item!.conversation as object)).toEqual(['id', 'platform', 'title']);
    expect(JSON.stringify(item!.request)).toBe(f.requests[0]!.body);
  });
});

describe('图片', () => {
  it('默认是引用；--embed-images 时与写入的请求体相同；文件缺了时有 missingImages', async () => {
    const withImage = body({
      role: 'user',
      content: [
        { type: 'text', text: '看图' },
        { type: 'image_url', image_url: { url: dataUrl(red) } },
      ],
    });
    const f = await fixture(({ group }) => [request({ conversationId: group, body: withImage })]);

    const [plain] = await exported(f.dir);
    const [embedded] = await exported(f.dir, '--embed-images');
    expect(JSON.stringify(plain!.request)).toContain(f.imageUrl);
    expect(JSON.stringify(plain!.request)).not.toContain(';base64,');
    expect(JSON.stringify(embedded!.request)).toBe(withImage);
    expect(embedded).not.toHaveProperty('missingImages');

    await rm(join(f.filesDir, f.imageUrl.slice('luoli-file:'.length)));
    const [missing] = await exported(f.dir, '--embed-images');
    expect(missing!.missingImages).toEqual([f.imageUrl]);
    expect(Object.keys(missing!).at(-1)).toBe('missingImages');
  });
});

describe('只读', () => {
  it('导出前后两个库文件的内容与修改时间不变', async () => {
    const f = await fixture(({ group }) => [request({ conversationId: group })]);
    const snapshot = async () =>
      Promise.all(
        [f.dbPath, f.requestsPath].map(async (path) => ({
          bytes: await readFile(path),
          mtime: (await stat(path)).mtimeMs,
        })),
      );
    const before = await snapshot();

    await exported(f.dir, '--embed-images');
    await exported(f.dir, '--conversation', '读书会');

    expect(await snapshot()).toEqual(before);
  });
});

describe('写出出错', () => {
  /** 写入先收下（write 返回 true），过一会儿才报错：像磁盘满时的文件 */
  function failingLater() {
    return new Writable({
      highWaterMark: 1 << 20,
      write(_chunk, _encoding, callback) {
        setTimeout(() => callback(new Error('ENOSPC: no space left on device')), 5);
      },
    });
  }

  it('-o 写文件出错：退出码 1，说明原因，不报成功', async () => {
    const f = await fixture(({ group }) => [request({ conversationId: group })]);
    const stdout = sink();
    const stderr = sink();

    const code = await runExport({
      argv: ['-o', join(f.dir, 'out.json')],
      env: { LUOLI_DB: f.dbPath },
      now,
      stdout: stdout.stream,
      stderr: stderr.stream,
      openFile: async () => failingLater(),
    });

    expect(code).toBe(1);
    expect(stderr.text()).toContain(`写出失败（${join(f.dir, 'out.json')}）：ENOSPC`);
    expect(stderr.text()).not.toContain('导出');
    expect(stdout.text()).toBe('');
  });
});
