import { ApiError } from '../model/api';
import type {
  SettingGroup,
  SettingItem,
  SettingKind,
  SettingProblemItem,
  SettingSource,
  SettingValue,
  SettingsPatchResponse,
  SettingsResponse,
  SettingsService,
  SettingsTestResponse,
  SettingsTool,
  StartupItem,
} from '../../server/types';
import { devUi } from './demo-state';

/* 模拟的设置（开发模式）：形状和洛璃服务的 GET、PATCH /api/settings 一致（28 项、值和来历、恢复以后是什么、白名单的名称），
   校验照服务的几条主要规则（必填、范围、唤醒词至少一个、id 是数字、等待合并不能大于最长等待），够演示就行。
   值、地址、id、名称都是假的。保存的结果（成功、被拒、失败）和读取的结果由演示面板里的开关定（devUi）。 */

interface Def {
  name: string;
  group: SettingGroup;
  kind: SettingKind;
  required?: true;
  default?: SettingValue;
  min?: number;
  max?: number;
  /** 一开始的值和来历（不写：用默认值） */
  initial?: { value: SettingValue; source: 'env' | 'file' };
}

const DEFS: Def[] = [
  { name: 'LUOLI_NAME', group: 'general', kind: 'text', default: '洛璃' },
  {
    name: 'LUOLI_WEB_NAME',
    group: 'general',
    kind: 'text',
    default: 'user',
    initial: { value: '星河', source: 'env' },
  },
  { name: 'LUOLI_REQUEST_LOG', group: 'general', kind: 'switch', default: true },
  {
    name: 'LUOLI_REQUEST_LOG_DAYS',
    group: 'general',
    kind: 'int',
    default: 30,
    min: 0,
    max: 36500,
  },
  {
    name: 'LUOLI_BASE_URL',
    group: 'model',
    kind: 'url',
    required: true,
    initial: { value: 'https://llm.example.invalid/v1', source: 'env' },
  },
  {
    name: 'LUOLI_API_KEY',
    group: 'model',
    kind: 'secret',
    initial: { value: 'set', source: 'env' },
  },
  {
    name: 'LUOLI_MODEL',
    group: 'model',
    kind: 'text',
    required: true,
    initial: { value: 'demo-chat', source: 'env' },
  },
  { name: 'LUOLI_MAX_RETRIES', group: 'model', kind: 'int', default: 2, min: 0 },
  {
    name: 'LUOLI_FIRST_CHUNK_TIMEOUT',
    group: 'model',
    kind: 'int',
    default: 60,
    min: 1,
    max: 2147483,
  },
  { name: 'LUOLI_CHUNK_TIMEOUT', group: 'model', kind: 'int', default: 30, min: 1, max: 2147483 },
  {
    name: 'LUOLI_MAX_STEPS',
    group: 'reply',
    kind: 'int',
    default: 50,
    min: 2,
    initial: { value: 80, source: 'file' },
  },
  { name: 'LUOLI_REPLY_TIMEOUT', group: 'reply', kind: 'int', default: 600, min: 1, max: 2147483 },
  { name: 'LUOLI_TOOL_TIMEOUT', group: 'reply', kind: 'int', default: 60, min: 1, max: 2147483 },
  { name: 'LUOLI_TOOL_HISTORY_CHARS', group: 'reply', kind: 'int', default: 2000, min: 1 },
  { name: 'LUOLI_IDLE_MINUTES', group: 'reply', kind: 'int', default: 240, min: 1 },
  { name: 'LUOLI_COMPRESS_TOKENS', group: 'reply', kind: 'int', default: 300000, min: 1 },
  { name: 'LUOLI_KEEP_MESSAGES', group: 'reply', kind: 'int', default: 20, min: 1 },
  { name: 'LUOLI_SUMMARY_MAX_CHARS', group: 'reply', kind: 'int', default: 1500, min: 1 },
  { name: 'LUOLI_MEMORY', group: 'reply', kind: 'switch', default: true },
  {
    name: 'LUOLI_TELEGRAM_CHATS',
    group: 'telegram',
    kind: 'ids',
    default: [],
    initial: { value: ['-1001234500001', '-1001234500002', '-1001234500003'], source: 'env' },
  },
  {
    name: 'LUOLI_TELEGRAM_USERS',
    group: 'telegram',
    kind: 'ids',
    default: [],
    initial: { value: ['700000001', '700000009'], source: 'env' },
  },
  {
    name: 'LUOLI_WAKE_WORDS',
    group: 'telegram',
    kind: 'words',
    default: ['nori'],
    initial: { value: ['nori', '洛璃'], source: 'file' },
  },
  {
    name: 'LUOLI_TELEGRAM_WAIT_SECONDS',
    group: 'telegram',
    kind: 'int',
    default: 2,
    min: 1,
    max: 60,
  },
  {
    name: 'LUOLI_TELEGRAM_MAX_WAIT_SECONDS',
    group: 'telegram',
    kind: 'int',
    default: 8,
    min: 1,
    max: 120,
  },
  { name: 'LUOLI_TELEGRAM_STALE_MINUTES', group: 'telegram', kind: 'int', default: 60, min: 1 },
  { name: 'LUOLI_TELEGRAM_RICH', group: 'telegram', kind: 'switch', default: true },
  { name: 'LUOLI_TELEGRAM_USAGE', group: 'telegram', kind: 'switch', default: true },
  {
    name: 'LUOLI_TELEGRAM_ERROR_TEXT',
    group: 'telegram',
    kind: 'text',
    default: '（出了点问题，稍后再试）',
  },
];

/** 核心服务认得的会话：id → 名称（白名单里 id 旁边的名称；没有的显示「尚无会话」） */
const NAMES: Record<string, string> = {
  '-1001234500001': '星空观测站',
  '-1001234500002': '读书会',
  '700000001': '小雨',
};

/* 只读的几样（形状照服务的 StartupItem、SettingsTool、SettingsService；值都是假的） */
const STARTUP: StartupItem[] = [
  { name: 'LUOLI_WEB_PORT', value: '127.0.0.1:7777' },
  { name: 'LUOLI_TELEGRAM_TOKEN', secret: true, set: true },
  { name: 'LUOLI_TELEGRAM_API_URL', value: 'https://bot-api.example.invalid' },
  { name: 'LUOLI_PROMPT', value: '/srv/luoli/persona.md' },
  { name: 'LUOLI_DB', value: '/srv/luoli/data/luoli.db' },
  { name: 'LUOLI_FILES_DIR', value: '/srv/luoli/data/files' },
  { name: 'LUOLI_REQUESTS_DB', value: '/srv/luoli/data/requests.db' },
  { name: 'LUOLI_WEB_DB', value: '/srv/luoli/data/web.db' },
  { name: 'LUOLI_FEEDS_DB', value: '/srv/luoli/data/feeds.db' },
  { name: 'LUOLI_SETTINGS_FILE', value: '/srv/luoli/data/settings.json' },
];

const QWEATHER_ENV = [
  'QWEATHER_API_HOST',
  'QWEATHER_DEVELOPER_ID',
  'QWEATHER_PROJECT_ID',
  'QWEATHER_KEY_ID',
  'QWEATHER_PRIVATE_KEY_FILE',
];

/** 工具：照发给模型的次序（插件的、服务的两个、任务的四个、监听的两个、记忆的三个）；一个服务都没装上时没有服务的两个和监听的两个；
 *  缺环境变量的演示里另有一个假插件的工具，没装上，用来看「未安装：缺少 …」和「几组里没有的工具」 */
function toolsFor(mode: 'installed' | 'missing' | 'none'): SettingsTool[] {
  const serviceOn = mode === 'installed';
  const tools: Array<Omit<SettingsTool, 'title' | 'enabled' | 'testable'>> = [
    { name: 'fetch', plugin: 'fetch', installed: true },
    ...(mode === 'missing'
      ? [{ name: 'demo_search', plugin: 'demo', installed: false, missing: ['DEMO_SEARCH_KEY'] }]
      : []),
    ...(serviceOn
      ? [
          { name: 'read_docs', installed: true },
          { name: 'call_service', installed: true },
        ]
      : []),
    { name: 'create_task', installed: true },
    { name: 'list_tasks', installed: true },
    { name: 'update_task', installed: true },
    { name: 'cancel_task', installed: true },
    ...(serviceOn
      ? [
          { name: 'try_monitor', installed: true },
          { name: 'read_feed', installed: true },
        ]
      : []),
    // 记忆的三个工具（ADR-0019）：核心服务自己的，不依赖服务；设置里的 LUOLI_MEMORY 关着时不给模型，但仍然装着
    { name: 'add_memory', installed: true },
    { name: 'update_memory', installed: true },
    { name: 'delete_memory', installed: true },
  ];
  // 显示名、开关、能不能测试（ADR-0023）：面板这时还不用，先照工具名、都开着、都不能测（模拟数据在面板那几步重写）
  return tools.map((tool) => ({ ...tool, title: tool.name, enabled: true, testable: false }));
}

function servicesFor(mode: 'installed' | 'missing' | 'none'): SettingsService[] {
  if (mode === 'none') return [];
  const installed = mode === 'installed';
  return [
    {
      name: 'qweather',
      title: '和风天气',
      summary: '实时天气、分钟级降水、逐小时与逐天预报、天气预警。',
      plugin: 'qweather',
      enabled: true,
      testable: true,
      installed,
      ...(installed ? {} : { missing: QWEATHER_ENV.slice(3) }),
      endpoints: 6,
      minIntervalSeconds: 300,
      env: QWEATHER_ENV.map((name, i) => ({ name, set: installed || i < 3 })),
      ...(installed ? { maxRequestsPerDay: 1500, requestsToday: 132 } : {}),
    },
  ];
}

interface State {
  def: Def;
  value?: SettingValue;
  source: SettingSource;
  /** 去掉设置文件里的值（恢复）以后是什么 */
  base: { source: 'env' | 'default'; value?: SettingValue };
}

const same = (a: SettingValue | undefined, b: SettingValue | undefined) =>
  Array.isArray(a) && Array.isArray(b)
    ? a.length === b.length && a.every((x, i) => x === b[i])
    : a === b;
const copy = (v: SettingValue | undefined) => (Array.isArray(v) ? [...v] : v);
const delay = (ms: number) => new Promise<void>((res) => setTimeout(res, ms));

export class MockSettings {
  private states = new Map<string, State>();

  constructor() {
    this.reset();
  }

  reset() {
    this.states.clear();
    for (const def of DEFS) {
      const init = def.initial;
      this.states.set(def.name, {
        def,
        value: copy(init ? init.value : def.default),
        source: init ? init.source : 'default',
        // 去掉设置文件里的值以后：来历是环境变量的退回它，其余退回默认值
        base:
          init?.source === 'env'
            ? { source: 'env', value: copy(init.value) }
            : { source: 'default', value: copy(def.default) },
      });
    }
  }

  /** 各项此刻的样子（和服务的 settingItems 一致：密钥只给有没有；整数项给范围；白名单给认得的名称；来历是设置文件的给「恢复以后」） */
  items(): SettingItem[] {
    return [...this.states.values()].map(({ def, value, source, base }): SettingItem => {
      const common = { name: def.name, group: def.group, source, required: !!def.required };
      if (def.kind === 'secret') {
        return {
          ...common,
          kind: 'secret',
          set: typeof value === 'string' && value !== '',
          ...(source === 'file'
            ? {
                fallback: {
                  source: base.source,
                  set: typeof base.value === 'string' && base.value !== '',
                },
              }
            : {}),
        };
      }
      return {
        ...common,
        kind: def.kind as Exclude<SettingKind, 'secret'>,
        ...(value !== undefined ? { value: copy(value) } : {}),
        ...(def.default !== undefined ? { default: copy(def.default) } : {}),
        ...(def.kind === 'int'
          ? { min: def.min, ...(def.max !== undefined ? { max: def.max } : {}) }
          : {}),
        ...(def.kind === 'ids'
          ? {
              names: Object.fromEntries(
                (value as string[]).filter((id) => id in NAMES).map((id) => [id, NAMES[id]]),
              ),
            }
          : {}),
        ...(source === 'file'
          ? {
              fallback: {
                source: base.source,
                ...(base.value !== undefined ? { value: copy(base.value) } : {}),
              },
            }
          : {}),
      } as SettingItem;
    });
  }

  async read(): Promise<SettingsResponse> {
    await delay(160);
    if (devUi.get().settingsRead === 'fail') throw new ApiError('请求失败（HTTP 404）', 404);
    const mode = devUi.get().service;
    return {
      items: this.items(),
      startup: STARTUP,
      tools: toolsFor(mode),
      // 工具的组（ADR-0023）：面板这时还不用，照旧用自己的 TOOL_GROUPS
      toolGroups: [],
      services: servicesFor(mode),
    };
  }

  /** 校验一个值，不过时给原因（文字照服务的说法） */
  private problem(
    name: string,
    v: SettingValue,
    merged: (name: string) => SettingValue | undefined,
  ) {
    const st = this.states.get(name);
    if (!st) return { name, code: 'unknown', text: '不认识的项' } satisfies SettingProblemItem;
    const { def } = st;
    const bad = (
      code: SettingProblemItem['code'],
      text: string,
      more?: Partial<SettingProblemItem>,
    ) => ({ name, code, text, ...more }) satisfies SettingProblemItem;
    switch (def.kind) {
      case 'text':
      case 'url':
      case 'secret': {
        if (typeof v !== 'string') return bad('type', '值的类型有误');
        const t = v.trim();
        if (!t) return def.required ? bad('required', '须填写') : null;
        if (def.kind === 'url') {
          if (!URL.canParse(t)) return bad('url', '不是合法的 URL');
          if (!/^https?:$/.test(new URL(t).protocol))
            return bad('url-scheme', '须以 http:// 或 https:// 开头');
        }
        return null;
      }
      case 'switch':
        return typeof v === 'boolean' ? null : bad('type', '值的类型有误');
      case 'int': {
        if (typeof v !== 'number' || !Number.isInteger(v)) return bad('type', '值的类型有误');
        const min = def.min ?? 0;
        if (v < min || (def.max !== undefined && v > def.max)) {
          return def.max === undefined
            ? bad('int-min', `须为不小于 ${min} 的整数`, { min })
            : bad('int-range', `须为 ${min} 至 ${def.max} 之间的整数`, { min, max: def.max });
        }
        if (name === 'LUOLI_TELEGRAM_WAIT_SECONDS') {
          const max = merged('LUOLI_TELEGRAM_MAX_WAIT_SECONDS');
          if (typeof max === 'number' && v > max)
            return bad('wait-order', '不可大于 LUOLI_TELEGRAM_MAX_WAIT_SECONDS');
        }
        if (name === 'LUOLI_TELEGRAM_MAX_WAIT_SECONDS') {
          const wait = merged('LUOLI_TELEGRAM_WAIT_SECONDS');
          if (typeof wait === 'number' && v < wait)
            return bad('max-wait-order', '不可小于 LUOLI_TELEGRAM_WAIT_SECONDS');
        }
        return null;
      }
      case 'ids': {
        if (!Array.isArray(v)) return bad('type', '值的类型有误');
        const i = v.findIndex((x) => x.trim() && !/^-?\d+$/.test(x.trim()));
        return i >= 0 ? bad('ids', `第 ${i + 1} 项不是数字 id`, { item: i + 1 }) : null;
      }
      case 'words':
        if (!Array.isArray(v)) return bad('type', '值的类型有误');
        return v.some((x) => x.trim()) ? null : bad('words', '须至少包含一个唤醒词');
    }
  }

  /** 改设置：几项一起成败。onChange：变了以后推 settings 事件（真实的服务在响应之前推） */
  async patch(
    values: Record<string, SettingValue | null>,
    onChange: (items: SettingItem[]) => void,
  ): Promise<SettingsPatchResponse> {
    await delay(420);
    const mode = devUi.get().settingsSave;
    if (mode === 'fail') throw new ApiError('与核心服务的连接中断', 0);
    const entries = Object.entries(values);
    if (mode === 'reject') {
      throw new ApiError('有项不合规', 400, [
        { name: entries[0]?.[0] ?? '', code: 'type', text: '值的类型有误' },
      ]);
    }
    const merged = (name: string) => {
      const v = name in values ? values[name] : undefined;
      return v === null || v === undefined ? this.states.get(name)?.value : v;
    };
    const problems: SettingProblemItem[] = [];
    for (const [name, v] of entries) {
      if (v === null) {
        if (!this.states.has(name)) problems.push({ name, code: 'unknown', text: '不认识的项' });
        continue;
      }
      const p = this.problem(name, v, merged);
      if (p) problems.push(p);
    }
    if (problems.length) throw new ApiError('有项不合规', 400, problems);
    let changed = false;
    for (const [name, v] of entries) {
      const st = this.states.get(name)!;
      if (v === null) {
        if (st.source !== 'file') continue;
        st.value = copy(st.base.value);
        st.source = st.base.source;
        changed = true;
        continue;
      }
      const next = this.canonical(st.def, v);
      if (same(next, st.value)) continue;
      st.value = next;
      st.source = 'file';
      changed = true;
    }
    if (changed) onChange(this.items());
    return { items: this.items() };
  }

  private keyN = 0;
  /** 规范的写法：文字去掉首尾空白，唤醒词转小写去重；密钥不留原文（只有有没有设置），每次替换换一个标记，才分得出「换了一把」 */
  private canonical(def: Def, v: SettingValue): SettingValue {
    if (def.kind === 'secret') return String(v).trim() === '' ? '' : `set-${++this.keyN}`;
    if (typeof v === 'string') return v.trim();
    if (!Array.isArray(v)) return v;
    const xs = v.map((x) => x.trim()).filter(Boolean);
    return def.kind === 'words' ? [...new Set(xs.map((x) => x.toLowerCase()))] : xs;
  }

  /** 演示：另一个标签页改了「最多步数」（推 settings 事件，不经过这一页的保存） */
  external(onChange: (items: SettingItem[]) => void) {
    const st = this.states.get('LUOLI_MAX_STEPS')!;
    st.value = Number(st.value) + 1;
    st.source = 'file';
    onChange(this.items());
  }

  /** 演示：另一个标签页把「模型」改成了 value（接口三项里的一项；推 settings 事件） */
  externalModel(value: string, onChange: (items: SettingItem[]) => void) {
    const st = this.states.get('LUOLI_MODEL')!;
    st.value = value;
    st.source = 'file';
    onChange(this.items());
  }

  /**
   * 测试连接：只收接口三项，规矩同改设置（叠到当前的值上看）；结果由演示面板里「测试连接的结果」定：
   * 通、不通（接口回了错）、核心服务没响应。不保存，不推事件
   */
  async test(values: Record<string, SettingValue | null>): Promise<SettingsTestResponse> {
    await delay(900);
    const mode = devUi.get().settingsProbe;
    if (mode === 'down') throw new ApiError('与核心服务的连接中断', 0);
    const entries = Object.entries(values);
    const problems: SettingProblemItem[] = entries
      .filter(([name]) => !['LUOLI_BASE_URL', 'LUOLI_API_KEY', 'LUOLI_MODEL'].includes(name))
      .map(([name]) => ({ name, code: 'not-testable', text: '不能用于测试连接' }));
    const merged = (name: string) => {
      const v = name in values ? values[name] : undefined;
      return v === null || v === undefined ? this.states.get(name)?.value : v;
    };
    for (const [name, v] of entries) {
      if (v === null || problems.some((p) => p.name === name)) continue;
      const p = this.problem(name, v, merged);
      if (p) problems.push(p);
    }
    if (problems.length) throw new ApiError('有项不合规', 400, problems);
    const model = String(merged('LUOLI_MODEL') ?? '');
    if (mode === 'fail') {
      return {
        ok: false,
        durationMs: 340,
        error: '请求失败（401）：Incorrect API key provided: ***',
      };
    }
    return { ok: true, model, durationMs: 812 };
  }
}
