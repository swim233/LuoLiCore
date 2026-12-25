import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it, onTestFinished } from 'vitest';
import { openSqliteStorage, type CallSource, type ModelCall } from '../index.js';
import { createMemoryStore } from './memory.js';

const call: ModelCall = {
  purpose: 'reply',
  model: 'model-b',
  startedAt: '2026-12-25T01:00:00.000Z',
  durationMs: 900,
  attempts: 3,
  outcome: 'completed',
};
const failed: CallSource = {
  sourceId: 'id-b',
  model: 'model-a',
  attempts: 2,
  failure: 'server',
};
const done: CallSource = { sourceId: 'id-a', model: 'model-b', attempts: 1, inputTokens: 0 };

it('请求过的各家来源照给的先后读回；没报的是没有，报了 0 的是 0', async () => {
  const store = createMemoryStore();
  await store.recordCall({ ...call, sources: [failed, done, failed] });
  await store.recordCall(call);
  const [first, second] = await store.calls();
  expect(first!.sources).toEqual([failed, done, failed]);
  expect(second).not.toHaveProperty('sources');
});

it('库里的先后从 1 数，每次调用各数各的', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'luolicore-call-sources-'));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'luoli.db');
  const storage = openSqliteStorage(path);
  onTestFinished(() => storage.close());
  const store = await storage.openConversation(
    await storage.createConversation({ platform: 'cli' }),
  );
  await store.recordCall({ ...call, sources: [failed, done] });
  await store.recordCall({ ...call, sources: [done] });
  const db = new DatabaseSync(path, { readOnly: true });
  onTestFinished(() => db.close());
  expect(
    db
      .prepare('SELECT position, source_id AS source FROM model_call_sources')
      .all()
      .map((row) => ({ ...row })),
  ).toEqual([
    { position: 1, source: 'id-b' },
    { position: 2, source: 'id-a' },
    { position: 1, source: 'id-a' },
  ]);
});

it('有一家写不进去时整次都不写', async () => {
  const store = createMemoryStore();
  const broken = { ...done, model: null } as unknown as CallSource;
  await expect(store.recordCall({ ...call, sources: [failed, broken] })).rejects.toThrow();
  expect(await store.calls()).toEqual([]);
  await store.recordCall({ ...call, sources: [done] });
  expect(await store.calls()).toMatchObject([{ sources: [done] }]);
});
