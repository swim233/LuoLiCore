import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, it } from 'vitest';
import { openSqliteStorage } from '../../core/index.js';
import { logsOf, recordingLogger } from '../../core/test-kit.js';
import { closeAll } from '../../net/test-server.js';
import type { ModelSourceAddResponse } from '../types.js';
import { saveSourceNames } from './source-names.js';
import { modelService, waitUntil } from './test-model.js';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  await closeAll();
});

async function setup() {
  const t = await modelService({ routes: {} });
  cleanups.push(t.cleanup);
  const dir = mkdtempSync(join(tmpdir(), 'luolicore-names-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'luoli.db');
  const storage = openSqliteStorage(path);
  cleanups.push(() => storage.close());
  const { logger, entries } = recordingLogger();
  const add = async (name: string) => {
    const { body } = await t.sources('POST', 'model-sources', {
      name,
      baseURL: 'http://b.test/v1',
      models: [{ id: 'model-b' }],
    });
    return (body as ModelSourceAddResponse).id;
  };
  const names = () => {
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      const rows = db.prepare('SELECT id, name FROM model_sources').all();
      return Object.fromEntries(rows.map(({ id, name }) => [id, name]));
    } finally {
      db.close();
    }
  };
  return { ...t, settings: t.parsed.settings, storage, logger, entries, add, names };
}

it('来源的名称记进数据库：启动时记现有的，改名、新加的跟着变，删掉的留着最后的名称', async () => {
  const { settings, storage, logger, sources, add, names } = await setup();
  const spare = await add('备用');
  const [first] = settings.modelSources().sources;
  cleanups.push(saveSourceNames({ settings, storage, logger }));
  await waitUntil(() => names()[spare] === '备用');
  expect(names()).toEqual({ [first.id]: first.name, [spare]: '备用' });

  await sources('PATCH', `model-sources/${spare}`, { name: '夜里用' });
  const third = await add('第三家');
  expect((await sources('DELETE', `model-sources/${spare}`)).status).toBe(200);
  await waitUntil(() => names()[third] === '第三家');
  expect(names()).toEqual({ [first.id]: first.name, [spare]: '夜里用', [third]: '第三家' });
});

it('写不进去只记日志，日志里没有名称', async () => {
  const { settings, storage, logger, entries, add } = await setup();
  await add('b.test 备用');
  storage.close();
  saveSourceNames({ settings, storage, logger })();
  await waitUntil(() => entries.length > 0);
  expect(logsOf(entries, 'model_sources.save_names_failed')).toMatchObject([{ level: 'error' }]);
  expect(JSON.stringify(entries)).not.toContain('b.test');
});
