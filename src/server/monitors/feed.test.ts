import { describe, expect, it } from 'vitest';
import type { Handler } from '../../net/test-server.js';
import { resultNotice } from '../services/tools.js';
import { type FeedLimits } from './feed.js';
import {
  cleanupAfterEach,
  minute,
  monitorService,
  replying,
  servingWith,
  useShanghaiTime,
} from './test-monitors.js';
import { createReadFeedTool } from './tools.js';

// 查动态（read_feed，ADR-0014）：翻看监听任务存下来的条目。时间按上海（UTC+8）；外部服务是本地
// HTTP 服务，经真的服务层；feeds.db 在内存里；定时器用假时钟

useShanghaiTime();
const cleanups = cleanupAfterEach();

/** 一条：编号、标题、级别 */
const item = (id: string, level = 'red') => ({ id, title: `标题 ${id}`, level });

/** 描述：盯 demo 的 search（q=sh），每分钟查一次，条目在 list，认 id，标题 title，给她看 level */
const description = {
  service: 'demo',
  endpoint: 'search',
  params: { q: 'sh' },
  interval_minutes: 1,
  items: 'list',
  key: 'id',
  title: 'title',
  show: ['level'],
  mode: 'record',
};

const red = { field: 'level', op: 'eq', value: 'red' };

async function setup() {
  // 假的外部服务：回 { list: lists[q] }
  const lists: Record<string, unknown[]> = { sh: [] };
  const handler: Handler = (request, response) => {
    const q = new URL(request.url ?? '/', 'http://x').searchParams.get('q') ?? '';
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ list: lists[q] ?? [] }));
  };
  const { layer, feeds, server } = await servingWith(handler);
  const service = await monitorService({ model: replying(), layer, feeds, cleanups });
  /** 查动态；limits 给了时用换小了的上限 */
  const read = (input: unknown, conversationId: string, limits?: FeedLimits) =>
    service.call(createReadFeedTool({ tasks: () => service.tasks, limits }), input, conversationId);
  /** 新建一个网页会话，在里面建监听任务（已有 initial 这几条），开始盯 */
  async function watch(initial: unknown[], fields: Record<string, unknown> = {}) {
    lists.sh = initial;
    const id = await service.observed.createConversation({ platform: 'web' });
    await service.run(
      'create_task',
      { action: '有新的就记一下', kind: 'monitor', monitor: { ...description, ...fields } },
      id,
    );
    service.tasks.start();
    await service.tasks.settled();
    return id;
  }
  return {
    ...service,
    feeds,
    lists,
    read,
    watch,
    requests: () => server.requests.length,
  };
}

/** 结果里给出的序号，按出现的先后 */
const ids = (text: string) =>
  [...text.matchAll(/^序号 (\d+)（/gm)].map((match) => Number(match[1]));

describe('查动态的工具', () => {
  it('按任务现在的 where、title、show：改过以后照新的', async () => {
    const s = await setup();
    const id = await s.watch([item('a'), item('b', 'blue'), item('c')], { where: red });

    expect(await s.read({ task: '#a00001' }, id)).toBe(
      [
        resultNotice,
        '监听任务 #a00001 已保存 3 条。以下 2 条符合监听范围，由新到旧。',
        '---',
        '序号 3（2026-11-09 21:30 获取）：\n标题 c\nlevel: red',
        '',
        '序号 1（2026-11-09 21:30 获取）：\n标题 a\nlevel: red',
        '---',
        '没有更早的条目。',
      ].join('\n'),
    );

    await s.run(
      'update_task',
      {
        task: '#a00001',
        monitor: {
          where: { field: 'level', op: 'eq', value: 'blue' },
          title: 'id',
          show: ['title'],
        },
      },
      id,
    );
    expect(await s.read({ task: '#a00001' }, id)).toBe(
      [
        resultNotice,
        '监听任务 #a00001 已保存 3 条。以下 1 条符合监听范围，由新到旧。',
        '---',
        '序号 2（2026-11-09 21:30 获取）：\nb\ntitle: 标题 b',
        '---',
        '没有更早的条目。',
      ].join('\n'),
    );
  });

  it('limit、before 翻页：接着上一次结尾给的序号往前看，不重不漏，翻到头是「没有更早的条目。」', async () => {
    const s = await setup();
    const keys = Array.from({ length: 25 }, (_, i) => `k${i + 1}`);
    const id = await s.watch(keys.map((key) => item(key)));

    const first = await s.read({ task: '#a00001' }, id);
    expect(first).toContain('监听任务 #a00001 已保存 25 条。以下为最新的 10 条，由新到旧。');
    expect(ids(first)).toEqual([25, 24, 23, 22, 21, 20, 19, 18, 17, 16]);
    expect(first.endsWith('---\n更早的条目：before 填 16。')).toBe(true);

    const second = await s.read({ task: '#a00001', limit: 12, before: 16 }, id);
    expect(second).toContain(
      '监听任务 #a00001 已保存 25 条。以下为序号小于 16 的 12 条，由新到旧。',
    );
    expect(ids(second)).toEqual([15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4]);
    expect(second.endsWith('更早的条目：before 填 4。')).toBe(true);

    // 正好取到最后一条：没有更早的
    const third = await s.read({ task: '#a00001', limit: 3, before: 4 }, id);
    expect(ids(third)).toEqual([3, 2, 1]);
    expect(third.endsWith('---\n没有更早的条目。')).toBe(true);

    // 有 where 时第二行的说法
    await s.run('update_task', { task: '#a00001', monitor: { where: red } }, id);
    const filtered = await s.read({ task: '#a00001', limit: 2, before: 10 }, id);
    expect(filtered).toContain(
      '监听任务 #a00001 已保存 25 条。以下 2 条符合监听范围、序号小于 10，由新到旧。',
    );
    expect(ids(filtered)).toEqual([9, 8]);
  });

  it('已经取消的任务照样能查；别的会话的、不存在的、认不出的：任务不存在；定时任务另有一句', async () => {
    const s = await setup();
    const id = await s.watch([item('a')]);
    await s.run('cancel_task', { task: '#a00001' }, id);
    expect(ids(await s.read({ task: '#a00001' }, id))).toEqual([1]);

    const other = await s.observed.createConversation({ platform: 'web' });
    expect(await s.refused('read_feed', { task: '#a00001' }, other)).toBe('任务不存在');
    expect(await s.refused('read_feed', { task: '#a00099' }, id)).toBe('任务不存在');
    expect(await s.refused('read_feed', { task: '第一个' }, id)).toBe('任务不存在');
    const cli = await s.observed.createConversation({ platform: 'cli' });
    expect(await s.refused('read_feed', { task: '#a00001' }, cli)).toBe('任务不存在');

    await s.run('create_task', { action: '提醒交周报', kind: 'once', at: '2026-11-10 09:00' }, id);
    expect(await s.refused('read_feed', { task: '#a00002' }, id)).toBe(
      '此任务为定时任务，没有保存的条目',
    );
  });

  it('两个任务共用一个来源：比任务早的条目也算；各自按自己的 where', async () => {
    const s = await setup();
    const id = await s.watch([item('a'), item('b', 'blue')]);
    s.lists.sh = [item('c', 'blue'), item('a'), item('b', 'blue')];
    await s.advance(minute);
    await s.run(
      'create_task',
      {
        action: '蓝色的记一下',
        kind: 'monitor',
        monitor: { ...description, where: { field: 'level', op: 'eq', value: 'blue' } },
      },
      id,
    );
    await s.tasks.settled();
    expect(s.feeds.watcher(2)!.sourceId).toBe(s.feeds.watcher(1)!.sourceId);

    expect(ids(await s.read({ task: '#a00001' }, id))).toEqual([3, 2, 1]);
    expect(ids(await s.read({ task: '#a00002' }, id))).toEqual([3, 2]);
  });
});
