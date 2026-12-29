import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { openFeedsDb, sourceIdentity, type SourceSpec } from './feeds-db.js';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function tempPath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'luoli-feeds-'));
  dirs.push(dir);
  return join(dir, 'feeds.db');
}

const spec: SourceSpec = {
  service: 'qweather',
  endpoint: 'weather_alert',
  params: { longitude: 121.47, latitude: 31.23, localTime: true },
  items: 'alerts',
  key: 'id',
};
/**
 * spec 存在库里的 identity。各版本的库里存的都是这个写法，写死在这里：写法改了而没写迁移时，升级以后找不到旧的来源
 */
const specIdentity =
  '["qweather","weather_alert",[["latitude","31.23"],["localTime","true"],["longitude","121.47"]],"alerts","id"]';
const at = '2026-11-16T12:00:00.000Z';

describe('feeds.db 的来源、动态、谁在盯', () => {
  it('来源：服务、接口、参数（按名字排好、值按文字比）、条目在哪、认新旧都相同的是同一个', () => {
    const feeds = openFeedsDb(':memory:');
    const source = feeds.ensureSource(spec, at);
    const reordered = { latitude: '31.23', localTime: 'true', longitude: '121.47' };

    expect(feeds.ensureSource({ ...spec, params: reordered }, at).id).toBe(source.id);
    expect(sourceIdentity(spec)).toBe(specIdentity);
    expect(sourceIdentity({ ...spec, params: reordered })).toBe(specIdentity);
    for (const other of [
      { ...spec, service: 'other' },
      { ...spec, endpoint: 'weather_now' },
      { ...spec, params: { ...spec.params, lang: 'zh' } },
      { ...spec, items: 'data.alerts' },
      { ...spec, key: 'meta.id' },
    ]) {
      expect(feeds.ensureSource(other, at).id).not.toBe(source.id);
    }
    expect(feeds.source(source.id)).toEqual({
      id: source.id,
      ...spec,
      params: { latitude: 31.23, localTime: true, longitude: 121.47 },
      createdAt: at,
    });
    feeds.close();
  });

  it('动态：同一个编号只存一次，内容变了不更新；按存进来的先后', () => {
    const feeds = openFeedsDb(':memory:');
    const { id } = feeds.ensureSource(spec, at);
    const other = feeds.ensureSource({ ...spec, key: 'other' }, at).id;

    expect(feeds.lastItemId(id)).toBe(0);
    expect(
      feeds.storeItems(
        id,
        [
          { key: 'a', data: '{"v":1}' },
          { key: 'b', data: '{"v":2}' },
        ],
        at,
      ),
    ).toBe(2);
    expect(
      feeds.storeItems(
        id,
        [
          { key: 'a', data: '{"v":"变了"}' },
          { key: 'c', data: '{}' },
        ],
        at,
      ),
    ).toBe(1);
    // 别的来源里同样的编号是另一条
    expect(feeds.storeItems(other, [{ key: 'a', data: '{}' }], at)).toBe(1);

    const items = feeds.items(id);
    expect(items.map(({ key, data }) => [key, data])).toEqual([
      ['a', '{"v":1}'],
      ['b', '{"v":2}'],
      ['c', '{}'],
    ]);
    expect(feeds.lastItemId(id)).toBe(items[2]!.id);
    expect(feeds.itemsAfter(id, items[0]!.id).map(({ key }) => key)).toEqual(['b', 'c']);
    feeds.close();
  });

  it('新建的库直接是最新的版本；比程序新的库打不开，文件不动', () => {
    const path = tempPath();
    openFeedsDb(path).close();
    const created = new DatabaseSync(path, { readOnly: true });
    expect(created.prepare('PRAGMA user_version').get()?.user_version).toBe(5);
    created.close();

    const newer = tempPath();
    const raw = new DatabaseSync(newer);
    raw.exec('PRAGMA user_version = 99');
    raw.close();
    expect(() => openFeedsDb(newer)).toThrow('feeds.db 的版本比程序新（文件为 99，程序支持 5）');
    const after = new DatabaseSync(newer, { readOnly: true });
    expect(after.prepare('PRAGMA user_version').get()?.user_version).toBe(99);
    after.close();
  });
});
