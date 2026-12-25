import { generateKeyPairSync, verify, type KeyObject } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { defineTool, silentLogger, type InstalledTool } from '../core/index.js';
import { closeAll, ok, serve } from '../net/test-server.js';
import { ServiceConfigError } from '../plugin-api.js';
import { declarePlugin, type PluginCredential } from './plugin-host/declaration.js';
import type { Env } from '../shared/config.js';
import { checkMonitor } from './monitors/describe.js';
import { createMonitorDoc } from './monitors/docs.js';
import { fakeDocs, fakeService, tempDir } from './services/test-services.js';
import { assembleTools } from './test-kit.js';
import { repoPlugins } from './test-plugins.js';

// 仓库里的插件经宿主安装以后整理成的声明（ADR-0030）
const plugins = await repoPlugins();

afterEach(closeAll);

const tool = (name: string, env?: string[]) =>
  defineTool({ name, description: name, input: z.object({}), env, execute: () => 'ok' });

/** 凭据的声明：名称就是「<名字> 的名称」 */
const credential = (name: string, more: Partial<PluginCredential> = {}): PluginCredential => ({
  name,
  title: `${name} 的名称`,
  ...more,
});

const taskToolNames = ['create_task', 'list_tasks', 'cancel_task', 'update_task'];
const serviceToolNames = ['read_docs', 'call_service'];
/** 装上了服务时接在任务工具后面的两个：试跑监听、查动态 */
const monitorToolNames = ['try_monitor', 'read_feed'];
/** 最后总是记忆的三个（ADR-0019） */
const memoryToolNames = ['add_memory', 'update_memory', 'delete_memory'];
/** 检索、读取历史消息：接在记忆的工具后面 */
const historyToolNames = ['search_history', 'read_history'];
const fileToolNames = ['send_file', 'send_text_file'];
/** 接着是查看原图、分派 worker（开关默认关着，发给模型的里没有） */
const imageToolNames = ['get_original_image'];
const workerToolNames = ['run_worker', 'stop_worker'];
/** 最后是位置的三个工具 */
const locationToolNames = ['get_user_location', 'set_location_interval', 'get_location_history'];

/** 仓库里的插件没有 key 时没装上的工具，和各自提示的一行 */
const skippedTools = [
  { tool: 'search_places', missing: ['AMAP_KEY'] },
  { tool: 'plan_route', missing: ['AMAP_KEY'] },
  { tool: 'web_search', missing: ['EXA_API_KEY'] },
];
const skippedLines = skippedTools.map(
  ({ tool, missing }) => `工具 ${tool} 未安装：缺少凭据 ${missing.join('、')}`,
);

/** 现生成一对 Ed25519 密钥：私钥的 PEM、写着它的临时文件、公钥 */
function ed25519(): { pem: string; file: string; publicKey: KeyObject } {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const file = join(tempDir(), 'qweather.pem');
  writeFileSync(file, pem);
  return { pem, file, publicKey };
}

/** 插件清单里真的和风天气（插件和它的服务） */
const qweatherPlugin = plugins.find((plugin) => plugin.name === 'qweather')!;
const qweatherService = qweatherPlugin.services.find((service) => service.name === 'qweather')!;

/** 和风天气除私钥以外的四项凭据 */
const qweatherIds = {
  QWEATHER_API_HOST: 'https://abc123.def.qweatherapi.com/',
  QWEATHER_DEVELOPER_ID: 'developer-id-1',
  QWEATHER_PROJECT_ID: 'project-id-1',
  QWEATHER_KEY_ID: 'key-id-0001',
};

/** 调一个工具（像核心那样），返回结果的文字 */
async function run(tools: readonly InstalledTool[], name: string, input: Record<string, unknown>) {
  const { definition } = tools.find((candidate) => candidate.definition.name === name)!;
  return (await definition.execute(definition.input.parse(input), {
    conversation: {},
    replyId: 'r1',
    triggers: [],
    abortSignal: new AbortController().signal,
    logger: silentLogger,
    env: {},
  })) as string;
}

describe('装配插件与工具（照工具箱的拼法：工具目录加工具箱，不经插件的宿主）', () => {
  it('插件清单（没配和风天气，没有高德、Exa 的 key）：工具是 fetch、管理成员加任务的四个；和风天气、高德地图、在线搜索不装，各提示一行（缺的是凭据的名字）', () => {
    const { names, entries, lines } = assembleTools(plugins);

    expect(names).toEqual([
      'fetch',
      'manage_messages',
      'manage_member',
      ...taskToolNames,
      ...memoryToolNames,
      ...historyToolNames,
      ...fileToolNames,
      ...imageToolNames,
      ...workerToolNames,
      ...locationToolNames,
    ]);
    const missing = [
      'QWEATHER_API_HOST',
      'QWEATHER_DEVELOPER_ID',
      'QWEATHER_PROJECT_ID',
      'QWEATHER_KEY_ID',
      'QWEATHER_PRIVATE_KEY',
    ];
    expect(lines).toEqual([
      `服务 qweather 未安装：缺少凭据 ${missing.join('、')}`,
      ...skippedLines,
    ]);
    expect(entries).toEqual([
      { level: 'warn', msg: 'services.skipped', fields: { service: 'qweather', missing } },
      { level: 'info', msg: 'services.installed', fields: { services: [] } },
      ...skippedTools.map((fields) => ({ level: 'warn', msg: 'tools.skipped', fields })),
      {
        level: 'info',
        msg: 'tools.installed',
        fields: {
          tools: [
            'fetch',
            'manage_messages',
            'manage_member',
            ...taskToolNames,
            ...memoryToolNames,
            ...historyToolNames,
            ...fileToolNames,
            ...imageToolNames,
            ...workerToolNames,
            ...locationToolNames,
          ],
        },
      },
    ]);
  });

  it('插件清单（.env 里照旧写私钥文件的路径）：装上 qweather；工具是 fetch、管理成员、读文档与调服务、任务的四个、试跑监听、查动态', () => {
    const env = { ...qweatherIds, QWEATHER_PRIVATE_KEY_FILE: ed25519().file };
    const { names, services, entries, lines } = assembleTools(plugins, env);

    expect(services).toEqual(['qweather']);
    const all = [
      'fetch',
      'manage_messages',
      'manage_member',
      ...serviceToolNames,
      ...taskToolNames,
      ...monitorToolNames,
      ...memoryToolNames,
      ...historyToolNames,
      ...fileToolNames,
      ...imageToolNames,
      ...workerToolNames,
      ...locationToolNames,
    ];
    expect(names).toEqual(all);
    expect(lines).toEqual(skippedLines);
    expect(entries.map(({ msg, fields }) => [msg, fields])).toEqual([
      ['services.installed', { services: ['qweather'] }],
      ...skippedTools.map((fields) => ['tools.skipped', fields]),
      ['tools.installed', { tools: all }],
    ]);
  });

  it('装上了服务时：插件的工具、读文档与调服务、任务的四个、试跑监听、查动态；没有服务的插件可以只有工具，没有工具的插件可以只有服务', () => {
    const { names, services } = assembleTools([
      declarePlugin({ name: 'a', tools: [tool('a1')] }),
      declarePlugin({ name: 'b', services: [fakeService({ name: 'one' })] }),
      declarePlugin({ name: 'c', tools: [tool('c1')], services: [fakeService({ name: 'two' })] }),
    ]);

    expect(services).toEqual(['one', 'two']);
    expect(names).toEqual([
      'a1',
      'c1',
      ...serviceToolNames,
      ...taskToolNames,
      ...monitorToolNames,
      ...memoryToolNames,
      ...historyToolNames,
      ...fileToolNames,
      ...imageToolNames,
      ...workerToolNames,
      ...locationToolNames,
    ]);
  });

  it('插件名不合规、插件重名时返回错误信息，问题按插件列全；不提示、不记 tools.installed', () => {
    const { error, entries, lines } = assembleTools([
      declarePlugin({ name: 'Weather', tools: [tool('w')] }),
      declarePlugin({ name: 'dup', tools: [tool('d1')] }),
      declarePlugin({ name: '2x', tools: [] }),
      declarePlugin({ name: 'dup', tools: [tool('d2')] }),
      declarePlugin({ name: 'a-b', tools: [] }),
      declarePlugin({ name: '', tools: [] }),
    ]);

    const rule = '名字只能用小写字母、数字和下划线，以字母开头';
    expect(error).toBe(
      `插件定义有误：Weather（${rule}）；dup（重名）；2x（${rule}）；a-b（${rule}）；（空）（${rule}）`,
    );
    expect(lines).toEqual([]);
    expect(entries).toEqual([]);
  });

  it('工具的规则照旧：不同插件里的工具重名、和任务工具重名时报工具重名', () => {
    const { error } = assembleTools([
      declarePlugin({ name: 'a', tools: [tool('same'), tool('list_tasks')] }),
      declarePlugin({ name: 'b', tools: [tool('same')] }),
    ]);

    expect(error).toBe('工具定义有误：same（重名）；list_tasks（重名）');
  });

  it('有服务叫 monitor（和监听任务的文档重名）、监听任务的文档有误：返回错误信息（服务叫 monitor 时注册它的插件装不上，元文档有误时启动报错退出）；元文档不管有没有服务都查（ADR-0030）', () => {
    expect(
      assembleTools([declarePlugin({ name: 'a', services: [fakeService({ name: 'monitor' })] })])
        .error,
    ).toBe('服务名 monitor 与监听任务的文档冲突');
    const broken = createMonitorDoc({ file: join(tempDir(), 'none.md') });
    expect(
      assembleTools(
        [declarePlugin({ name: 'a', services: [fakeService()] })],
        {},
        { monitorDoc: broken },
      ).error,
    ).toBe('监听任务的文档（src/server/monitors/docs/monitor.md）读不了：ENOENT');
    // 一个服务都没有注册时也查元文档（它是核心的文件，坏了就是坏了）
    expect(
      assembleTools([declarePlugin({ name: 'a', tools: [tool('a1')] })], {}, { monitorDoc: broken })
        .error,
    ).toBe('监听任务的文档（src/server/monitors/docs/monitor.md）读不了：ENOENT');
    // 声明了服务、启动时缺凭据没装上：运行中随时可能装上，照样看元文档
    expect(
      assembleTools(
        [
          declarePlugin({
            name: 'a',
            credentials: [credential('NEED_KEY')],
            services: [fakeService({ env: ['NEED_KEY'] })],
          }),
        ],
        {},
        { monitorDoc: broken },
      ).error,
    ).toBe('监听任务的文档（src/server/monitors/docs/monitor.md）读不了：ENOENT');
  });
});

describe('插件的声明', () => {
  it('凭据、设置项的声明有误时返回错误信息，问题一次列全（插件一行，服务一行）；不提示、不记日志', () => {
    const { error, entries, lines } = assembleTools([
      declarePlugin({
        name: 'p',
        credentials: [
          credential('lower_key'),
          credential('LUOLI_TOKEN'),
          credential('NO_TITLE', { title: ' ' }),
          credential('KEY_A', { fileEnv: 'bad-file' }),
          credential('KEY_B', { fileEnv: 'KEY_A' }),
        ],
        settings: [
          { name: 'COUNT', title: '条数', kind: 'int', default: 0, min: 1, max: 10 },
          { name: 'RANGE', title: '范围', kind: 'int', default: 5, min: 10, max: 1 },
          { name: 'HALF', title: '半个', kind: 'int', default: 1.5, min: 0, max: 10 },
          // 步长须为正整数（1 及以上）
          { name: 'STEP_ZERO', title: '步长 0', kind: 'int', default: 1, min: 0, max: 10, step: 0 },
          {
            name: 'STEP_HALF',
            title: '步长半',
            kind: 'int',
            default: 1,
            min: 0,
            max: 10,
            step: 0.5,
          },
          {
            name: 'STEP_TEXT',
            title: '步长字',
            kind: 'int',
            default: 1,
            min: 0,
            max: 10,
            step: '2' as unknown as number,
          },
          { name: 'STEP_OK', title: '步长 1', kind: 'int', default: 1, min: 0, max: 10, step: 1 },
          { name: 'FLAG', title: '开关', kind: 'switch', default: 'on' as unknown as boolean },
          { name: 'UNTITLED', title: '', kind: 'switch', default: true },
          {
            name: 'FROM_FILE',
            title: '从文件',
            kind: 'switch',
            default: true,
            ...({ fileEnv: 'FROM_FILE_PATH' } as object),
          },
          // 和服务 demo 自动有的那一项重名
          {
            name: 'DEMO_MAX_REQUESTS_PER_DAY',
            title: '上限',
            kind: 'int',
            default: 1,
            min: 1,
            max: 9,
          },
        ],
        services: [fakeService({ env: ['KEY_A', 'UNDECLARED'] })],
        tools: [tool('t', ['ALSO_UNDECLARED'])],
      }),
      declarePlugin({
        name: 'q',
        // 和插件 p 的凭据、设置项重名
        credentials: [credential('KEY_A')],
        settings: [{ name: 'COUNT', title: '条数', kind: 'switch', default: false }],
      }),
    ]);

    expect(lines).toEqual([]);
    expect(entries).toEqual([]);
    const p = [
      '凭据名 lower_key 须为大写字母、数字和下划线，以字母开头',
      '凭据名 LUOLI_TOKEN 不可以 LUOLI_ 开头',
      '凭据 NO_TITLE 没有名称',
      '凭据 KEY_A 的 fileEnv bad-file 须为大写字母、数字和下划线，以字母开头',
      '设置项 COUNT 的默认值不在 min、max 之间',
      '设置项 RANGE 的 min 大于 max',
      '设置项 HALF 的默认值须为整数',
      '设置项 STEP_ZERO 的 step 须为正整数',
      '设置项 STEP_HALF 的 step 须为正整数',
      '设置项 STEP_TEXT 的 step 须为正整数',
      '设置项 FLAG 的默认值须为布尔值',
      '设置项 UNTITLED 没有名称',
      '设置项 FROM_FILE 不可带 fileEnv（仅凭据可以）',
      '服务 demo 的 env 中的 UNDECLARED 未声明为凭据',
      '工具 t 的 env 中的 ALSO_UNDECLARED 未声明为凭据',
      '名字 KEY_A 重复',
      '名字 COUNT 重复',
      '名字 DEMO_MAX_REQUESTS_PER_DAY 重复',
    ];
    const q = ['名字 KEY_A 重复', '名字 COUNT 重复'];
    expect(error).toBe(`插件定义有误：p（${p.join('，')}）；q（${q.join('，')}）`);
  });

  it('工具的开关由工具名推出（LUOLI_TOOL_…），和核心服务的项重名时报声明有误；插件的名称、简介写错时也报', () => {
    const { error } = assembleTools([
      declarePlugin({
        name: 'p',
        title: ' ',
        summary: 3 as unknown as string,
        tools: [tool('timeout'), tool('history_chars'), tool('fine')],
      }),
    ]);

    expect(error).toBe(
      `插件定义有误：p（${[
        '名称须为非空的字符串',
        '简介须为字符串',
        '工具 timeout 的开关 LUOLI_TOOL_TIMEOUT 和核心服务的项重名',
        '工具 history_chars 的开关 LUOLI_TOOL_HISTORY_CHARS 和核心服务的项重名',
      ].join('，')}）`,
    );
  });

  it('probes 里的工具不是本插件的工具、重复、没有 run 函数时报声明有误；插件名和核心服务的工具组重名时也报', () => {
    const run = () => {};
    const { error } = assembleTools([
      declarePlugin({
        name: 'p',
        tools: [tool('own'), tool('other')],
        probes: [
          { tool: 'own', run },
          { tool: 'own', run },
          { tool: 'list_tasks', run },
          { tool: '', run },
          { tool: 'other', run: 'run' as unknown as typeof run },
        ],
      }),
      declarePlugin({ name: 'tasks', tools: [tool('t1')] }),
      declarePlugin({ name: 'memory' }),
      declarePlugin({ name: 'services' }),
      declarePlugin({ name: 'monitors' }),
      declarePlugin({ name: 'files' }),
    ]);

    const p = [
      'probes 里的工具 own 重复',
      'probes 里的工具 list_tasks 不是本插件的工具',
      'probes 里的工具 （空） 不是本插件的工具',
      'probes 里的工具 other 没有 run 函数',
    ];
    const clash = '名字和核心服务的工具组重名';
    expect(error).toBe(
      `插件定义有误：p（${p.join('，')}）；tasks（${clash}）；memory（${clash}）；services（${clash}）；monitors（${clash}）；files（${clash}）`,
    );
  });

  it('quotas 里的工具不是本插件的工具、重复，上限不是本插件的整数设置项、没有名称时报声明有误', () => {
    const { error } = assembleTools([
      declarePlugin({
        name: 'p',
        settings: [
          { name: 'P_LIMIT', title: '上限', kind: 'int', default: 5, min: 1, max: 10 },
          { name: 'P_FLAG', title: '开关', kind: 'switch', default: true },
        ],
        tools: [tool('own'), tool('other'), tool('third')],
        quotas: [
          { tool: 'own', setting: 'P_LIMIT', title: '今日' },
          { tool: 'own', setting: 'P_LIMIT', title: '今日' },
          { tool: 'list_tasks', setting: 'P_LIMIT', title: '今日' },
          { tool: 'other', setting: 'P_FLAG', title: '今日' },
          { tool: 'third', setting: 'Q_LIMIT', title: ' ' },
        ],
      }),
      declarePlugin({
        name: 'q',
        settings: [{ name: 'Q_LIMIT', title: '上限', kind: 'int', default: 5, min: 1, max: 10 }],
      }),
    ]);

    expect(error).toBe(
      `插件定义有误：p（${[
        'quotas 里的工具 own 重复',
        'quotas 里的工具 list_tasks 不是本插件的工具',
        'quotas 里工具 other 的上限 P_FLAG 不是本插件的整数设置项',
        'quotas 里工具 third 的上限 Q_LIMIT 不是本插件的整数设置项',
        'quotas 里工具 third 没有名称',
      ].join('，')}）`,
    );
  });

  it('插件的问题和服务声明的问题一起列出：插件一行，服务一行', () => {
    const { error } = assembleTools([
      declarePlugin({
        name: 'p',
        services: [
          fakeService({
            name: 'Bad-Name',
            env: ['X'],
            limits: { minIntervalSeconds: 604_801, maxRequestsPerDay: 1_000_001 },
          }),
        ],
      }),
    ]);

    expect(error).toBe(
      [
        '插件定义有误：p（服务 Bad-Name 的 env 中的 X 未声明为凭据）',
        '服务定义有误：Bad-Name（名字只能用小写字母、数字和下划线，以字母开头，最短间隔不可超过 10080 分钟，每天的上限不可超过 1000000）',
      ].join('\n'),
    );
  });
});

describe('装配服务', () => {
  it('缺凭据（空字符串算缺）的服务不装：各提示一行，记 services.skipped（不记凭据的值）', () => {
    const { names, services, entries, lines } = assembleTools(
      [
        declarePlugin({
          name: 'p',
          credentials: [credential('TEST_A'), credential('TEST_B')],
          services: [
            fakeService({ name: 'needs', env: ['TEST_A', 'TEST_B'] }),
            fakeService({ name: 'free' }),
          ],
        }),
      ],
      { TEST_A: '机密-值-7f1e', TEST_B: '' },
    );

    expect(services).toEqual(['free']);
    expect(names).toEqual([
      'read_docs',
      'call_service',
      ...taskToolNames,
      ...monitorToolNames,
      ...memoryToolNames,
      ...historyToolNames,
      ...fileToolNames,
      ...imageToolNames,
      ...workerToolNames,
      ...locationToolNames,
    ]);
    expect(lines).toEqual(['服务 needs 未安装：缺少凭据 TEST_B']);
    expect(entries.slice(0, 2)).toEqual([
      {
        level: 'warn',
        msg: 'services.skipped',
        fields: { service: 'needs', missing: ['TEST_B'] },
      },
      { level: 'info', msg: 'services.installed', fields: { services: ['free'] } },
    ]);
    expect(JSON.stringify([entries, lines])).not.toContain('机密');
  });

  it('服务的声明有误时返回错误信息，一次把问题列全；不提示、不记日志', () => {
    const docs = fakeDocs('bad', ['ok_one', 'ok_two'], ['ok_two.md']);
    const { error, entries, lines } = assembleTools([
      declarePlugin({
        name: 'p',
        credentials: [credential('X')],
        services: [
          fakeService({
            name: 'Bad-Name',
            title: ' ',
            summary: '',
            env: ['X', 'X'],
            baseUrl: 'ftp://example.com',
            auth: { type: 'header', header: 'Bad Header', env: 'NOT_LISTED' },
            endpoints: [
              { id: 'ok_one', title: '一', path: '/a/{x}/{x}', query: ['x', 'bad name', 'q', 'q'] },
              { id: 'ok_two', title: '二', path: 'no-slash', query: [] },
              { id: 'ok_two', title: '', path: '/a/../b', query: [] },
              { id: 'Bad', title: '坏', path: '/a/{1x}', query: [] },
              { id: 'half', title: '半', path: '/a/b{x}', query: [] },
            ],
            limits: { minIntervalSeconds: 0, maxRequestsPerDay: 1.5 },
            docs,
          }),
        ],
      }),
    ]);

    expect(lines).toEqual([]);
    expect(entries).toEqual([]);
    const problems = [
      '名字只能用小写字母、数字和下划线，以字母开头',
      '没有名称',
      '没有简介',
      '凭据重复',
      '地址只能是 http 或 https',
      '认证的请求头名 Bad Header 不合规',
      '认证用的凭据 NOT_LISTED 不在 env 里',
      '接口 ok_one 的路径参数重复',
      '接口 ok_one 的查询参数 x 和路径参数重名',
      '接口 ok_one 的查询参数名 bad name 不合规',
      '接口 ok_one 的查询参数重复',
      '接口 id ok_two 重复',
      '接口 ok_two 的路径 no-slash 写法不对（以 / 开头，路径参数单独占一段，写成 {名字}）',
      '接口 ok_two 没有名称',
      '接口 ok_two 的路径 /a/../b 写法不对（以 / 开头，路径参数单独占一段，写成 {名字}）',
      '接口 id Bad 只能用小写字母、数字和下划线，以字母开头',
      '接口 Bad 的路径 /a/{1x} 写法不对（以 / 开头，路径参数单独占一段，写成 {名字}）',
      '接口 half 的路径 /a/b{x} 写法不对（以 / 开头，路径参数单独占一段，写成 {名字}）',
      '最短间隔要是正整数（秒）',
      '每天的上限要是正整数',
      '缺文档 ok_two.md、half.md',
    ];
    expect(error).toBe(`服务定义有误：Bad-Name（${problems.join('，')}）`);
  });

  it('测试用的接口不在放行的接口里、测试用的参数过不了这个接口的参数检查时报服务定义有误', () => {
    const { error } = assembleTools([
      declarePlugin({
        name: 'p',
        services: [
          fakeService({ name: 'one', probe: { endpoint: 'nothing' } }),
          fakeService({ name: 'two', probe: { endpoint: '' } }),
          fakeService({ name: 'three', probe: { endpoint: 'search', params: { x: '1' } } }),
          fakeService({ name: 'four', probe: { endpoint: 'item', params: { lang: 'zh' } } }),
          fakeService({ name: 'five', probe: { endpoint: 'item', params: { id: '..' } } }),
          fakeService({ name: 'fine', probe: { endpoint: 'item', params: { id: '1', q: 2 } } }),
        ],
      }),
    ]);

    expect(error).toBe(
      [
        'one（测试用的接口 nothing 不在放行的接口里）',
        'two（测试用的接口 （空） 不在放行的接口里）',
        'three（测试用的参数有误：不支持参数 x。接口 search 可用的参数：q）',
        'four（测试用的参数有误：缺少路径参数 id。接口 item 可用的参数：id（路径参数，必填）、lang、q）',
        'five（测试用的参数有误：路径参数 id 不能为空，也不能是 . 或 ..）',
      ]
        .join('；')
        .replace(/^/, '服务定义有误：'),
    );
  });

  it('服务重名（不同插件里也算）、缺总说明时报错；重名的服务自动有的两项不另报重复', () => {
    const { error } = assembleTools([
      declarePlugin({ name: 'a', services: [fakeService({ name: 'same' })] }),
      declarePlugin({
        name: 'b',
        services: [
          fakeService({ name: 'same' }),
          fakeService({
            name: 'other',
            docs: fakeDocs('other', ['item', 'search'], ['overview.md']),
          }),
        ],
      }),
    ]);

    expect(error).toBe('服务定义有误：same（重名）；other（缺文档 overview.md）');
  });

  // ADR-0030（用户定的）：凭据齐了但配置有误的服务不再整个启动报错退出，只是这个服务不装
  it('配置有误时这个服务不装、各提示一行：说清是哪个服务的哪一项，不带凭据的值；照常启动', () => {
    const env = { TEST_SECRET: 'secret-value-9a8b' };
    const { error, entries, lines, services } = assembleTools(
      [
        declarePlugin({
          name: 'p',
          credentials: [credential('TEST_SECRET', { secret: true })],
          services: [
            fakeService({
              name: 'signed',
              env: ['TEST_SECRET'],
              auth: {
                type: 'custom',
                setup: (values) => {
                  throw new ServiceConfigError(`TEST_SECRET 不对：${values.TEST_SECRET}`);
                },
              },
            }),
            fakeService({
              name: 'computed',
              env: ['TEST_SECRET'],
              baseUrl: (values) => `not a url ${values.TEST_SECRET}`,
            }),
            fakeService({
              name: 'broken',
              env: ['TEST_SECRET'],
              auth: {
                type: 'custom',
                setup: () => {
                  throw new Error('意外的错误 secret-value-9a8b');
                },
              },
            }),
          ],
        }),
      ],
      env,
    );

    expect(error).toBeUndefined();
    expect(services).toEqual([]);
    expect(lines).toEqual([
      '服务 signed 安装失败：TEST_SECRET 不对：***',
      '服务 computed 安装失败：地址不是合法的网址',
      '服务 broken 安装失败：认证的配置检查出错',
    ]);
    expect(lines.join('\n')).not.toContain('secret-value');
    expect(entries.filter(({ msg }) => msg === 'services.config_failed')).toHaveLength(3);
  });

  // ADR-0030（用户定的）：同服务的配置有误，不再整个启动报错退出
  it('工具的凭据由文件给出、启动时读不了：这个工具不装，提示一行，照常启动，别的工具照常；说明里有变量名和错误码，没有路径；同一个原因只说一次', () => {
    const missing = join(tempDir(), 'none.key');
    const { error, names, lines, skipped, entries, toolbox } = assembleTools(
      [
        declarePlugin({
          name: 'p',
          credentials: [credential('TOOL_KEY', { secret: true, fileEnv: 'TOOL_KEY_FILE' })],
          tools: [tool('needs_key', ['TOOL_KEY']), tool('free')],
        }),
      ],
      { TOOL_KEY_FILE: missing },
    );

    expect(error).toBeUndefined();
    expect(names).toEqual([
      'free',
      ...taskToolNames,
      ...memoryToolNames,
      ...historyToolNames,
      ...fileToolNames,
      ...imageToolNames,
      ...workerToolNames,
      ...locationToolNames,
    ]);
    expect(lines).toEqual(['工具 needs_key 安装失败：TOOL_KEY_FILE 指向的文件读不了（ENOENT）']);
    expect(lines.join('\n')).not.toContain(missing);
    expect(skipped).toEqual([{ name: 'needs_key', missing: [] }]);
    expect(entries.filter(({ msg }) => msg === 'tools.config_failed')).toHaveLength(1);

    // 之后重算（改了设置、插件变了）：同一个原因不再说
    toolbox!.refresh();
    expect(lines).toHaveLength(1);
    expect(toolbox!.installed().map(({ definition }) => definition.name)).not.toContain(
      'needs_key',
    );
  });

  it('服务的两项限制：默认值取声明的（最短间隔换成分钟、向上取整）；设置文件里改了以后服务层、read_docs 结尾那一行、监听的校验都跟着', async () => {
    const plugin = declarePlugin({
      name: 'p',
      services: [fakeService({ limits: { minIntervalSeconds: 90, maxRequestsPerDay: 100 } })],
    });

    const defaults = assembleTools([plugin]);
    expect(defaults.layer!.services[0]).toMatchObject({
      maxRequestsPerDay: 100,
      minIntervalSeconds: 120,
    });

    // 环境变量里的照样认，设置文件里的盖过它
    const changed = assembleTools(
      [plugin],
      { DEMO_MAX_REQUESTS_PER_DAY: '50', DEMO_MIN_INTERVAL_MINUTES: '30' },
      { file: { DEMO_MAX_REQUESTS_PER_DAY: '20', DEMO_MIN_INTERVAL_MINUTES: '15' } },
    );
    const layer = changed.layer!;
    expect(layer.services[0]).toMatchObject({ maxRequestsPerDay: 20, minIntervalSeconds: 900 });
    expect(await run(changed.tools!, 'read_docs', { doc: 'demo' })).toContain(
      '监听服务 demo 时，监听间隔最短 15 分钟（interval_minutes 不得小于 15）；此服务每天最多 20 次请求',
    );
    const check = (interval: number) =>
      checkMonitor(
        {
          service: 'demo',
          endpoint: 'search',
          interval_minutes: interval,
          items: '',
          key: 'id',
          title: 'id',
          show: ['id'],
          mode: 'reply',
        },
        { services: layer, purpose: 'task' },
      );
    expect(check(14)).toEqual({
      ok: false,
      problems: ['interval_minutes 不得小于 15 分钟（服务 demo 的最短间隔）'],
    });
    expect(check(15).ok).toBe(true);
  });
});

describe('和风天气的私钥：内容或文件', () => {
  /**
   * 装配和风天气（assembleTools；真的声明，地址换成本地服务），调一次分钟级降水。返回装配的结果、
   * 本地服务收到的 Authorization 拆开以后的三段
   */
  async function qweatherWith(env: Env, file?: Record<string, unknown>) {
    const server = await serve(
      ok('{"code":"200","minutely":[]}', { 'content-type': 'application/json' }),
    );
    const plugin = declarePlugin({
      name: 'qweather',
      credentials: qweatherPlugin.credentials,
      services: [{ ...qweatherService, baseUrl: server.origin }],
    });
    const result = assembleTools([plugin], env, file ? { file } : {});
    if (!result.layer) return { result };
    await result.layer.call('qweather', 'weather_minutely', { location: '121.47,31.23' });
    const token = /^Bearer (.+)$/.exec(String(server.requests[0]!.headers.authorization))![1]!;
    const [header, payload, signature] = token.split('.') as [string, string, string];
    return { result, header, payload, signature };
  }

  const verified = (
    parts: { header?: string; payload?: string; signature?: string },
    publicKey: KeyObject,
  ) =>
    verify(
      null,
      Buffer.from(`${parts.header}.${parts.payload}`),
      publicKey,
      Buffer.from(parts.signature ?? '', 'base64url'),
    );

  it('只有内容（环境变量里、设置文件里都行）：装上，签出的 JWT 用公钥验得过', async () => {
    const key = ed25519();
    const fromEnv = await qweatherWith({ ...qweatherIds, QWEATHER_PRIVATE_KEY: key.pem });
    expect(fromEnv.result.services).toEqual(['qweather']);
    expect(verified(fromEnv, key.publicKey)).toBe(true);

    const other = ed25519();
    const fromFile = await qweatherWith(qweatherIds, { QWEATHER_PRIVATE_KEY: other.pem });
    expect(verified(fromFile, other.publicKey)).toBe(true);
  });

  it('只有文件：读文件，内容就是私钥', async () => {
    const key = ed25519();
    const parts = await qweatherWith({ ...qweatherIds, QWEATHER_PRIVATE_KEY_FILE: key.file });
    expect(parts.result.services).toEqual(['qweather']);
    expect(verified(parts, key.publicKey)).toBe(true);
  });

  it('两样都有：用内容，不读文件（文件不存在也不报错）', async () => {
    const key = ed25519();
    const parts = await qweatherWith(
      { ...qweatherIds, QWEATHER_PRIVATE_KEY_FILE: join(tempDir(), 'none.pem') },
      { QWEATHER_PRIVATE_KEY: key.pem },
    );
    expect(parts.result.services).toEqual(['qweather']);
    expect(verified(parts, key.publicKey)).toBe(true);
  });

  it('文件读不了、是空的：配置有误，这个服务不装、提示一行，照常启动；说明里有变量名和错误码，没有路径', async () => {
    const missing = join(tempDir(), 'none.pem');
    const { result } = await qweatherWith({ ...qweatherIds, QWEATHER_PRIVATE_KEY_FILE: missing });
    expect(result.error).toBeUndefined();
    expect(result.services).toEqual([]);
    expect(result.lines).toEqual([
      '服务 qweather 安装失败：QWEATHER_PRIVATE_KEY_FILE 指向的文件读不了（ENOENT）',
    ]);
    expect(result.lines!.join('\n')).not.toContain(missing);

    const empty = join(tempDir(), 'empty.pem');
    writeFileSync(empty, ' \n');
    const blank = await qweatherWith({ ...qweatherIds, QWEATHER_PRIVATE_KEY_FILE: empty });
    expect(blank.result.lines).toEqual([
      '服务 qweather 安装失败：QWEATHER_PRIVATE_KEY_FILE 指向的文件是空的',
    ]);
  });

  it('别的凭据缺着时不读文件：照缺凭据不装，不报文件读不了', async () => {
    const { result } = await qweatherWith({
      QWEATHER_API_HOST: 'abc123.def.qweatherapi.com',
      QWEATHER_PRIVATE_KEY_FILE: join(tempDir(), 'none.pem'),
    });
    expect(result.error).toBeUndefined();
    expect(result.lines).toEqual([
      '服务 qweather 未安装：缺少凭据 QWEATHER_DEVELOPER_ID、QWEATHER_PROJECT_ID、QWEATHER_KEY_ID',
    ]);
  });
});

describe('和风天气经服务层调用（本地 HTTP 服务代替和风天气）', () => {
  /** 清单里真的和风天气声明，地址换成本地服务；私钥现生成。返回服务层、本地服务、公钥 */
  async function qweatherLayer() {
    const server = await serve(
      ok('{"code":"200","minutely":[]}', { 'content-type': 'application/json' }),
    );
    const key = ed25519();
    const { layer } = assembleTools(
      [
        declarePlugin({
          name: 'qweather',
          credentials: qweatherPlugin.credentials,
          services: [{ ...qweatherService, baseUrl: server.origin }],
        }),
      ],
      { ...qweatherIds, QWEATHER_PRIVATE_KEY_FILE: key.file },
    );
    if (!layer) throw new Error('应当装上');
    return { layer, server, publicKey: key.publicKey };
  }

  it('分钟级降水：GET /v7/minutely/5m，经纬度是查询参数 location（逗号按查询串的规矩编码），带 JWT；lang 也收', async () => {
    const { layer, server, publicKey } = await qweatherLayer();

    const response = await layer.call('qweather', 'weather_minutely', {
      location: '121.47,31.23',
    });
    expect(response.status).toBe(200);
    expect(server.requests.map(({ path }) => path)).toEqual([
      '/v7/minutely/5m?location=121.47%2C31.23',
    ]);
    const [request] = server.requests;
    expect(new URL(request!.path, 'http://x').searchParams.get('location')).toBe('121.47,31.23');

    const token = /^Bearer (.+)$/.exec(String(request!.headers.authorization))![1]!;
    const [header, payload, signature] = token.split('.') as [string, string, string];
    const decode = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
    expect(decode(header)).toEqual({ alg: 'EdDSA', kid: 'key-id-0001' });
    expect(decode(payload)).toMatchObject({ iss: 'developer-id-1', sub: 'project-id-1' });
    expect(
      verify(
        null,
        Buffer.from(`${header}.${payload}`),
        publicKey,
        Buffer.from(signature, 'base64url'),
      ),
    ).toBe(true);

    await layer.call('qweather', 'weather_minutely', { location: '121.47,31.23', lang: 'zh' });
    expect(server.requests[1]!.path).toBe('/v7/minutely/5m?location=121.47%2C31.23&lang=zh');
  });
});

describe('工具的组（ADR-0023）', () => {
  // ADR-0030：插件照插件名排，高德地图（amap）、在线搜索（exa）、抓取网页（fetch）、Telegram 操作（telegram）
  it('仓库里的插件：高德地图、在线搜索、抓取网页、Telegram 操作（插件声明的名称、简介）在前，然后是外部服务、任务、监听、记忆；组里照发给模型的次序', () => {
    const { catalog } = assembleTools(plugins);

    expect(catalog!.groups).toEqual([
      {
        id: 'amap',
        title: '高德地图',
        desc: '经高德地图查找地点、查询路线。',
        plugin: 'amap',
        tools: ['search_places', 'plan_route'],
      },
      {
        id: 'exa',
        title: '在线搜索',
        desc: '经 Exa 搜索网页，返回标题、网址与摘录。',
        plugin: 'exa',
        tools: ['web_search'],
      },
      {
        id: 'fetch',
        title: '抓取网页',
        desc: '读取网页、GitHub 与维基百科的内容，转换为 Markdown。',
        plugin: 'fetch',
        tools: ['fetch'],
      },
      {
        id: 'telegram',
        title: 'Telegram 操作',
        desc: '由所有者要求时，删除消息，封禁、移出、禁言群成员。',
        plugin: 'telegram',
        tools: ['manage_messages', 'manage_member'],
      },
      {
        id: 'services',
        title: '外部服务',
        desc: '阅读服务文档，调用已安装的服务。',
        tools: ['read_docs', 'call_service'],
        needsService: true,
      },
      {
        id: 'tasks',
        title: '任务',
        desc: '创建、查看、修改、取消定时任务与监听任务。',
        tools: ['create_task', 'list_tasks', 'cancel_task', 'update_task'],
      },
      {
        id: 'monitors',
        title: '监听',
        desc: '测试监听任务的描述，查看监听任务保存的条目。',
        tools: ['try_monitor', 'read_feed'],
        needsService: true,
      },
      {
        id: 'memory',
        title: '记忆',
        desc: '新增、更新、删除会话的记忆。',
        tools: ['add_memory', 'update_memory', 'delete_memory'],
        master: 'LUOLI_MEMORY',
      },
      {
        id: 'history',
        title: '历史消息',
        desc: '检索、读取此会话中更早的消息。',
        tools: ['search_history', 'read_history'],
      },
      {
        id: 'files',
        title: '发送文件',
        desc: '把网上的文件或写好的文本文件发到会话中。',
        tools: ['send_file', 'send_text_file'],
      },
      {
        id: 'captions',
        title: '图像描述生成',
        desc: '开启时，图片以文字描述代替，减少每次请求上传的数据。仅触发回复的消息及其回复的消息中的图片附上原图，且仅在这次回复中；描述由回复所用的模型生成，同一张图仅生成一次。',
        tools: ['get_original_image'],
        master: 'LUOLI_IMAGE_CAPTIONS',
      },
      {
        id: 'worker',
        title: 'worker',
        tools: ['run_worker', 'stop_worker'],
        master: 'LUOLI_WORKER',
      },
      {
        id: 'location',
        title: '位置',
        desc: '查询用户的位置和历史位置，调整手机上报位置的间隔。',
        tools: locationToolNames,
      },
    ]);
  });

  it('插件没写名称时用第一个工具的显示名（没有显示名的是工具名）；没有工具的插件不成组；一个服务都没声明时没有外部服务、监听两组', () => {
    const titled = defineTool({
      name: 'lookup',
      title: '查一查',
      description: 'lookup',
      input: z.object({}),
      execute: () => 'ok',
    });
    const { catalog } = assembleTools([
      declarePlugin({ name: 'a', tools: [titled, tool('a2')] }),
      declarePlugin({ name: 'b', tools: [tool('b1')] }),
    ]);

    expect(catalog!.groups.map(({ id, title, tools }) => [id, title, tools])).toEqual([
      ['a', '查一查', ['lookup', 'a2']],
      ['b', 'b1', ['b1']],
      ['tasks', '任务', ['create_task', 'list_tasks', 'cancel_task', 'update_task']],
      ['memory', '记忆', ['add_memory', 'update_memory', 'delete_memory']],
      ['history', '历史消息', ['search_history', 'read_history']],
      ['files', '发送文件', ['send_file', 'send_text_file']],
      ['captions', '图像描述生成', ['get_original_image']],
      ['worker', 'worker', ['run_worker', 'stop_worker']],
      ['location', '位置', locationToolNames],
    ]);
    expect(catalog!.entries.slice(0, 2)).toEqual([
      { name: 'lookup', title: '查一查', plugin: 'a' },
      { name: 'a2', title: 'a2', plugin: 'a' },
    ]);
  });

  it('一个服务都没注册时：读文档、调服务、测试监听、查看动态不在工具里，开关照样有（核心服务的项，写在最外层；ADR-0030）', () => {
    const { catalog, settings } = assembleTools([
      declarePlugin({ name: 'a', tools: [tool('a1')] }),
    ]);
    const serviceTools = ['read_docs', 'call_service', 'try_monitor', 'read_feed'];
    const entries = catalog!.entries.map(({ name }) => name);
    for (const name of serviceTools) expect(entries).not.toContain(name);
    const switches = settings!.catalog.plugin.flatMap(({ name, owner }) =>
      owner.role === 'tool' ? [{ name, tool: owner.tool, plugin: owner.plugin }] : [],
    );
    for (const name of serviceTools) {
      expect(switches.find((entry) => entry.tool === name)).toEqual({
        name: `LUOLI_TOOL_${name.toUpperCase()}`,
        tool: name,
        plugin: undefined,
      });
    }
    // 次序同有服务时
    expect(switches.map(({ tool }) => tool)).toEqual(catalog!.switches.map(({ name }) => name));
  });
});
