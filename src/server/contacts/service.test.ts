import { afterEach, describe, expect, it } from 'vitest';
import { createMemoryFileStore } from '../../core/index.js';
import type { ContactEvent } from '../../telegram/contacts.js';
import { createAvatars } from '../avatars.js';
import { recordingLogger } from '../test-kit.js';
import { openWebState } from '../web-state.js';
import { createContacts } from './service.js';
import type { ContactStore } from './store.js';

// 白名单外的人和群的规矩：上限、过期、写库的间隔、移出和升级、头像。真的 web.db（内存里）、真的头像队列，时钟是假的

const second = 1000;
const minute = 60 * second;
const hour = 60 * minute;
const day = 24 * hour;

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

async function setup() {
  let now = Date.parse('2026-12-01T00:00:00.000Z');
  const webState = await openWebState(':memory:', async () => []);
  cleanups.push(() => webState.close());
  const { logger, entries: logs } = recordingLogger();
  /** 写了几次库；broken 时写不进去 */
  const db = { writes: 0, broken: false };
  const store: ContactStore = {
    all: () => webState.contacts.all(),
    save(changes) {
      db.writes++;
      if (db.broken) throw new Error('database is locked');
      webState.contacts.save(changes);
    },
  };
  const avatars = createAvatars({
    webState,
    fileStore: createMemoryFileStore(),
    logger,
    now: () => new Date(now),
  });
  /** 去 Telegram 取过谁的头像，照先后 */
  const fetched: string[] = [];
  avatars.connect('telegram', async ({ id }) => {
    fetched.push(id);
    return { kind: 'none' };
  });
  const start = () =>
    createContacts({ store, avatars: () => avatars, logger, now: () => new Date(now) });
  let contacts = start();
  const iso = () => new Date(now).toISOString();
  return {
    webState,
    logs,
    db,
    avatars,
    fetched,
    iso,
    advance: (ms: number) => {
      now += ms;
    },
    /** 重启：从库里重新读 */
    restart: () => {
      contacts = start();
    },
    report: (...events: ContactEvent[]) => contacts.report(events),
    person: (id: number, name = `人${id}`, username?: string): ContactEvent => ({
      type: 'seen',
      kind: 'person',
      id: String(id),
      name,
      ...(username === undefined ? {} : { username }),
      at: iso(),
    }),
    group: (id: number, name = `群${id}`, previousId?: number): ContactEvent => ({
      type: 'seen',
      kind: 'group',
      id: String(id),
      name,
      at: iso(),
      ...(previousId === undefined ? {} : { previousId: String(previousId) }),
    }),
    left: (id: number, name = `群${id}`): ContactEvent => ({
      type: 'left',
      id: String(id),
      name,
      at: iso(),
    }),
    list: (kind: 'person' | 'group', elsewhere: string[] = []) => contacts.list(kind, elsewhere),
    ids: (kind: 'person' | 'group', elsewhere: string[] = []) =>
      contacts
        .list(kind, elsewhere)
        .filter((record) => !record.gone)
        .map((record) => record.id),
    stored: () => webState.contacts.all().map((record) => record.id),
  };
}

describe('记下来', () => {
  it('同一个人刷屏 1000 条：只写一次库，过了一小时再写一次；名单里的时间总是最近的，第一次的时间不变，重启以后还在', async () => {
    const t = await setup();
    const first = t.iso();
    for (let i = 0; i < 1000; i++) {
      t.report(t.person(1, '小明', '@xiaoming'));
      t.advance(second);
    }
    expect(t.db.writes).toBe(1);
    t.advance(hour);
    t.report(t.person(1, '小明', '@xiaoming'));
    expect(t.db.writes).toBe(2);
    const record = {
      kind: 'person',
      id: '1',
      name: '小明',
      username: '@xiaoming',
      firstAt: first,
      lastAt: t.iso(),
      gone: false,
    };
    expect(t.list('person')).toEqual([record]);
    t.restart();
    expect(t.list('person')).toEqual([record]);
  });

  it('名字和用户名：去掉控制字符、换行、改变文字方向的字符，截到 128 个字符，不切开 emoji；去完是空的写 id', async () => {
    const t = await setup();
    t.report(
      t.person(1, '\u202e小\n明\u0000\u2066 ', '@xiao\u0007ming'),
      t.person(2, '😀'.repeat(200)),
      t.person(3, '\u200f\n'),
    );
    const byId = new Map(t.list('person').map((record) => [record.id, record]));
    expect(byId.get('1')).toMatchObject({ name: '小明', username: '@xiaoming' });
    expect(byId.get('2')!.name).toBe('😀'.repeat(128));
    expect(byId.get('3')!.name).toBe('3');
  });
});

describe('上限和过期', () => {
  it('人最多 500 个，第 501 个来了去掉最久没来的；群最多 100 个，各算各的', async () => {
    const t = await setup();
    for (let id = 1; id <= 500; id++) {
      t.report(t.person(id));
      t.advance(second);
    }
    for (let id = 1; id <= 100; id++) {
      t.report(t.group(-id));
      t.advance(second);
    }
    // 1 又来了：最久没来的是 2
    t.report(t.person(1), t.group(-1));
    t.advance(second);
    expect(t.ids('person')).toHaveLength(500);
    expect(t.ids('group')).toHaveLength(100);
    t.report(t.person(501), t.group(-101));
    const people = t.ids('person');
    expect(people).toHaveLength(500);
    expect(people.slice(0, 2)).toEqual(['501', '1']);
    expect(people).not.toContain('2');
    const groups = t.ids('group');
    expect(groups).toHaveLength(100);
    expect(groups.slice(0, 2)).toEqual(['-101', '-1']);
    expect(groups).not.toContain('-2');
    expect(t.stored()).toHaveLength(600);
    expect(t.stored()).not.toContain('2');
  });

  it('90 天没再来的：取名单时去掉，启动时也去掉', async () => {
    const t = await setup();
    t.report(t.person(1), t.group(-1));
    t.advance(day);
    t.report(t.person(2), t.group(-2));
    t.advance(89 * day - 1);
    expect(t.ids('person')).toEqual(['2', '1']);
    t.advance(1);
    expect(t.ids('person')).toEqual(['2']);
    expect(t.ids('group')).toEqual(['-2']);
    expect(t.stored()).toEqual(['2', '-2']);
    t.advance(day);
    t.restart();
    expect(t.stored()).toEqual([]);
  });
});
