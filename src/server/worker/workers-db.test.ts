import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { openWorkersDb, type WorkerOrigin, type WorkersDb } from './workers-db.js';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function tempPath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'luoli-workers-'));
  dirs.push(dir);
  return join(dir, 'workers.db');
}

const origin: WorkerOrigin = {
  triggers: [
    { author: { id: 'u1', name: '小明' }, messageId: 'm1', platformMessageId: '42' },
    { author: { name: '小红' }, messageId: 'm2' },
  ],
  fromTask: false,
  decide: false,
  at: '2026-12-22T08:40:00.000Z',
};
const at = (minute: number) => `2026-12-22T09:${String(minute).padStart(2, '0')}:00.000Z`;

let ids = 0;
/** 记一个，minute 是派出的时刻；background 时转到了后台 */
function add(
  db: WorkersDb,
  {
    replyId = 'r1',
    minute = 0,
    background = true,
    given = origin,
    workerId = `w${++ids}`,
  }: {
    replyId?: string;
    minute?: number;
    background?: boolean;
    given?: WorkerOrigin;
    workerId?: string;
  } = {},
): string {
  const { ref } = db.add({
    workerId,
    conversationId: 'c1',
    replyId,
    origin: given,
    instructions: '整理网页',
    startedAt: at(minute),
  });
  if (background) db.toBackground(ref, at(minute + 1));
  return ref;
}

describe('workers.db', () => {
  it('记一个：编号是 6 位小写十六进制，撞上已有的就换；关了再打开都还在', () => {
    const path = tempPath();
    const refs = ['a3f9c2', 'a3f9c2', '0b71de'];
    const db = openWorkersDb(path, { ref: () => refs.shift()! });
    const first = add(db, { background: false });
    const second = add(db);
    expect([first, second]).toEqual(['a3f9c2', '0b71de']);
    db.end(second, at(5), {
      status: 'completed',
      result: '甲是乙',
      usage: { input: 3, output: 1 },
    });
    db.setEvent([second], 'e1');
    db.setTold([second], 'said');
    db.close();

    const reopened = openWorkersDb(path);
    expect(reopened.get('a3f9c2')).toMatchObject({
      ref: 'a3f9c2',
      conversationId: 'c1',
      replyId: 'r1',
      origin,
      instructions: '整理网页',
      status: 'running',
      startedAt: at(0),
    });
    expect(reopened.get('0b71de')).toMatchObject({
      status: 'completed',
      backgroundAt: at(1),
      endedAt: at(5),
      result: '甲是乙',
      usage: { input: 3, output: 1 },
      eventId: 'e1',
      told: 'said',
    });
    expect(reopened.get('ffffff')).toBeUndefined();
    expect(openWorkersDb(':memory:').add({ ...reopened.get('a3f9c2')! }).ref).toMatch(
      /^[0-9a-f]{6}$/,
    );
    reopened.close();
  });

  it('结束只算第一次：已经中止的，后来做完了也不改', () => {
    const db = openWorkersDb(':memory:');
    const ref = add(db);
    expect(db.end(ref, at(3), { status: 'aborted' })).toBe(true);
    expect(db.end(ref, at(4), { status: 'completed', result: '甲' })).toBe(false);
    expect(db.get(ref)).toMatchObject({ status: 'aborted', endedAt: at(3) });
    expect(db.get(ref)!.result).toBeUndefined();
  });

  it('一批是同一次回复派出、转到了后台的；还没说的按回复给，中止的、没转过后台的、还在做的、说过的都不算', () => {
    const db = openWorkersDb(':memory:');
    const fast = add(db, { background: false });
    const [a, b] = [add(db), add(db)];
    const other = add(db, { replyId: 'r2' });
    const stopped = add(db, { replyId: 'r3' });
    const refused = add(db, { replyId: 'r4' });
    db.end(fast, at(1), { status: 'completed', result: '快' });
    expect(db.batch('r1').map(({ ref }) => ref)).toEqual([a, b]);
    expect(db.untold()).toEqual([]);

    db.end(other, at(2), { status: 'failed', result: '请求模型失败' });
    db.end(a, at(3), { status: 'voided' });
    db.end(stopped, at(3), { status: 'aborted' });
    db.end(refused, at(3), { status: 'completed', result: '甲' });
    db.setTold([refused], 'refused');
    expect(db.untold()).toEqual(['r1', 'r2']);
    expect(db.running().map(({ ref }) => ref)).toEqual([b]);

    db.setTold([a], 'said');
    expect(db.untold()).toEqual(['r2']);
  });

  it('清掉早先结束的，还在做的不动', () => {
    const db = openWorkersDb(':memory:');
    const [old, recent, running] = [add(db), add(db), add(db)];
    db.end(old, at(3), { status: 'completed', result: '甲' });
    db.end(recent, at(10), { status: 'aborted' });
    expect(db.prune(at(5))).toBe(1);
    expect([db.get(old), db.get(recent)?.ref, db.get(running)?.ref]).toEqual([
      undefined,
      recent,
      running,
    ]);
  });

  it('过程、存的文件跟着它的 worker 清掉，不管那个 worker 怎么结束的；别的不动', () => {
    const db = openWorkersDb(':memory:');
    const file = {
      name: '甲.md',
      mediaType: 'text/markdown',
      category: 'text',
      bytes: 3,
      send: 'document',
      conversationId: 'c1',
      createdAt: at(1),
    } as const;
    const [failed, aborted] = ['f', 'a'].map((workerId) => add(db, { workerId }));
    const [recent] = ['r', 'x'].map((workerId) => add(db, { workerId }));
    ['f', 'a', 'r', 'x'].forEach((workerId, index) => {
      db.addFile({ ...file, ref: `00000${index}`, workerId });
      db.addStep(workerId, 1, '{}');
      db.addStep(workerId, 2, '{}');
    });
    db.end(failed!, at(3), { status: 'failed', result: '请求模型失败' });
    db.end(aborted!, at(3), { status: 'aborted' });
    db.end(recent!, at(10), { status: 'completed', result: '甲' });

    db.prune(at(5));
    const left = ['f', 'a', 'r', 'x'];
    expect(left.map((workerId) => db.filesOf(workerId).length)).toEqual([0, 0, 1, 1]);
    expect(left.map((workerId) => db.lastStep(workerId))).toEqual([undefined, undefined, 2, 2]);
  });

  it.each([
    [1, 'DROP TABLE worker_files;'],
    [2, ''],
  ])('第 %s 版的库打开就升级，原来的记录都在，没有过程', (version, older) => {
    const path = tempPath();
    const db = openWorkersDb(path);
    const ref = add(db, { workerId: 'w-old', replyId: 'r-old' });
    db.close();
    const raw = new DatabaseSync(path);
    raw.exec(
      `${older} DROP TABLE worker_steps; ALTER TABLE workers DROP COLUMN tool_call_id;
       PRAGMA user_version = ${version}`,
    );
    raw.close();

    const upgraded = openWorkersDb(path);
    expect(upgraded.get(ref)).toMatchObject({ ref, instructions: '整理网页', status: 'running' });
    expect(upgraded.ofReply('r-old').map((worker) => worker.toolCallId)).toEqual([undefined]);
    expect(upgraded.filesOf('w-old')).toEqual([]);
    expect(upgraded.stepsOf('w-old')).toEqual([]);
    upgraded.close();
  });

  it('版本比程序新的、不是数据库的文件打不开', () => {
    const path = tempPath();
    openWorkersDb(path).close();
    const raw = new DatabaseSync(path);
    raw.exec('PRAGMA user_version = 99');
    raw.close();
    expect(() => openWorkersDb(path)).toThrow('workers.db 的版本比程序新');
  });
});
