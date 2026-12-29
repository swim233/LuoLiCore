import { expect, it } from 'vitest';
import { type CallSource, type ModelCall } from '../index.js';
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
