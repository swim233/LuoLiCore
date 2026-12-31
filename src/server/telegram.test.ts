import { afterEach, expect, it } from 'vitest';
import { startFakeTelegram } from '../telegram/fake-api.js';
import { testTelegramSettings, testToken } from '../telegram/test-kit.js';
import { createEntrances } from './entrances.js';
import { startTelegramFrontend } from './telegram.js';
import { answer, recordingLogger, scripted, testService } from './test-kit.js';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

it('停好以后撤掉登记过的几样：状态当作没连上，投递方、到点入口没有了，可以重新登记', async () => {
  const api = await startFakeTelegram();
  cleanups.push(() => api.close());
  const service = await testService({
    model: scripted(answer('好的')),
    telegram: { wakeWords: [] },
  });
  cleanups.push(() => service.sessions!.close(0));
  const entrances = createEntrances();
  const frontend = await startTelegramFrontend({
    config: { token: testToken, apiUrl: api.url, settings: () => testTelegramSettings() },
    redact: service.secrets.redact,
    sessions: service.sessions!,
    storage: service.observed,
    logger: recordingLogger().logger,
    live: service.live,
    status: service.status,
    events: service.events,
    entrances,
    deliveries: service.deliveries,
    pollTimeoutSeconds: 1,
  });
  await frontend.caughtUp;
  expect(service.status.status()).toMatchObject({
    telegram: { connected: true },
    assistant: { username: expect.any(String) },
  });
  expect(service.deliveries.has('telegram')).toBe(true);
  const entrance = { accepts: () => true, deliver: () => {} };
  expect(() => entrances.register('telegram', entrance)).toThrow('不可重复登记');

  await frontend.stop();
  frontend.detach();
  expect(service.status.status().telegram.connected).toBe(false);
  expect(service.status.status().assistant).not.toHaveProperty('username');
  expect(service.deliveries.has('telegram')).toBe(false);
  expect(() => entrances.register('telegram', entrance)).not.toThrow();
});
