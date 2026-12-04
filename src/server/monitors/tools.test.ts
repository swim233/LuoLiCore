import { asSchema } from 'ai';
import { afterEach, describe, expect, it } from 'vitest';
import { silentLogger, ToolError, type ToolDefinition } from '../../core/index.js';
import { closeAll } from '../../net/test-server.js';
import { localDay, type ServiceLayer } from '../services/layer.js';
import { resultNotice } from '../services/tools.js';
import { monitorFields, monitorLimits } from './rules.js';
import { serving, servingWith } from './test-monitors.js';
import { createTryMonitorTool } from './tools.js';

afterEach(closeAll);

type Layer = Pick<ServiceLayer, 'services' | 'check' | 'call'>;

/** 造试跑的工具；CLI 会话（conversation 为 cli）不能试 */
function tryTool(layer: Layer) {
  const tool = createTryMonitorTool({
    layer,
    checkConversation: async (id) => (id === 'cli' ? 'CLI 会话不能创建任务' : undefined),
  });
  const run = (monitor: Record<string, unknown>, conversation = 'web') =>
    Promise.resolve(
      tool.execute(tool.input.parse({ monitor }), {
        conversation: { id: conversation },
        replyId: 'r1',
        triggers: [],
        abortSignal: new AbortController().signal,
        logger: silentLogger,
        env: {},
      }),
    ) as Promise<string>;
  return { tool, run };
}

async function toolError(promise: Promise<unknown>): Promise<string> {
  const error = await promise.then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(error).toBeInstanceOf(ToolError);
  return (error as ToolError).message;
}

/** 七条预警：第 1、4、6 条是新发布的橙色预警，其余是取消的；编号是 24 位的数字字符串，第 7 条用数字 */
function alerts() {
  const type = (index: number) => ([1, 4, 6].includes(index) ? 'alert' : 'cancel');
  const list = Array.from({ length: 7 }, (_, i) => {
    const index = i + 1;
    const id = index === 7 ? '202611161600008896177767' : `"20261116160000889617776${index}"`;
    return `{"id":${id},"headline":"预警 ${index}","messageType":{"code":"${type(index)}"},"severity":"moderate","level":1.10}`;
  });
  return `{"code":"200","alerts":[${list.join(',')}]}`;
}

const description = {
  service: 'demo',
  endpoint: 'search',
  params: { q: '上海' },
  items: 'alerts',
  key: 'id',
  where: { field: 'messageType.code', op: 'eq', value: 'alert' },
  title: 'headline',
  show: ['severity', 'level'],
};

describe('试跑的工具', () => {
  it('定义：名字、时限 30 秒、历史呈现用默认的；参数是 monitor，字段的说明取自字段表，where 不展开，试跑时只有「必填」的必填', async () => {
    const { layer } = await serving('[]');
    const { tool } = tryTool(layer);
    expect([tool.name, tool.timeoutMs, tool.history]).toEqual(['try_monitor', 30_000, undefined]);
    expect(tool.description).toContain('read_docs 的 monitor');

    const schema = (await asSchema(tool.input).jsonSchema) as {
      properties: {
        monitor: {
          properties: Record<string, { description: string; type?: string; properties?: unknown }>;
          required: string[];
        };
      };
    };
    const monitor = schema.properties.monitor;
    expect(Object.keys(monitor.properties)).toEqual(monitorFields.map(({ name }) => name));
    for (const field of monitorFields) {
      const { description } = monitor.properties[field.name]!;
      expect(description.startsWith(field.text)).toBe(true);
      // 范围的要求只在元文档和报错里，工具参数里只有短说明
      if ('range' in field) expect(description).not.toContain(field.range);
    }
    expect(monitor.required).toEqual(
      monitorFields.filter(({ required }) => required === 'yes').map(({ name }) => name),
    );
    expect(monitor.properties.where).toMatchObject({ type: 'object' });
    expect(monitor.properties.where!.properties).toBeUndefined();
    expect(monitor.properties.mode).toMatchObject({ type: 'string' });
  });

  it('通过：真的查一次（算进当天的请求数）；取到几条、几条符合；字段；前 5 条写全、标出符不符合，其余只列标题；数字照原文', async () => {
    const { layer, feeds, server } = await serving(alerts);
    const { run } = tryTool(layer);

    const output = await run(description);

    expect(output).toBe(
      [
        resultNotice,
        '测试通过。获取到 7 条，其中 3 条符合 where。',
        '条目的字段（取自第一条）：id、headline、messageType.code、severity、level',
        '---',
        '第 1 条（符合）：\n预警 1\nseverity: moderate\nlevel: 1.10',
        '',
        '第 2 条（不符合）：\n预警 2\nseverity: moderate\nlevel: 1.10',
        '',
        '第 3 条（不符合）：\n预警 3\nseverity: moderate\nlevel: 1.10',
        '',
        '第 4 条（符合）：\n预警 4\nseverity: moderate\nlevel: 1.10',
        '',
        '第 5 条（不符合）：\n预警 5\nseverity: moderate\nlevel: 1.10',
        '',
        '其余 2 条仅列标题：',
        '- 第 6 条（符合）：预警 6',
        '- 第 7 条（不符合）：预警 7',
        '---',
        '可以用 create_task 创建此监听任务：kind 填 monitor，monitor 填这份描述（创建时还需填写 interval_minutes、mode）。',
      ].join('\n'),
    );
    expect(server.requests.map(({ path }) => path)).toEqual([
      `/search?q=${encodeURIComponent('上海')}`,
    ]);
    expect(feeds.requestsOn('demo', localDay(new Date()))).toBe(1);
  });

  it('没写 where：每一条都算，不标符不符合；编号是大整数的数字照原文；写了 interval_minutes、mode 就不再提', async () => {
    const { layer } = await serving('[{"id":9007199254740993,"name":"甲"}]');
    const { run } = tryTool(layer);

    const output = await run({
      ...description,
      items: '',
      where: undefined,
      title: 'name',
      show: ['id'],
      interval_minutes: 5,
      mode: 'record',
    });

    expect(output.split('\n').slice(1)).toEqual([
      '测试通过。获取到 1 条（未填写 where，全部符合）。',
      '条目的字段（取自第一条）：id、name',
      '---',
      '第 1 条：',
      '甲',
      'id: 9007199254740993',
      '---',
      '可以用 create_task 创建此监听任务：kind 填 monitor，monitor 填这份描述。',
    ]);
  });

  it('0 条、没有警告（列表是空的）：说没法核对字段', async () => {
    const { layer } = await serving('{"code":"200","alerts":[]}');
    const { run } = tryTool(layer);

    expect((await run(description)).split('\n').slice(1)).toEqual([
      '测试通过。获取到 0 条。',
      '当前没有条目，无法核对字段，以文档为准。',
      '可以用 create_task 创建此监听任务：kind 填 monitor，monitor 填这份描述（创建时还需填写 interval_minutes、mode）。',
    ]);
  });

  it('items 指到的地方没有：照旧算通过、0 条；第一行写警告的数量，警告紧跟其后，列出那一层的键和类型', async () => {
    const hours = Array.from({ length: 16 }, (_, i) => `{"fxTime":"${i}","precip":"0.0"}`);
    const { layer } = await serving(`{"metadata":{"tag":"x"},"hours":[${hours.join(',')}]}`);
    const { run } = tryTool(layer);

    expect(
      await run({ ...description, items: 'hourly', interval_minutes: 10, mode: 'reply' }),
    ).toBe(
      [
        resultNotice,
        '测试通过，但有 1 个警告：',
        '- items 填的「hourly」在返回数据中不存在（或为 null），按 0 条处理。返回数据的最外层包含这些键：metadata（对象）、hours（列表，16 条）。若路径有误，请修改 items',
        '获取到 0 条。当前没有条目，无法核对字段，以文档为准。',
        '可以用 create_task 创建此监听任务：kind 填 monitor，monitor 填这份描述。',
      ].join('\n'),
    );
  });

  it('列出的键标出类型：对象、列表带条数、字符串、数字、布尔值、null', async () => {
    const { layer } = await serving(
      '{"metadata":{},"hours":[{"a":1},{"a":2}],"code":"200","total":12,"ok":true,"next":null}',
    );
    const { run } = tryTool(layer);

    expect((await run(description)).split('\n')[2]).toBe(
      '- items 填的「alerts」在返回数据中不存在（或为 null），按 0 条处理。返回数据的最外层包含这些键：metadata（对象）、hours（列表，2 条）、code（字符串）、total（数字）、ok（布尔值）、next（null）。若路径有误，请修改 items',
    );
  });

  it('有警告、取到了条目（编号重复）：第一行写数量，警告在「获取到 N 条」前面，后面各部分照旧', async () => {
    const { layer } = await serving(
      '{"alerts":[{"id":"a","headline":"甲"},{"id":"a","headline":"乙"},{"id":"b","headline":"丙"}]}',
    );
    const { run } = tryTool(layer);

    expect(
      await run({
        ...description,
        where: { field: 'headline', op: 'eq', value: '甲' },
        show: ['id'],
      }),
    ).toBe(
      [
        resultNotice,
        '测试通过，但有 1 个警告：',
        '- 有 1 条的编号与前面的条目重复（如「a」），仅保留首次出现的那条。若 key 选择不当（并非每条都不同），请更换字段',
        '获取到 2 条，其中 1 条符合 where。',
        '条目的字段（取自第一条）：id、headline',
        '---',
        '第 1 条（符合）：\n甲\nid: a',
        '',
        '第 3 条（不符合）：\n丙\nid: b',
        '---',
        '可以用 create_task 创建此监听任务：kind 填 monitor，monitor 填这份描述（创建时还需填写 interval_minutes、mode）。',
      ].join('\n'),
    );
  });

  it(`几个警告（超过 ${monitorLimits.maxItems} 条、编号重复）：第一行写几个，逐条列出`, async () => {
    const max = monitorLimits.maxItems;
    const list = Array.from({ length: max + 2 }, (_, i) => ({
      id: i === 1 ? 0 : i,
      headline: `${i}`,
    }));
    const { layer } = await serving(JSON.stringify({ alerts: list }));
    const { run } = tryTool(layer);

    expect((await run({ ...description, where: undefined })).split('\n').slice(1, 5)).toEqual([
      '测试通过，但有 2 个警告：',
      `- 返回数据共 ${max + 2} 条，每次最多处理 ${max} 条，其后的 2 条已丢弃`,
      '- 有 1 条的编号与前面的条目重复（如「0」），仅保留首次出现的那条。若 key 选择不当（并非每条都不同），请更换字段',
      `获取到 ${max - 1} 条（未填写 where，全部符合）。`,
    ]);
  });

  describe('条件成立（match，ADR-0015）', () => {
    /** 条件成立的描述：没有 key */
    const match = { ...description, trigger: 'match', key: undefined };

    it('说明里写明会说条件当前是否成立', async () => {
      const { layer } = await serving('[]');
      expect(tryTool(layer).tool.description.split('\n')[0]).toBe(
        '此工具用于测试监听任务的描述：按描述实际执行一次请求（计入此服务当天的请求次数），返回获取到的条目数、每个条目有哪些字段、哪些条目符合 where。trigger 为 match 时还会说明条件当前是否成立。',
      );
    });

    it('列表：几条符合、条件当前成立没有；其余各行照旧', async () => {
      const { layer } = await serving(alerts);
      const { run } = tryTool(layer);

      const output = await run(match);
      expect(output.split('\n').slice(0, 4)).toEqual([
        resultNotice,
        '测试通过。获取到 7 条，其中 3 条符合 where，条件当前成立。',
        '条目的字段（取自第一条）：id、headline、messageType.code、severity、level',
        '---',
      ]);
      expect(output).toContain('第 1 条（符合）：\n预警 1\nseverity: moderate\nlevel: 1.10');
      expect(output.split('\n').at(-1)).toBe(
        '可以用 create_task 创建此监听任务：kind 填 monitor，monitor 填这份描述（创建时还需填写 interval_minutes、mode）。',
      );

      const none = await run({ ...match, where: { field: 'severity', op: 'eq', value: 'x' } });
      expect(none.split('\n')[1]).toBe(
        '测试通过。获取到 7 条，其中 0 条符合 where，条件当前不成立。',
      );
    });

    it('单个对象（items 指到对象、items 为空字符串且返回是对象）：当作 1 条，标出是单个对象', async () => {
      const { layer } = await serving('{"now":{"temp":"21","text":"小雨"}}');
      const { run } = tryTool(layer);
      const now = {
        ...match,
        items: 'now',
        where: { field: 'text', op: 'contains', value: '雨' },
        title: 'text',
        show: ['temp'],
        interval_minutes: 10,
        mode: 'reply',
      };

      expect(await run(now)).toBe(
        [
          resultNotice,
          '测试通过。获取到 1 条（单个对象），其中 1 条符合 where，条件当前成立。',
          '条目的字段（取自第一条）：temp、text',
          '---',
          '第 1 条（符合）：\n小雨\ntemp: 21',
          '---',
          '可以用 create_task 创建此监听任务：kind 填 monitor，monitor 填这份描述。',
        ].join('\n'),
      );
      const dry = await run({ ...now, where: { field: 'text', op: 'contains', value: '晴' } });
      expect(dry.split('\n')[1]).toBe(
        '测试通过。获取到 1 条（单个对象），其中 0 条符合 where，条件当前不成立。',
      );

      const whole = await serving('{"temp":"21","text":"小雨"}');
      expect((await tryTool(whole.layer).run({ ...now, items: '' })).split('\n')[1]).toBe(
        '测试通过。获取到 1 条（单个对象），其中 1 条符合 where，条件当前成立。',
      );
    });

    it('0 条：条件当前不成立；路径不存在时警告在前，照第 2 步的写法', async () => {
      const empty = await serving('{"alerts":[]}');
      expect((await tryTool(empty.layer).run(match)).split('\n').slice(1, 3)).toEqual([
        '测试通过。获取到 0 条，条件当前不成立。',
        '当前没有条目，无法核对字段，以文档为准。',
      ]);
      const missing = await serving('{"code":"200"}');
      expect((await tryTool(missing.layer).run(match)).split('\n').slice(1, 4)).toEqual([
        '测试通过，但有 1 个警告：',
        '- items 填的「alerts」在返回数据中不存在（或为 null），按 0 条处理。返回数据的最外层包含这些键：code（字符串）。若路径有误，请修改 items',
        '获取到 0 条，条件当前不成立。当前没有条目，无法核对字段，以文档为准。',
      ]);
    });

    it('items 指到字符串：不通过，说清是哪一步', async () => {
      const { layer } = await serving('{"alerts":"none"}');
      expect(await toolError(tryTool(layer).run(match))).toBe(
        '测试未通过：返回数据的结构与描述不符。items 指向的「alerts」不是列表或对象，是字符串。trigger 为 match 时 items 须指向条目列表或单个对象',
      );
    });
  });

  it('描述有问题：以错误结束，逐条列出，不发请求', async () => {
    const { layer, server } = await serving('[]');
    const { run } = tryTool(layer);

    const message = await toolError(
      run({ ...description, key: '', where: { field: 'a', op: 'like', value: 1 }, mode: 'quiet' }),
    );

    expect(message).toBe(
      [
        '测试未通过：描述有问题，请修改后重新测试。',
        '- key 不能为空：请填写一个路径，如 messageType.code',
        '- where.op 填的是「like」：比较方式只有 eq、ne、in、gt、gte、lt、lte、contains',
        '- mode 只能是 reply（触发回复）、record（仅记录）或 decide（自行决定）',
      ].join('\n'),
    );
    expect(server.requests).toEqual([]);
  });

  it('调接口出错：服务层的说明原样带上', async () => {
    const { layer } = await servingWith((_request, response) => {
      response.writeHead(500, { 'content-type': 'application/json' });
      response.end('{"error":"维护中"}');
    });
    const { run } = tryTool(layer);
    expect(await toolError(run(description))).toBe(
      '测试未通过：调用接口出错。服务 demo 返回 HTTP 500：{"error":"维护中"}',
    );
  });

  it('正文不是 JSON、返回的样子和描述对不上：说清是哪一步', async () => {
    const page = await serving('<html>维护中</html>', { contentType: 'text/html' });
    expect(await toolError(tryTool(page.layer).run(description))).toBe(
      '测试未通过：服务返回的正文不是 JSON（text/html）。监听任务仅支持返回 JSON 的接口',
    );

    const object = await serving('{"alerts":{"id":"a","list":[{"id":"b"}]}}');
    expect(await toolError(tryTool(object.layer).run(description))).toBe(
      '测试未通过：返回数据的结构与描述不符。items 指向的「alerts」不是列表，是对象（此层包含这些键：id（字符串）、list（列表，1 条））。items 须指向返回数据中的条目列表。若要监听单个对象，把 trigger 改为 match',
    );

    const keyless = await serving('{"alerts":[{"headline":"x"}]}');
    expect(await toolError(tryTool(keyless.layer).run(description))).toBe(
      '测试未通过：返回数据的结构与描述不符。第 1 条的 key（id）字段不存在。key 须指向每个条目中用作编号的字段',
    );
  });

  it('CLI 会话：照检查会话的说明以错误结束，不发请求', async () => {
    const { layer, server } = await serving('[]');
    const { run } = tryTool(layer);
    expect(await toolError(run(description, 'cli'))).toBe('CLI 会话不能创建任务');
    expect(server.requests).toEqual([]);
  });

  it('界面摘要（ADR-0019）：「服务的名称 · 接口的名称」，前面不写「测试」；认不出的照原样写；都没有时为空', async () => {
    const { layer } = await serving('[]');
    const { tool } = tryTool(layer);
    const summary = (monitor: Record<string, unknown>) =>
      (tool as ToolDefinition).summary!({ input: { monitor } });
    expect(summary(description)).toBe('示例服务 · 搜索');
    expect(summary({ ...description, service: 'nope', endpoint: 'x' })).toBe('nope · x');
    expect(summary({})).toBe('');
  });
});
