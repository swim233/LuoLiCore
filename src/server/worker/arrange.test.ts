import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { defineTool, ToolError, type ToolDefinition } from '../../core/index.js';
import { ok, serve } from '../../net/test-server.js';
import { fakeService } from '../services/test-services.js';
import { canDispatch } from '../settings/runtime.js';
import { fakeClock, openPanel, waitUntil } from '../test-kit.js';
import type {
  ChatChunk,
  Hello,
  LiveEvent,
  LiveTool,
  MessagesResponse,
  SettingsResponse,
} from '../types.js';
import { lookupsOver, lookupsPerReply, lookupsSpent, skippedLookup } from './lookups.js';
import {
  alice,
  background,
  bob,
  call,
  cleanUp,
  dispatch,
  held,
  namesOf,
  onCleanup,
  outputsOf,
  plain,
  say,
  scripted,
  setup,
} from './test-workers.js';
import { deliverText } from './tool.js';

// 能分派 worker 时她自己的工具：服务的工具归 worker，建任务、改任务换一种写法，自己搜索、读网页有次数。这一次没有
// run_worker 时（开关、钩子）全和现在一样

afterEach(cleanUp);

type CallOptions = ReturnType<Awaited<ReturnType<typeof setup>>['requests']>['main'][number];

const workerOnly = ['read_docs', 'call_service', 'try_monitor'];
const saving = ['save_file', 'save_text_file'];
const lookup = (ran: string[] = []): ToolDefinition[] => [
  plain('web_search', () => (ran.push('web_search'), '搜到了')),
  plain('fetch', () => (ran.push('fetch'), '读到了')),
];

/** 请求里的一个工具的定义 */
const toolOf = (options: CallOptions | undefined, name: string) => {
  const found = options?.tools?.find((tool) => tool.name === name);
  if (found?.type !== 'function') throw new Error(`请求里没有 ${name}`);
  return found;
};
/** 参数结构里有哪些字段 */
const fieldsOf = (options: CallOptions | undefined, name: string) =>
  Object.keys(toolOf(options, name).inputSchema.properties ?? {});

/** 装一套、回复一次（她派一个 worker），给出她和 worker 的第一次请求 */
async function first(options: Omit<Parameters<typeof setup>[0], 'model'> = {}) {
  const model = scripted({ main: [dispatch({ instructions: '查甲' })] });
  const s = await setup({ model, tools: lookup(), services: [fakeService()], ...options });
  await s.round();
  const { main, workers } = s.requests();
  return { ...s, main: main[0]!, worker: workers[0] };
}

const off = { LUOLI_WORKER: 'off' };

describe('服务的工具归 worker', () => {
  it('她没有读文档、调服务、测试监听，别的都在、次序不变；worker 的和关着时她的逐字相同', async () => {
    const { main: before } = await first({ env: off });
    const { main, worker } = await first();

    expect(namesOf(before)).toEqual(expect.arrayContaining(workerOnly));
    expect(namesOf(main)).toEqual([
      ...namesOf(before).filter((name) => !workerOnly.includes(name)),
      'run_worker',
      'stop_worker',
    ]);
    expect(worker!.tools!.filter(({ name }) => !saving.includes(name))).toEqual(
      before.tools!.filter(({ name }) => !['send_file', 'send_text_file'].includes(name)),
    );
    // 除了建任务、改任务、发送文件，两边都有的也逐字相同
    const swapped = ['run_worker', 'stop_worker', 'create_task', 'update_task', 'send_file'];
    const same = main.tools!.filter(({ name }) => !swapped.includes(name));
    expect(same).toEqual(
      before.tools!.filter(({ name }) => namesOf({ ...main, tools: same }).includes(name)),
    );
  });

  it('她建不了监听任务，还能改监听任务；工具的定义里都不提她没有的工具', async () => {
    const { main, worker } = await first();

    expect(fieldsOf(main, 'create_task')).toEqual(
      fieldsOf(worker, 'create_task').filter((name) => name !== 'monitor'),
    );
    const kinds = (options: CallOptions | undefined) =>
      (toolOf(options, 'create_task').inputSchema.properties!.kind as { enum: string[] }).enum;
    expect(kinds(worker)).toEqual([...kinds(main), 'monitor']);
    expect(fieldsOf(main, 'update_task')).toEqual(fieldsOf(worker, 'update_task'));
    for (const name of ['create_task', 'update_task']) {
      expect(toolOf(main, name).description).toContain('run_worker');
      expect(toolOf(worker, name).description).not.toContain('run_worker');
    }
    expect(JSON.stringify(main.tools)).not.toMatch(new RegExp(workerOnly.join('|')));
  });

  it('她的 send_file 讲怎么发 worker 保存的文件，摘要用的是同一份工具；关着时她的工具一句都不提 worker', async () => {
    const { main: before } = await first({ env: off });
    const { main, conversation, requests } = await first();
    expect(await conversation.compact({ by: alice.author })).toMatchObject({ result: 'compacted' });
    expect(requests().main.at(-1)!.tools).toEqual(main.tools);

    const description = (options: CallOptions) => JSON.stringify(toolOf(options, 'send_file'));
    expect(description(main)).toContain('发送 worker 保存的文件时，填写文件的编号。');
    expect(description(main)).toContain('或 worker 保存的文件的编号（如 #5e1b90）');
    // 讲以文件交付的那一份分派工具（什么时候有见 files.test.ts），末尾照旧列着服务
    const lines = toolOf(main, 'run_worker').description!.split('\n');
    expect(lines).toContain(deliverText);
    expect(lines.at(-1)).toMatch(/^- demo（/);
    expect(toolOf(main, 'send_text_file')).toEqual(toolOf(before, 'send_text_file'));
    expect(JSON.stringify(before.tools)).not.toContain('worker');
  });

  it('一个服务都没安装：两边都没有服务的工具，建任务、改任务和关着时一样', async () => {
    const { main: before } = await first({ services: [], env: off });
    const { main } = await first({ services: [] });

    const others = (options: CallOptions) =>
      options.tools!.filter(({ name }) => name !== 'send_file');
    expect(others(main).slice(0, -2)).toEqual(others(before));
    expect(namesOf(main).slice(-2)).toEqual(['run_worker', 'stop_worker']);
    expect(toolOf(main, 'send_file').description).toContain('worker');
  });

  it('「测试监听」关着：两边的建任务、改任务都没有监听的部分；读文档、调服务仍归 worker', async () => {
    const env = { LUOLI_TOOL_TRY_MONITOR: 'off' };
    const { main: before } = await first({ env: { ...off, ...env } });
    const { main, worker } = await first({ env });

    expect(namesOf(main)).toEqual([
      ...namesOf(before).filter((name) => !workerOnly.includes(name)),
      'run_worker',
      'stop_worker',
    ]);
    expect(namesOf(worker)).toEqual(expect.arrayContaining(['read_docs', 'call_service']));
    expect(namesOf(worker)).not.toContain('try_monitor');
    for (const name of ['create_task', 'update_task']) {
      expect(toolOf(main, name)).toEqual(toolOf(before, name));
      expect(toolOf(worker, name)).toEqual(toolOf(before, name));
    }
  });

  it('它们自己的开关管 worker 有没有', async () => {
    const { main, worker } = await first({ env: { LUOLI_TOOL_CALL_SERVICE: 'off' } });

    expect(namesOf(main)).not.toContain('call_service');
    expect(namesOf(worker)).toContain('read_docs');
    expect(namesOf(worker)).not.toContain('call_service');
  });

  it.each([
    ['都开着', {}, ['create_task', 'update_task', 'send_file', 'run_worker']],
    ['一个服务都没安装', { services: [] }, ['send_file', 'run_worker']],
    ['「测试监听」关着', { env: { LUOLI_TOOL_TRY_MONITOR: 'off' } }, ['send_file', 'run_worker']],
    [
      '不能发文本文件：分派的说明不讲交付文件',
      { env: { LUOLI_TOOL_SEND_TEXT_FILE: 'off' } },
      ['create_task', 'update_task', 'send_file'],
    ],
    ['不能分派', { env: off }, []],
  ])('设置接口给的说明和真的发出去的逐字相同（%s）', async (_name, options, swapped) => {
    const described = async (s: Pick<Awaited<ReturnType<typeof setup>>, 'service'>) => {
      const response = await s.service.request('/api/settings');
      return new Map(
        ((await response.json()) as SettingsResponse).tools.map((row) => [row.name, row]),
      );
    };
    const s = await first(options);
    const rows = await described(s);
    const sent = (request: CallOptions | undefined) =>
      new Map(
        (request?.tools ?? [])
          .filter(({ name }) => !saving.includes(name))
          .map(({ name }) => [name, toolOf(request, name).description]),
      );
    const [hers, workers] = [sent(s.main), sent(s.worker)];
    for (const name of new Set([...hers.keys(), ...workers.keys()])) {
      const [own, other] = [hers.get(name), workers.get(name)];
      expect([name, rows.get(name)!.description, rows.get(name)!.workerDescription]).toEqual([
        name,
        own ?? other,
        own === undefined || own === other ? undefined : other,
      ]);
    }

    // 换成了她自己那一份的正好是这几个
    const { service, patch } = await setup({
      model: scripted({ main: [] }),
      tools: lookup(),
      services: [fakeService()],
      ...options,
    });
    await patch({ LUOLI_WORKER: false });
    const before = await described({ service });
    expect([...before.values()].filter((row) => row.workerDescription)).toEqual([]);
    expect(
      [...hers.keys()].filter(
        (name) => rows.get(name)!.description !== before.get(name)!.description,
      ),
    ).toEqual(swapped);
    // 自己的开关关着的照样给，是开了以后的样子
    await patch({ LUOLI_WORKER: null, LUOLI_TOOL_CREATE_TASK: false });
    expect((await described({ service })).get('create_task')).toMatchObject({
      enabled: false,
      description: rows.get('create_task')!.description,
    });
  });

  it('历史里以前的服务调用照旧呈现', async () => {
    const model = scripted({
      main: [call(['read_docs', { doc: 'demo' }]), say('读完了')],
    });
    const { round, patch, requests } = await setup({
      model,
      services: [fakeService()],
      env: off,
    });
    await round();
    await round();
    await patch({ LUOLI_WORKER: true });
    await round();

    // 前三次是开关关着时的两次回复，最后一次开着
    const [, , before, after] = requests().main;
    expect(JSON.stringify(before!.prompt)).toContain('demo 的总说明');
    // 第一条是 system：能分派时多一句
    expect(after!.prompt.slice(1, before!.prompt.length)).toEqual(before!.prompt.slice(1));
  });
});

describe('这一次没有 run_worker 时和现在一样', () => {
  const many = Array.from({ length: lookupsPerReply + 1 }, (): [string, unknown] => [
    'web_search',
    {},
  ]);
  const cases: Array<[string, Omit<Parameters<typeof setup>[0], 'model'>]> = [
    ['总开关关着', { env: off }],
    ['它自己的开关关着', { env: { LUOLI_TOOL_RUN_WORKER: 'off' } }],
    ['回复前的钩子去掉了它', { removeTools: ['run_worker'] }],
  ];
  it.each(cases)('%s：服务的工具、原来的说明都在，搜索的次数不限', async (_name, options) => {
    const { main: before } = await first({ env: off });
    const ran: string[] = [];
    const model = scripted({ main: [call(...many)] });
    const { round, requests } = await setup({
      model,
      tools: lookup(ran),
      services: [fakeService()],
      ...options,
    });
    const reply = await round();

    expect(requests().main[0]!.tools).toEqual(before.tools);
    expect(ran).toHaveLength(many.length);
    expect(outputsOf(reply)).toEqual(many.map(() => '搜到了'));
  });

  it('钩子看得到只归 worker 的工具，去掉的 worker 也没有；她的照旧', async () => {
    let seen: readonly string[] = [];
    const { main, worker } = await first({
      hook: async ({ tools }) => {
        seen = tools;
        return { removeTools: ['call_service'] };
      },
    });

    expect(seen).toEqual(expect.arrayContaining([...workerOnly, 'run_worker']));
    expect(namesOf(main)).not.toContain('read_docs');
    expect(namesOf(worker)).toContain('read_docs');
    expect(namesOf(worker)).not.toContain('call_service');
  });
});

describe('条件成立的监听：叫她怎么看当前的数据', () => {
  const own = '可用 run_worker 交给 worker 获取当前数据查看';
  const direct = /call_service 获取/;
  /** 逐小时的降水量，一项一个条目 */
  const hours = (...rain: number[]) => JSON.stringify({ hours: rain.map((r, i) => ({ i, r })) });
  const raining = hours(1, 1, 1, 1, 1, 1, 1);
  const monitor = {
    service: 'demo',
    endpoint: 'search',
    interval_minutes: 1,
    trigger: 'match',
    items: 'hours',
    where: { field: 'r', op: 'gt', value: 0 },
    title: 'i',
    show: ['r'],
    mode: 'record',
  };
  const readFeed: [string, unknown] = ['read_feed', { task: '#a00001' }];

  it('能分派时，事件、她修改任务和查看动态的结果都换成交给 worker；worker 自己调的照旧', async () => {
    let body = raining;
    const { origin } = await serve((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(body);
    });
    const clock = fakeClock('2026-12-22T10:00:00+08:00');
    const model = scripted({
      main: [
        dispatch({ instructions: '建监听' }),
        call(readFeed, ['update_task', { task: '#a00001', monitor: { rearm_minutes: 1 } }]),
        call([
          'update_task',
          { task: '#a00001', monitor: { where: { ...monitor.where, value: 0.5 } } },
        ]),
        say('好'),
        call(readFeed),
        say('好'),
        call(readFeed),
      ],
      workers: {
        建监听: [
          call(['create_task', { action: '提醒', kind: 'monitor', monitor }]),
          call(readFeed),
        ],
      },
    });
    const s = await setup({ model, services: [fakeService({ baseUrl: origin })], clock });
    const reply = await s.round();

    const inWorker = JSON.stringify(s.requests().workers.at(-1)!.prompt);
    expect(inWorker.match(new RegExp(direct, 'g'))).toHaveLength(2);
    expect(inWorker).not.toContain('run_worker');
    const [, feed, , updated] = outputsOf(reply);
    for (const output of [feed, updated]) {
      expect(output).toContain(own);
      expect(output).not.toMatch(direct);
    }

    // 不成立一分钟、再成立，触发一次；给出这次事件的正文
    s.service.tasks!.start();
    const trigger = async () => {
      for (const next of [hours(0), hours(0), hours(0), raining]) {
        body = next;
        clock.advance(60_000);
        await s.service.tasks!.settled();
      }
      const event = (await s.store.list()).findLast(({ metadata }) => metadata?.event);
      return JSON.stringify(event?.parts);
    };
    const dispatching = await trigger();
    expect(dispatching).toContain(own);
    expect(dispatching).not.toMatch(direct);

    // 它自己的开关关着：不会给 run_worker，照旧
    await s.patch({ LUOLI_TOOL_RUN_WORKER: false });
    const plainEvent = await trigger();
    expect(plainEvent).toBe(dispatching.replace(own, '可用 call_service 获取当前数据查看'));
    expect(outputsOf(await s.round())[0]).toMatch(direct);

    // 又能分派、「测试监听」关着：她仍没有调服务，查看动态的结果照换
    await s.patch({ LUOLI_TOOL_RUN_WORKER: null, LUOLI_TOOL_TRY_MONITOR: false });
    expect(outputsOf(await s.round())[0]).toContain(own);
  });

  it('只看总开关和它自己的开关', async () => {
    for (const [env, expected] of [
      [{}, true],
      [off, false],
      [{ LUOLI_TOOL_RUN_WORKER: 'off' }, false],
    ] as const) {
      const { settings } = await setup({ model: scripted({ main: [] }), env });
      expect(canDispatch(settings)()).toBe(expected);
    }
  });
});

describe(`自己搜索、读网页合计 ${lookupsPerReply} 次`, () => {
  const spent = lookupsSpent(lookupsPerReply);
  const over = lookupsOver(lookupsPerReply);
  const search: [string, unknown] = ['web_search', {}];
  const read: [string, unknown] = ['fetch', {}];

  it('第一步就发 4 个：一个都不执行，照正常的结果返回，同一步里别的工具照常；不占次数，接着查 2 个照常', async () => {
    const ran: string[] = [];
    const model = scripted({
      main: [call(search, read, ['alpha', {}], search, read), call(search, read)],
    });
    const { round, store, service, requests } = await setup({
      model,
      tools: [...lookup(ran), plain('alpha')],
    });
    const reply = await round();

    expect(ran).toEqual(['web_search', 'fetch']);
    expect(outputsOf(reply)).toEqual([over, over, 'alpha 的结果', over, over, '搜到了', '读到了']);
    expect(reply.parts.filter((part) => 'toolCallId' in part)).toEqual(
      Array(7).fill(expect.objectContaining({ state: 'output-available' })),
    );
    expect((await store.toolCalls()).map(({ outcome }) => outcome)).toEqual(
      Array(7).fill('completed'),
    );
    const logged = service.entries.filter(({ msg }) => msg === 'reply.lookup_limited');
    expect(logged.map(({ level, fields }) => [level, fields.tool, fields.replyId])).toEqual(
      ['web_search', 'fetch', 'web_search', 'fetch'].map((tool) => ['info', tool, reply.id]),
    );

    // 下一次回复里照样看得到那句话
    await round();
    expect(JSON.stringify(requests().main.at(-1)!.prompt)).toContain(over);
  });

  it('查过 2 次再一起发 2 个：都不执行；接着查 1 个（另有别的工具，不数进去）照常，正好查满；再查才说已经满了。日志分得开', async () => {
    const ran: string[] = [];
    const model = scripted({
      main: [call(search, read), call(read, search), call(read, ['alpha', {}]), call(search)],
    });
    const { round, service } = await setup({ model, tools: [...lookup(ran), plain('alpha')] });

    expect(outputsOf(await round())).toEqual([
      '搜到了',
      '读到了',
      over,
      over,
      '读到了',
      'alpha 的结果',
      spent,
    ]);
    expect(ran).toEqual(['web_search', 'fetch', 'fetch']);
    expect(
      service.entries
        .filter(({ msg }) => msg === 'reply.lookup_limited')
        .map(({ fields: { limit, used, asked } }) => ({ limit, used, asked })),
    ).toEqual([
      { limit: 3, used: 2, asked: 2 },
      { limit: 3, used: 2, asked: 2 },
      { limit: 3, used: 3, asked: 1 },
    ]);
  });

  it('分几步：出错的算一次，参数不合结构的、别的工具不算；下一次回复从 0 数', async () => {
    const ran: string[] = [];
    const tools = [
      defineTool({
        name: 'web_search',
        description: '搜索',
        input: z.object({ query: z.string() }),
        execute: async ({ query }) => {
          ran.push(query);
          if (query === '坏') throw new ToolError('搜索出错');
          return '搜到了';
        },
      }),
      plain('alpha'),
    ];
    const search = (query: unknown): [string, unknown] => ['web_search', { query }];
    const model = scripted({
      main: [
        call(search('坏'), search(1)),
        call(search('二'), ['alpha', {}]),
        call(search('三')),
        call(search('四')),
        say('先这样'),
        call(search('五')),
      ],
    });
    const { round } = await setup({ model, tools });

    const reply = await round();
    expect(ran).toEqual(['坏', '二', '三']);
    expect(outputsOf(reply)).toEqual([
      '搜索出错',
      expect.any(String),
      '搜到了',
      'alpha 的结果',
      '搜到了',
      spent,
    ]);
    expect(outputsOf(await round())).toEqual(['搜到了']);
  });

  it('worker 不限，也不算进她的次数', async () => {
    const ran: string[] = [];
    const model = scripted({
      main: [
        call(search, ['run_worker', { instructions: '查甲' }]),
        call(search, search),
        call(search),
      ],
      workers: { 查甲: [call(search, search, search, search, search)] },
    });
    const { round, requests } = await setup({ model, tools: lookup(ran) });
    const reply = await round();

    expect(ran).toHaveLength(8);
    expect(JSON.stringify(requests().workers.at(-1)!.prompt)).not.toContain('上限');
    expect(outputsOf(reply).filter((output) => output === '搜到了')).toHaveLength(3);
    expect(outputsOf(reply).at(-1)).toBe(spent);
  });
});

describe('被拦下的那次给界面看', () => {
  it('历史、刚连上的现场、tool-end、对话的流都写明没有执行，摘要只按参数；正常的、正文里恰好有这句话的不带', async () => {
    const over = lookupsOver(lookupsPerReply);
    const busy = held();
    const search = defineTool({
      name: 'web_search',
      description: '搜索',
      input: z.object({ query: z.string() }),
      summary: ({ input, output }) =>
        output === undefined ? input.query : `${input.query} · ${String(output).length} 个字`,
      execute: ({ query }) => (query === '像' ? `网页里写着：${over}` : '搜到了'),
    });
    const ask = (query: string): [string, unknown] => ['web_search', { query }];
    const s = await background(
      {
        main: [
          call(ask('一'), ask('像')),
          call(ask('三'), ask('四'), ['echo', {}]),
          call(['busy', {}]),
          say('先这样'),
        ],
      },
      { tools: [search, plain('echo', () => over), plain('busy', busy.step)] },
    );
    const panel = await openPanel(s.service.request, onCleanup);
    const response = await s.open();
    const body = response.text();
    await waitUntil(busy.reached);
    const late = await openPanel(s.service.request, onCleanup);
    busy.open();
    const chunks = (await body)
      .split('\n\n')
      .flatMap((line) =>
        line.startsWith('data: {') ? [JSON.parse(line.slice(6)) as ChatChunk] : [],
      );
    await waitUntil(s.idle);

    type Shown = { summary?: string; skipped?: unknown };
    const view = (items: Shown[]) => items.map(({ summary, skipped }) => [summary, skipped]);
    const expected = [
      ['一 · 3 个字', undefined],
      [`像 · ${over.length + 6} 个字`, undefined],
      ['三', { limit: lookupsPerReply }],
      ['四', { limit: lookupsPerReply }],
      // 别的工具的结果恰好是这句话
      [undefined, undefined],
    ];
    const { messages } = (await (
      await s.service.request(`/api/conversations/${s.id}/messages`)
    ).json()) as MessagesResponse;
    expect(view(Object.values(messages.at(-1)!.tools).slice(0, 5))).toEqual(expected);
    const live = (late.received[0]!.data as Hello).live.replies[0]!.parts;
    expect(view(live.filter((part): part is LiveTool => part.type === 'tool').slice(0, 5))).toEqual(
      expected,
    );
    const ended = panel
      .of<LiveEvent>('live')
      .filter((event) => event.type === 'tool-end')
      .slice(0, 5);
    expect(view(ended)).toEqual(expected);
    expect(ended[3]).toMatchObject({ ok: true });
    // 每次调用两段：调用时、完成时；两步各两次
    const summaries = chunks.flatMap((chunk) =>
      chunk.type === 'data-tool-summary' ? [chunk.data] : [],
    );
    expect(view(summaries)).toEqual([
      ['一', undefined],
      ['像', undefined],
      ...expected.slice(0, 2),
      ['三', undefined],
      ['四', undefined],
      ...expected.slice(2, 4),
    ]);
  });

  it('次数照存着的那句话；别的工具、多一个字都不算', () => {
    expect(skippedLookup('fetch', lookupsSpent(5))).toEqual({ limit: 5 });
    expect(skippedLookup('fetch', lookupsOver(5))).toEqual({ limit: 5 });
    // 历史里存着的原文：以后改了字，这两句也要照样认得
    for (const said of [
      '本次回复自行搜索、读取网页已达 3 次上限，此次未执行。仍需查询的部分请用 run_worker 分派，并在工作说明中写明已查到的内容。',
      '本次回复最多自行搜索、读取网页 3 次，这一步会超出上限，均未执行。请用 run_worker 分派，并在工作说明中写明已查到的内容。',
    ]) {
      expect(skippedLookup('web_search', said)).toEqual({ limit: 3 });
    }
    for (const [tool, output] of [
      ['run_worker', lookupsSpent(3)],
      ['fetch', `${lookupsSpent(3)}\n`],
      ['fetch', `网页里写着：${lookupsOver(3)}`],
      ['fetch', { text: lookupsOver(3) }],
      ['fetch', undefined],
    ] as const) {
      expect(skippedLookup(tool, output)).toBeUndefined();
    }
  });
});

describe('worker 创建监听', () => {
  const monitor = {
    service: 'demo',
    endpoint: 'search',
    interval_minutes: 10,
    items: 'list',
    key: 'id',
    title: 'title',
    show: ['id'],
    mode: 'reply',
  };
  const watch = (action: string): [string, unknown] => [
    'create_task',
    { action, kind: 'monitor', monitor },
  ];
  const withServer = async () => {
    const { origin } = await serve(ok('{"list":[]}', { 'content-type': 'application/json' }));
    return [fakeService({ baseUrl: origin })];
  };

  it('先测试再创建，创建人是触发这次回复的人；她接着改间隔', async () => {
    const model = scripted({
      main: [
        dispatch({ instructions: '建监听' }),
        call(['update_task', { task: '#a00001', monitor: { interval_minutes: 20 } }]),
      ],
      workers: { 建监听: [call(['try_monitor', { monitor }]), call(watch('有新的就告诉 Alice'))] },
    });
    const { round, service, id, store } = await setup({ model, services: await withServer() });
    await round();

    const [created] = await service.storage.listTasks({ conversationId: id });
    expect(created).toMatchObject({
      schedule: { kind: 'monitor', monitor: { interval_minutes: 20 } },
      source: { author: alice.author, messageId: 'm1' },
    });
    expect((await store.toolCalls()).map(({ tool, outcome }) => [tool, outcome]).sort()).toEqual([
      ['create_task', 'completed'],
      ['run_worker', 'completed'],
      ['try_monitor', 'completed'],
      ['update_task', 'completed'],
    ]);
  });

  it('几个人一起触发：写了是谁要求的，创建人就是那个人；没写时 worker 里照旧要写明', async () => {
    const model = scripted({
      main: [dispatch({ instructions: '建监听', requested_by: 'u-bob' }, { instructions: '没写' })],
      workers: { 建监听: [call(watch('告诉 Bob'))], 没写: [call(watch('告诉谁'))] },
    });
    const { round, service, id, store } = await setup({ model, services: await withServer() });
    await round({ triggers: [alice, bob] });

    const tasks = await service.storage.listTasks({ conversationId: id });
    expect(tasks.map(({ action, source }) => [action, source.author.name])).toEqual([
      ['告诉 Bob', 'Bob'],
    ]);
    const creating = (await store.toolCalls()).filter(({ tool }) => tool === 'create_task');
    expect(creating.map(({ outcome }) => outcome).sort()).toEqual(['completed', 'failed']);
  });
});
