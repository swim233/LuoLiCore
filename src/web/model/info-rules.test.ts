import { describe, expect, it } from 'vitest';
import type { SettingsService, SettingsTool, StartupItem } from '../../server/types';
import {
  dateTimeText,
  intervalText,
  markText,
  serviceView,
  settingsFilePath,
  startupRows,
  stateText,
  telegramLine,
  toolRows,
  uptimeText,
} from './info-rules';
import type { ToolGroupDef } from './info-rules';

/* 「工具与服务」「运行信息」的纯逻辑：工具分组成行、服务的几行字、运行了多久、Telegram 那一行、启动项的表 */

const groups: ToolGroupDef[] = [
  { name: '抓取', tools: ['fetch'], desc: '读网页', plugin: 'fetch' },
  { name: '服务', tools: ['read_docs', 'call_service'], desc: '读文档', needsService: true },
  { name: '任务', tools: ['create_task', 'list_tasks'], desc: '管任务' },
];
const tool = (name: string, more: Partial<SettingsTool> = {}): SettingsTool => ({
  name,
  title: name,
  enabled: true,
  installed: true,
  testable: false,
  ...more,
});

describe('toolRows', () => {
  it('一组的工具都装上了：已安装，来源取接口给的插件，没有就是核心服务', () => {
    const rows = toolRows(
      [
        tool('fetch', { plugin: 'fetch' }),
        tool('read_docs'),
        tool('call_service'),
        tool('create_task'),
        tool('list_tasks'),
      ],
      groups,
    );
    expect(rows.map((r) => [r.name, r.from, markText(r.mark), r.needs])).toEqual([
      ['抓取', '插件 fetch', '已安装', false],
      ['服务', '核心服务', '已安装', false],
      ['任务', '核心服务', '已安装', false],
    ]);
    expect(rows[0].tools).toEqual(['fetch']);
    expect(rows[0].desc).toBe('读网页');
  });

  it('要有服务才有的工具，接口里没有：未安装，小字后面接「请至少安装一个服务」；别的组没有也只写未安装', () => {
    const rows = toolRows([tool('fetch', { plugin: 'fetch' })], groups);
    expect(rows[1]).toMatchObject({ mark: { kind: 'absent' }, needs: true, from: '核心服务' });
    expect(markText(rows[1].mark)).toBe('未安装');
    expect(rows[2]).toMatchObject({ mark: { kind: 'absent' }, needs: false });
  });

  it('接口列出因为一个服务都没安装而没有的工具（needsService）：照旧当它们不在，那一组写未安装、接「请至少安装一个服务」', () => {
    const rows = toolRows(
      [
        tool('fetch', { plugin: 'fetch' }),
        tool('read_docs', { installed: false, needsService: true }),
        tool('call_service', { installed: false, needsService: true }),
        tool('create_task'),
        tool('list_tasks'),
      ],
      groups,
    );
    expect(rows).toHaveLength(3);
    expect(rows[1]).toMatchObject({ mark: { kind: 'absent' }, needs: true });
    expect(markText(rows[1].mark)).toBe('未安装');
  });

  it('没有工具时来源用面板里写的插件名', () => {
    expect(toolRows([], groups)[0].from).toBe('插件 fetch');
  });

  it('插件的工具缺环境变量：未安装：缺少 {变量}，几个变量用顿号连起来、不重复', () => {
    const rows = toolRows(
      [tool('fetch', { plugin: 'fetch', installed: false, missing: ['A_KEY', 'B_KEY'] })],
      groups,
    );
    expect(rows[0].mark).toEqual({ kind: 'missing', vars: ['A_KEY', 'B_KEY'] });
    expect(markText(rows[0].mark)).toBe('未安装：缺少 A_KEY、B_KEY');
    const two = toolRows(
      [
        tool('read_docs', { installed: false, missing: ['X'] }),
        tool('call_service', { installed: false, missing: ['X', 'Y'] }),
      ],
      groups,
    );
    expect(markText(two[1].mark)).toBe('未安装：缺少 X、Y');
  });

  it('一组里有的装上了有的没装上：按没装上的写', () => {
    const rows = toolRows(
      [tool('read_docs'), tool('call_service', { installed: false, missing: ['K'] })],
      groups,
    );
    expect(rows[1].mark).toEqual({ kind: 'missing', vars: ['K'] });
  });

  it('组的开关关着：写「已关闭」，不管装没装上；开着（或设置里读不到这一项）照常写', () => {
    const withSwitch: ToolGroupDef[] = [
      ...groups,
      { name: '记忆', tools: ['add_memory'], desc: '管记忆', switch: 'LUOLI_MEMORY' },
    ];
    const api = [tool('add_memory')];
    const off = toolRows(api, withSwitch, (name) => name !== 'LUOLI_MEMORY').at(-1)!;
    expect(off.mark).toEqual({ kind: 'off' });
    expect(markText(off.mark)).toBe('已关闭');
    expect(off.needs).toBe(false);
    expect(toolRows([], withSwitch, () => false).at(-1)!.mark).toEqual({ kind: 'off' });
    expect(toolRows(api, withSwitch, () => true).at(-1)!.mark).toEqual({ kind: 'installed' });
    expect(toolRows(api, withSwitch).at(-1)!.mark).toEqual({ kind: 'installed' });
    // 没有开关的组不受影响
    expect(toolRows(api, withSwitch, () => false)[0]!.mark).toEqual({ kind: 'absent' });
  });

  it('接口里有、几组里没有的工具：各占一行，名称写工具的名字，没有说明，次序照接口，排在几组后面', () => {
    const rows = toolRows(
      [
        tool('zeta', { plugin: 'z', installed: false, missing: ['Z_KEY'] }),
        tool('fetch'),
        tool('alpha'),
      ],
      groups,
    );
    expect(rows.slice(3)).toEqual([
      {
        key: 'zeta',
        name: 'zeta',
        tools: [],
        from: '插件 z',
        mark: { kind: 'missing', vars: ['Z_KEY'] },
        needs: false,
      },
      {
        key: 'alpha',
        name: 'alpha',
        tools: [],
        from: '核心服务',
        mark: { kind: 'installed' },
        needs: false,
      },
    ]);
    expect(rows[3].desc).toBeUndefined();
  });
});

const svc = (more: Partial<SettingsService> = {}): SettingsService => ({
  name: 'demo',
  title: '演示服务',
  summary: '一句话。',
  plugin: 'demo',
  enabled: true,
  testable: false,
  installed: true,
  endpoints: 6,
  minIntervalSeconds: 300,
  env: [
    { name: 'A', set: true },
    { name: 'B', set: true },
  ],
  maxRequestsPerDay: 1500,
  requestsToday: 132,
  ...more,
});

describe('serviceView', () => {
  it('装上的：小字、今日请求和上限、凭据都设了', () => {
    const v = serviceView(svc());
    expect(v.meta).toBe('插件 demo · 6 个接口 · 监听最短间隔 5 分钟');
    expect(v.mark).toEqual({ kind: 'installed' });
    expect(v.usage).toEqual({ used: 132, cap: 1500 });
    expect(v.creds).toBe('2 项，均已设置');
  });
  it('没装上：没有用量，凭据写有几项没设置，标记写缺的变量', () => {
    const v = serviceView(
      svc({
        installed: false,
        missing: ['B'],
        maxRequestsPerDay: undefined,
        requestsToday: undefined,
        env: [
          { name: 'A', set: true },
          { name: 'B', set: false },
        ],
      }),
    );
    expect(v.usage).toBeUndefined();
    expect(v.creds).toBe('2 项，1 项未设置');
    expect(markText(v.mark)).toBe('未安装：缺少 B');
  });
  it('凭据一项都没设置：写均未设置', () => {
    const v = serviceView(
      svc({
        installed: false,
        missing: ['A', 'B'],
        maxRequestsPerDay: undefined,
        requestsToday: undefined,
        env: [
          { name: 'A', set: false },
          { name: 'B', set: false },
        ],
      }),
    );
    expect(v.creds).toBe('2 项，均未设置');
  });
  it('今天还没有请求（接口没给请求数）算 0；没有声明环境变量的不写凭据', () => {
    expect(serviceView(svc({ requestsToday: undefined })).usage).toEqual({ used: 0, cap: 1500 });
    expect(serviceView(svc({ env: [] })).creds).toBeUndefined();
  });
  it('监听最短间隔不是整分钟时写秒', () => {
    expect(intervalText(300)).toBe('5 分钟');
    expect(intervalText(90)).toBe('90 秒');
    expect(serviceView(svc({ minIntervalSeconds: 45 })).meta).toContain('监听最短间隔 45 秒');
  });
});

describe('运行了多久', () => {
  const MIN = 60_000;
  it('几天几小时、几小时几分钟、几分钟、不到 1 分钟', () => {
    expect(uptimeText(3 * 1440 * MIN + 4 * 60 * MIN + 12 * MIN)).toBe('3 天 4 小时');
    expect(uptimeText(1440 * MIN)).toBe('1 天');
    expect(uptimeText(5 * 60 * MIN + 7 * MIN)).toBe('5 小时 7 分钟');
    expect(uptimeText(60 * MIN)).toBe('1 小时');
    expect(uptimeText(3 * 1440 * MIN + 12 * MIN)).toBe('3 天');
    expect(uptimeText(2 * 60 * MIN)).toBe('2 小时');
    expect(uptimeText(42 * MIN + 30_000)).toBe('42 分钟');
    expect(uptimeText(59_999)).toBe('不到 1 分钟');
    expect(uptimeText(-5)).toBe('不到 1 分钟');
  });
  it('状态那一行：启动时间还不知道时只写运行中', () => {
    expect(stateText(null, 1000)).toBe('运行中');
    expect(stateText(0, 90 * 60_000)).toBe('运行中 · 已运行 1 小时 30 分钟');
    expect(stateText(0, 3 * 60 * MIN)).toBe('运行中 · 已运行 3 小时');
  });
  it('连接中断时只写连接中断，不带时长', () => {
    expect(stateText(0, 90 * 60_000, true)).toBe('连接中断');
    expect(stateText(null, 1000, true)).toBe('连接中断');
  });
  it('启动时间写本机时区的年月日时分', () => {
    const at = new Date(2026, 10, 22, 6, 5).getTime();
    expect(dateTimeText(at)).toBe('2026-11-22 06:05');
  });
});

describe('telegramLine', () => {
  it('没启动、连上了（有无用户名）、离线（有无上次在线的时间）', () => {
    expect(telegramLine({ enabled: false, online: true, lastOnlineAt: null })).toEqual({
      tone: undefined,
      text: '未启动',
    });
    expect(
      telegramLine({ enabled: true, online: true, username: 'demo_bot', lastOnlineAt: null }),
    ).toEqual({ tone: 'ok', text: '已连接 · @demo_bot' });
    expect(telegramLine({ enabled: true, online: true, lastOnlineAt: null }).text).toBe('已连接');
    const at = new Date(2026, 10, 22, 9, 7).getTime();
    expect(telegramLine({ enabled: true, online: false, lastOnlineAt: at }).text).toBe(
      '离线 · 上次在线 09:07',
    );
    expect(telegramLine({ enabled: true, online: false, lastOnlineAt: null }).text).toBe('离线');
  });
});

describe('启动项', () => {
  const startup: StartupItem[] = [
    { name: 'LUOLI_WEB_PORT', value: '127.0.0.1:7777' },
    { name: 'LUOLI_TELEGRAM_TOKEN', secret: true, set: true },
    { name: 'LUOLI_DB', value: '/srv/data/luoli.db' },
    { name: 'LUOLI_NEW_THING', value: 'x' },
    { name: 'LUOLI_SETTINGS_FILE', value: '/srv/data/settings.json' },
  ];
  it('照接口的次序，不含 Bot token 和设置文件；名目照 labels，没有的写环境变量名', () => {
    expect(startupRows(startup, { LUOLI_WEB_PORT: '监听地址', LUOLI_DB: '主库' })).toEqual([
      { name: 'LUOLI_WEB_PORT', label: '监听地址', value: '127.0.0.1:7777' },
      { name: 'LUOLI_DB', label: '主库', value: '/srv/data/luoli.db' },
      { name: 'LUOLI_NEW_THING', label: 'LUOLI_NEW_THING', value: 'x' },
    ]);
  });
  it('设置文件的路径单独取', () => {
    expect(settingsFilePath(startup)).toBe('/srv/data/settings.json');
    expect(settingsFilePath([])).toBeUndefined();
  });
});
