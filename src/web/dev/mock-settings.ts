import { ApiError } from '../model/api';
import type {
  EmbeddingTestResponse,
  HistoryStatusResponse,
  SettingGroup,
  SettingItem,
  SettingKind,
  SettingOwner,
  SettingProblemItem,
  SettingSource,
  SettingValue,
  SettingsEvent,
  SettingsPatchResponse,
  SettingsProbeRequest,
  SettingsProbeResponse,
  SettingsResponse,
  SettingsService,
  SettingsTestResponse,
  SettingsTool,
  SettingsToolGroup,
  StartupItem,
} from '../../server/types';
import { isTimeZone } from '../model/settings-rules';
import { devUi } from './demo-state';

/* 模拟的设置（开发模式）：形状和洛璃服务的 GET、PATCH /api/settings 一致（28 项、值和来历、恢复以后是什么、白名单的名称），
   校验照服务的几条主要规则（必填、范围、唤醒词至少一个、id 是数字、等待合并不能大于最长等待），够演示就行。
   值、地址、id、名称都是假的。保存的结果（成功、被拒、失败）和读取的结果由演示面板里的开关定（devUi）。
   ADR-0023：28 项后面接插件的项（抓取网页、在线搜索、和风天气的凭据和设置项，服务自动有的三项）和每个工具的开关，
   工具、工具的组、服务的情况（装没装上、缺什么、用量）都由这些项现算，规矩照真的接口（凭据不齐是未安装、组的开关是各工具的开关合成的）。
   POST /api/settings/probe 的结果由演示面板里「测试连接的结果」定。更细的模拟（各种出错）以后再补。 */

interface Def {
  name: string;
  group: SettingGroup;
  kind: SettingKind;
  required?: true;
  default?: SettingValue;
  min?: number;
  max?: number;
  /** 只许这几个值的整数项（Files API 文件保留时间） */
  options?: number[];
  /** 一开始的值和来历（不写：用默认值） */
  initial?: { value: SettingValue; source: 'env' | 'file' };
  /** 没填写时没有值也没有默认值（时区、登录通知；接口里这一项没有 value、default） */
  unset?: true;
  /** 插件的项（ADR-0023）才有 */
  title?: string;
  owner?: SettingOwner;
  desc?: string;
  unit?: string;
  step?: number;
  multiline?: true;
  /** 能由文件给出的凭据：那个环境变量设没设 */
  file?: { env: string; set: boolean };
  /** 插件给这一项报了一行状态（ADR-0025）；字由演示面板里「浏览器渲染的状态」定（devUi.renderStatus），空的就没有这一项 */
  reportsStatus?: true;
  /** 只在演示面板的「场景」选了「两个服务」时才有的项 */
  scene?: 'wide';
}

/* ---------- 工具、插件、服务（形状照服务的 SettingsTool、SettingsToolGroup、SettingsService） ---------- */

interface ToolSpec {
  name: string;
  title: string;
  plugin?: string;
  /** 缺这几项凭据时没装上 */
  creds?: string[];
  needsService?: true;
  testable?: true;
  description: string;
  calls: { total: number; failed: number };
  /** 只在「两个服务」的场景里有 */
  scene?: 'wide';
}

/** 全部可能出现的工具，照发给模型的次序（插件的、服务的两个、任务的四个、监听的两个、记忆的三个）。说明是模拟的字，不是真的提示词 */
const CATALOG: ToolSpec[] = [
  {
    name: 'fetch',
    title: '抓取网页',
    plugin: 'fetch',
    // 照 plugins/fetch/index.ts 的 description 抄（面板不能引插件的代码）
    description: [
      '此工具用于访问网址（http、https），工具会把网页转成 Markdown 返回给你。会话中有人发了链接、问到网页上的内容，或者需要某个网页上的信息时可以使用此工具。此工具不能搜索，只能读给定的网址；此工具无法访问内网地址。',
      '结果开头几行为元数据（URL、标题、长度等），`---` 之后是正文。正文太长时一次只给一段，头部「长度」一行给出接着读用的参数；offset 按同一个 mode 和 render 计，更换其中任何一个时从 0 读起。',
      '默认只取文章正文；要看评论区等正文以外的内容，用 mode: "page" 再次调用工具。',
      '部分网页须执行 JavaScript 才显示内容，工具认出时会自动在浏览器中渲染后再读取。结果中只有导航、「加载中」等，没有正文时，可以填写 render: true 再次调用。',
    ].join('\n'),
    calls: { total: 23, failed: 2 },
  },
  {
    name: 'web_search',
    title: '在线搜索',
    plugin: 'exa',
    creds: ['EXA_API_KEY'],
    testable: true,
    description:
      '此工具用于在线搜索网页。需要新近的信息、需要查证，或有人要求查找资料时使用；已知网址时用 fetch 直接读取。\n结果为若干条网页，每条给出标题、网址、发布日期和与查询相关的原文摘录。摘录不足以回答时，用 fetch 读取对应的网址。\n查询使用哪种语言，结果多为哪种语言；需要英文资料时用英文填写 query。',
    calls: { total: 12, failed: 1 },
  },
  {
    name: 'geo_lookup',
    title: '地点查询',
    plugin: 'maps',
    creds: ['MAPS_KEY', 'MAPS_REGION'],
    testable: true,
    scene: 'wide',
    description: '此工具用于按名称查询地点，结果给出地点的名称、地址和经纬度。',
    calls: { total: 6, failed: 0 },
  },
  {
    name: 'route_plan',
    title: '路线规划',
    plugin: 'maps',
    creds: ['MAPS_KEY', 'MAPS_REGION'],
    scene: 'wide',
    description: '此工具用于规划两个地点之间的路线，结果给出距离、用时和途经的道路。',
    calls: { total: 3, failed: 1 },
  },
  {
    name: 'read_docs',
    title: '读取文档',
    needsService: true,
    description:
      '此工具用于读取已安装服务的文档，或读取监听任务的写法。调用服务、创建监听任务之前先读文档。',
    calls: { total: 18, failed: 0 },
  },
  {
    name: 'call_service',
    title: '调用服务',
    needsService: true,
    description: '此工具用于调用已安装服务的接口，一次一个，只读。接口和参数见服务的文档。',
    calls: { total: 13, failed: 0 },
  },
  {
    name: 'create_task',
    title: '创建任务',
    description: '此工具用于创建定时任务或监听任务。结果给出任务的编号和各项设置。',
    calls: { total: 4, failed: 0 },
  },
  {
    name: 'list_tasks',
    title: '列出任务',
    description: '此工具用于列出此会话中进行中的任务。',
    calls: { total: 3, failed: 0 },
  },
  {
    name: 'cancel_task',
    title: '取消任务',
    description: '此工具用于取消此会话中的任务。',
    calls: { total: 1, failed: 0 },
  },
  {
    name: 'update_task',
    title: '修改任务',
    description: '此工具用于修改此会话中的任务：任务内容、时间，监听任务的描述。',
    calls: { total: 1, failed: 0 },
  },
  {
    name: 'try_monitor',
    title: '测试监听',
    needsService: true,
    description: '此工具用于按监听任务的描述请求一次，查看取到的条目和符合条件的条目。',
    calls: { total: 0, failed: 0 },
  },
  {
    name: 'read_feed',
    title: '查看动态',
    needsService: true,
    description: '此工具用于查看监听任务保存的条目。',
    calls: { total: 0, failed: 0 },
  },
  {
    name: 'add_memory',
    title: '新增记忆',
    description: '此工具用于新增一条此会话的记忆。仅记录今后的对话还用得上的内容。',
    calls: { total: 8, failed: 0 },
  },
  {
    name: 'update_memory',
    title: '更新记忆',
    description: '此工具用于更新此会话的一条记忆，整条替换。',
    calls: { total: 4, failed: 0 },
  },
  {
    name: 'delete_memory',
    title: '删除记忆',
    description: '此工具用于删除此会话的记忆，一次可以几条。',
    calls: { total: 2, failed: 0 },
  },
  {
    name: 'search_history',
    title: '检索历史消息',
    // 照 src/server/history/tools.ts 的说明抄
    description: [
      '此工具用于检索此会话中已不在上下文中的消息，返回原文。有人提到以前的事而上下文和摘要中没有，或需要原话、具体的数字、网址时使用。',
      '- query 填写几个关键的词，以空格分开；也可填写一句话，描述要找的内容。',
      '- 结果分为两类：「字面」是原文中出现这些词的消息，「语义」是意思相近的片段。每处附前后的消息，行首方括号内是消息的序号。',
      '- 需要更多上下文时，用 read_history 从序号处继续读取。',
      '- 未找到不代表没有说过：换用其他词，或放宽时间范围后再检索。',
      '- 对话中不提及序号。',
    ].join('\n'),
    calls: { total: 7, failed: 0 },
  },
  {
    name: 'read_history',
    title: '读取历史消息',
    description: [
      '此工具用于按位置读取此会话中已不在上下文中的消息原文，由早到晚。有人要求回顾某段时间的对话，或需要 search_history 结果前后的更多消息时使用。',
      '- around、from、to 至少填写一项：around 读取某条消息前后的内容；from、to 读取一段，可只填写其中一项。',
      '- 较长的消息会被截断；around 填写该序号、limit 填写 1 可读取全文。',
      '- 对话中不提及序号。',
    ].join('\n'),
    calls: { total: 3, failed: 0 },
  },
  {
    name: 'send_file',
    title: '发送文件',
    description:
      '此工具用于把网上的图片、视频、音频和文档发到当前会话。填写文件的网址，工具下载后发出；一次最多 10 个，图片和视频合成相册。',
    calls: { total: 5, failed: 1 },
  },
  {
    name: 'send_text_file',
    title: '发送文本文件',
    description:
      '此工具用于把你写的内容存成文本文件发到当前会话。有人要求以文件发送，或内容较长、需要保存和转发时使用。一次最多 10 个，多个文件合成一组发出。',
    calls: { total: 2, failed: 0 },
  },
  {
    name: 'get_original_image',
    title: '查看原图',
    description:
      '此工具用于查看会话中图片的原图。消息中的图片多以文字描述代替，需要描述中没有的细节时使用。填写图片的编号，一次最多 5 张；原图仅在本次回复中可见，本次回复合计最多查看 10 张。',
    calls: { total: 3, failed: 0 },
  },
  {
    name: 'run_worker',
    title: '分派 worker',
    description:
      '此工具用于把一项工作交给 worker 执行。worker 在单独的上下文中调用工具完成工作，仅交回结论，过程不占用此会话的上下文。以下情况必须使用此工具，不要自行逐步查询：\n- 查询外部服务的数据；\n- 创建监听任务，或修改监听任务请求的接口和参数；\n- 需要多次搜索、读取多个网页才能回答的问题；\n- 步骤多、耗时长的整理工作。',
    calls: { total: 1, failed: 0 },
  },
];

/** 核心服务自己的几组（字照服务的 coreGroups） */
const CORE_GROUPS: Array<Omit<SettingsToolGroup, 'tools'> & { tools: string[] }> = [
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
  { id: 'worker', title: 'worker', tools: ['run_worker'], master: 'LUOLI_WORKER' },
];

/** 插件：名称和简介（工具的组用） */
const PLUGINS: Array<{ name: string; title: string; summary: string; scene?: 'wide' }> = [
  {
    name: 'fetch',
    title: '抓取网页',
    summary: '读取网页、GitHub 与维基百科的内容，转换为 Markdown。',
  },
  { name: 'exa', title: '在线搜索', summary: '经 Exa 搜索网页，返回标题、网址与摘录。' },
  { name: 'maps', title: '地图查询', summary: '查询地点、规划路线。', scene: 'wide' },
];

const QWEATHER_CREDS = [
  'QWEATHER_API_HOST',
  'QWEATHER_DEVELOPER_ID',
  'QWEATHER_PROJECT_ID',
  'QWEATHER_KEY_ID',
  'QWEATHER_PRIVATE_KEY',
];
const QWEATHER_ENDPOINTS: Array<{ id: string; title: string }> = [
  { id: 'city_lookup', title: '城市查询' },
  { id: 'weather_now', title: '实时天气' },
  { id: 'weather_minutely', title: '分钟级降水' },
  { id: 'weather_hourly', title: '逐小时预报' },
  { id: 'weather_daily', title: '逐天预报' },
  { id: 'weather_alert', title: '天气预警' },
];

/** 声明了服务的插件（演示：和风天气；「两个服务」的场景里另有「示例资讯」）。前缀是服务名转大写，凭据名、三项自动有的设置项由它推出 */
interface ServiceSpec {
  name: string;
  title: string;
  summary: string;
  plugin: string;
  prefix: string;
  creds: string[];
  /** 凭据里写主机名的那一项（演示「一个服务的凭据一起检查」：主机名写法不对回 config） */
  hostCred: string;
  endpoints: Array<{ id: string; title: string }>;
  monitorTasks: number;
  requestsToday: number;
  scene?: 'wide';
}
const SERVICES: ServiceSpec[] = [
  {
    name: 'qweather',
    title: '和风天气',
    summary: '实时天气、分钟级降水、逐小时与逐天预报、天气预警。',
    plugin: 'qweather',
    prefix: 'QWEATHER',
    creds: QWEATHER_CREDS,
    hostCred: 'QWEATHER_API_HOST',
    endpoints: QWEATHER_ENDPOINTS,
    monitorTasks: 3,
    requestsToday: 85,
  },
  {
    name: 'demo_news',
    title: '示例资讯',
    summary: '头条、专题与快讯。',
    plugin: 'news',
    prefix: 'NEWS',
    creds: ['NEWS_API_HOST', 'NEWS_TOKEN'],
    hostCred: 'NEWS_API_HOST',
    endpoints: [
      { id: 'headlines', title: '头条' },
      { id: 'topics', title: '专题' },
      { id: 'flash', title: '快讯' },
    ],
    monitorTasks: 0,
    requestsToday: 42,
    scene: 'wide',
  },
];
/** 声明了服务的插件名（「没有」那一档里都不列） */
const SERVICE_PLUGINS = new Set(SERVICES.map((x) => x.plugin));

const toolSwitch = (tool: string) => `LUOLI_TOOL_${tool.toUpperCase()}`;
const qweatherOwner = (role: 'credential' | 'enabled' | 'max-requests' | 'min-interval') =>
  ({ plugin: 'qweather', service: 'qweather', role }) as const;
const newsOwner = (role: 'credential' | 'enabled' | 'max-requests' | 'min-interval') =>
  ({ plugin: 'news', service: 'demo_news', role }) as const;

/** 演示里的系统时区（真的服务由接口给） */
/** 模拟的核心服务启动时的系统时区（GET /api/settings 的 systemTimeZone） */
export const SYSTEM_TIMEZONE = 'Asia/Singapore';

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
  // 时区（ADR-0034）：没填写时值是空串，default 是系统时区（接口给）
  { name: 'LUOLI_TIMEZONE', group: 'general', kind: 'text', unset: true },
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
  { name: 'LUOLI_MODEL_HEADERS', group: 'model', kind: 'secret', multiline: true },
  {
    name: 'LUOLI_MODEL',
    group: 'model',
    kind: 'text',
    required: true,
    initial: { value: 'demo-chat', source: 'env' },
  },
  { name: 'LUOLI_SESSION_HEADER', group: 'model', kind: 'switch', default: true },
  { name: 'LUOLI_FILES_API', group: 'model', kind: 'switch', default: false },
  {
    name: 'LUOLI_FILES_API_DAYS',
    group: 'model',
    kind: 'int',
    default: 7,
    min: 1,
    max: 30,
    options: [1, 7, 30],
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
  // 语义检索的向量服务（历史消息一组里改）：两个前缀的默认值是 EmbeddingGemma 2 的写法，设置文件里写成空的是不加前缀
  {
    name: 'LUOLI_EMBEDDING_BASE_URL',
    group: 'model',
    kind: 'url',
    initial: { value: 'http://127.0.0.1:11434/v1', source: 'env' },
  },
  {
    name: 'LUOLI_EMBEDDING_MODEL',
    group: 'model',
    kind: 'text',
    initial: { value: 'embeddinggemma-2:270m', source: 'env' },
  },
  { name: 'LUOLI_EMBEDDING_API_KEY', group: 'model', kind: 'secret' },
  {
    name: 'LUOLI_EMBEDDING_QUERY_PREFIX',
    group: 'model',
    kind: 'text',
    default: 'task: search result | query:',
  },
  {
    name: 'LUOLI_EMBEDDING_DOCUMENT_PREFIX',
    group: 'model',
    kind: 'text',
    default: 'title: none | text:',
  },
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
  { name: 'LUOLI_MEMORY_CURATE', group: 'reply', kind: 'switch', default: true },
  { name: 'LUOLI_MEMORY_MERGE', group: 'reply', kind: 'switch', default: true },
  { name: 'LUOLI_IMAGE_CAPTIONS', group: 'reply', kind: 'switch', default: true },
  { name: 'LUOLI_WORKER', group: 'reply', kind: 'switch', default: false },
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
  // 登录通知（ADR-0034）：bot 私聊通知的用户 id，须在上面的私聊白名单里；没填写时不发
  { name: 'LUOLI_LOGIN_NOTIFY', group: 'account', kind: 'text', unset: true },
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
  // ---------- 插件的项（ADR-0023），照插件清单的先后：抓取网页、在线搜索、和风天气 ----------
  {
    name: 'FETCH_RENDER',
    group: 'tools',
    kind: 'switch',
    default: true,
    title: '浏览器渲染',
    desc: '页面须执行 JavaScript 才显示内容时，用 obscura 在本机渲染后再读取。须安装 obscura 和 bwrap。',
    owner: { plugin: 'fetch', role: 'setting' },
    reportsStatus: true,
  },
  {
    name: 'FETCH_JINA',
    group: 'tools',
    kind: 'switch',
    default: true,
    title: 'r.jina.ai 退路',
    desc: '浏览器渲染失败或不可用时，将网址交给 r.jina.ai 读取。',
    owner: { plugin: 'fetch', role: 'setting' },
  },
  {
    name: 'FETCH_MAX_CHARS',
    group: 'tools',
    kind: 'int',
    default: 20000,
    min: 2000,
    max: 100000,
    title: '单次返回的字数上限',
    desc: '正文超过此长度时分段返回。',
    unit: '字符',
    step: 1000,
    owner: { plugin: 'fetch', role: 'setting' },
  },
  {
    name: 'EXA_API_KEY',
    group: 'tools',
    kind: 'secret',
    title: 'API key',
    owner: { plugin: 'exa', role: 'credential' },
    initial: { value: 'set-0', source: 'env' },
  },
  {
    name: 'EXA_RESULTS',
    group: 'tools',
    kind: 'int',
    default: 5,
    min: 1,
    max: 10,
    title: '结果条数',
    desc: '每次搜索返回的条数。',
    owner: { plugin: 'exa', role: 'setting' },
  },
  {
    name: 'EXA_MAX_SEARCHES_PER_DAY',
    group: 'tools',
    kind: 'int',
    default: 50,
    min: 1,
    max: 100000,
    title: '每日搜索上限',
    desc: '到达后当天不再搜索。',
    unit: '次',
    owner: { plugin: 'exa', role: 'setting' },
  },
  {
    name: 'QWEATHER_API_HOST',
    group: 'tools',
    kind: 'text',
    title: '主机名',
    owner: qweatherOwner('credential'),
    initial: { value: 'ab12cd34ef.re.qweatherapi.example', source: 'env' },
  },
  {
    name: 'QWEATHER_DEVELOPER_ID',
    group: 'tools',
    kind: 'text',
    title: '开发者 ID',
    owner: qweatherOwner('credential'),
    initial: { value: 'DEV8K2M5QX', source: 'env' },
  },
  {
    name: 'QWEATHER_PROJECT_ID',
    group: 'tools',
    kind: 'text',
    title: '项目 ID',
    owner: qweatherOwner('credential'),
    initial: { value: 'PRJ3N7T9WD', source: 'env' },
  },
  {
    name: 'QWEATHER_KEY_ID',
    group: 'tools',
    kind: 'text',
    title: '凭据 ID',
    owner: qweatherOwner('credential'),
    initial: { value: 'KEY5R1L8ZB', source: 'env' },
  },
  {
    // 私钥由文件给出：自己没有值，QWEATHER_PRIVATE_KEY_FILE 设了（那个变量是启动项，不是设置）
    name: 'QWEATHER_PRIVATE_KEY',
    group: 'tools',
    kind: 'secret',
    title: '私钥',
    multiline: true,
    owner: qweatherOwner('credential'),
    file: { env: 'QWEATHER_PRIVATE_KEY_FILE', set: true },
  },
  {
    name: 'QWEATHER_ENABLED',
    group: 'tools',
    kind: 'switch',
    default: true,
    title: '启用',
    owner: qweatherOwner('enabled'),
  },
  {
    name: 'QWEATHER_MAX_REQUESTS_PER_DAY',
    group: 'tools',
    kind: 'int',
    default: 1500,
    min: 1,
    max: 1000000,
    title: '每日请求上限',
    unit: '次',
    owner: qweatherOwner('max-requests'),
  },
  {
    name: 'QWEATHER_MIN_INTERVAL_MINUTES',
    group: 'tools',
    kind: 'int',
    default: 5,
    min: 1,
    max: 10080,
    title: '监听最短间隔',
    desc: '监听任务的间隔不可短于此值。',
    unit: '分钟',
    owner: qweatherOwner('min-interval'),
  },
  // ---------- 「两个服务」的场景：地图查询插件（两个工具、两项凭据、一项设置项）和示例资讯服务 ----------
  {
    name: 'MAPS_KEY',
    group: 'tools',
    kind: 'secret',
    title: 'API key',
    owner: { plugin: 'maps', role: 'credential' },
    initial: { value: 'set-0', source: 'env' },
    scene: 'wide',
  },
  {
    name: 'MAPS_REGION',
    group: 'tools',
    kind: 'text',
    title: '默认地区',
    owner: { plugin: 'maps', role: 'credential' },
    initial: { value: 'CN', source: 'env' },
    scene: 'wide',
  },
  {
    name: 'MAPS_LIMIT',
    group: 'tools',
    kind: 'int',
    default: 20,
    min: 1,
    max: 100,
    title: '结果条数上限',
    desc: '每次查询最多返回的地点数。',
    owner: { plugin: 'maps', role: 'setting' },
    scene: 'wide',
  },
  {
    name: 'NEWS_API_HOST',
    group: 'tools',
    kind: 'text',
    title: '主机名',
    owner: newsOwner('credential'),
    initial: { value: 'news-api.example.invalid', source: 'env' },
    scene: 'wide',
  },
  {
    name: 'NEWS_TOKEN',
    group: 'tools',
    kind: 'secret',
    title: '访问令牌',
    owner: newsOwner('credential'),
    initial: { value: 'set-0', source: 'env' },
    scene: 'wide',
  },
  {
    name: 'NEWS_ENABLED',
    group: 'tools',
    kind: 'switch',
    default: true,
    title: '启用',
    owner: newsOwner('enabled'),
    scene: 'wide',
  },
  {
    name: 'NEWS_MAX_REQUESTS_PER_DAY',
    group: 'tools',
    kind: 'int',
    default: 300,
    min: 1,
    max: 1000000,
    title: '每日请求上限',
    unit: '次',
    owner: newsOwner('max-requests'),
    scene: 'wide',
  },
  {
    name: 'NEWS_MIN_INTERVAL_MINUTES',
    group: 'tools',
    kind: 'int',
    default: 10,
    min: 1,
    max: 10080,
    title: '监听最短间隔',
    desc: '监听任务的间隔不可短于此值。',
    unit: '分钟',
    owner: newsOwner('min-interval'),
    scene: 'wide',
  },
  // ---------- 每个工具的开关（排在插件的项后面） ----------
  ...CATALOG.map((t): Def => ({
    name: toolSwitch(t.name),
    group: 'tools',
    kind: 'switch',
    default: true,
    title: t.title,
    owner: { role: 'tool', tool: t.name, ...(t.plugin ? { plugin: t.plugin } : {}) },
    ...(t.scene ? { scene: t.scene } : {}),
  })),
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
  { name: 'LUOLI_SEARCH_DB', value: '/srv/luoli/data/search.db' },
  { name: 'LUOLI_SETTINGS_FILE', value: '/srv/luoli/data/settings.json' },
];

interface State {
  def: Def;
  value?: SettingValue;
  source: SettingSource;
  /** 由文件给出的凭据：那个环境变量设没设（演示里「私钥」） */
  file?: { env: string; set: boolean };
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
        ...(def.file ? { file: { ...def.file } } : {}),
        value: copy(init ? init.value : def.unset ? '' : def.default),
        source: init ? init.source : 'default',
        // 去掉设置文件里的值以后：来历是环境变量的退回它，其余退回默认值（没填写的退回空串）
        base:
          init?.source === 'env'
            ? { source: 'env', value: copy(init.value) }
            : { source: 'default', value: copy(def.unset ? '' : def.default) },
      });
    }
  }

  /** 各项此刻的样子（和服务的 settingItems 一致：密钥只给有没有；整数项给范围；白名单给认得的名称；来历是设置文件的给「恢复以后」） */
  items(): SettingItem[] {
    return [...this.states.values()]
      .filter(({ def }) => this.declared(def))
      .map(({ def, value, source, base, file }): SettingItem => {
        const common = {
          name: def.name,
          group: def.group,
          source,
          required: !!def.required,
          ...(def.title !== undefined ? { title: def.title } : {}),
          ...(def.owner ? { owner: def.owner } : {}),
          ...(def.desc ? { desc: def.desc } : {}),
          ...(def.unit ? { unit: def.unit } : {}),
          ...(def.step !== undefined ? { step: def.step } : {}),
          ...(def.multiline ? { multiline: true as const } : {}),
          ...(file ? { file: { ...file } } : {}),
          ...(def.reportsStatus && devUi.get().renderStatus
            ? { status: devUi.get().renderStatus }
            : {}),
        };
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
          ...(value !== undefined && !(def.unset && value === '') ? { value: copy(value) } : {}),
          ...(def.default !== undefined ? { default: copy(def.default) } : {}),
          ...(def.kind === 'int'
            ? {
                min: def.min,
                ...(def.max !== undefined ? { max: def.max } : {}),
                ...(def.options ? { options: [...def.options] } : {}),
              }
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

  /* ---------- 工具、组、服务：由各项设置现算 ---------- */

  /** 这一项此刻在不在：「两个服务」的场景才有的项；「没有」档位里没有插件声明服务（服务的项、要服务的四个工具的开关都不列） */
  private declared(def: Def): boolean {
    if (def.scene && def.scene !== devUi.get().scene) return false;
    if (devUi.get().service !== 'none') return true;
    const owner = def.owner;
    if (!owner) return true;
    if (owner.role === 'tool') return !CATALOG.find((t) => t.name === owner.tool)?.needsService;
    return !SERVICE_PLUGINS.has(owner.plugin);
  }

  /** 服务的主机名写法不对：config，原因记在主机名那一项上（叠上这次要改的值再看） */
  private hostProblem(
    x: ServiceSpec,
    merged: (name: string) => SettingValue | undefined,
  ): SettingProblemItem | null {
    const host = merged(x.hostCred);
    return typeof host === 'string' && host && !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(host)
      ? { name: x.hostCred, code: 'config', text: '主机名的写法不对' }
      : null;
  }

  private flag(name: string): boolean {
    return this.states.get(name)?.value === true;
  }
  private num(name: string): number {
    return Number(this.states.get(name)?.value);
  }

  /** 一项凭据有没有设置：自己有值，或自己没有值、由文件给出（设置文件里写成空字符串时算未设置，也不读文件） */
  private credSet(name: string): boolean {
    const st = this.states.get(name);
    if (!st) return false;
    if (st.def.kind === 'secret') {
      if (typeof st.value === 'string' && st.value !== '') return true;
      return !!st.file?.set && st.source !== 'file';
    }
    return typeof st.value === 'string' && st.value.trim() !== '';
  }

  /** 用量的演示档（演示面板）：今天的数超过上限、一次都没有、接口不给 */
  private usage(today: number, max: number): number {
    const mode = devUi.get().usage;
    return mode === 'over' ? max + 1 : mode === 'none' ? 0 : today;
  }

  private services(): SettingsService[] {
    if (devUi.get().service === 'none') return [];
    return SERVICES.filter((x) => !x.scene || x.scene === devUi.get().scene).map(
      (x): SettingsService => {
        const missing = x.creds.filter((name) => !this.credSet(name));
        const enabled = this.flag(`${x.prefix}_ENABLED`);
        const max = this.num(`${x.prefix}_MAX_REQUESTS_PER_DAY`);
        return {
          name: x.name,
          title: x.title,
          summary: x.summary,
          plugin: x.plugin,
          enabled,
          testable: true,
          installed: enabled && missing.length === 0,
          ...(missing.length ? { missing } : {}),
          endpoints: x.endpoints.length,
          endpointList: x.endpoints,
          monitorTasks: x.monitorTasks,
          minIntervalSeconds: this.num(`${x.prefix}_MIN_INTERVAL_MINUTES`) * 60,
          env: x.creds.map((name) => ({ name, set: this.credSet(name) })),
          maxRequestsPerDay: max,
          requestsToday: this.usage(x.requestsToday, max),
        };
      },
    );
  }

  private tools(): SettingsTool[] {
    const none = devUi.get().service === 'none';
    const anyService = this.services().some((x) => x.installed);
    const absent = devUi.get().usage === 'absent';
    return CATALOG.filter(
      (t) => !(none && t.needsService) && (!t.scene || t.scene === devUi.get().scene),
    ).map((t): SettingsTool => {
      const missing = (t.creds ?? []).filter((name) => !this.credSet(name));
      const installed = missing.length === 0 && (!t.needsService || anyService);
      const max = this.num('EXA_MAX_SEARCHES_PER_DAY');
      const calls = installed ? { ...t.calls } : { total: 0, failed: 0 };
      if (devUi.get().usage === 'none') {
        calls.total = 0;
        calls.failed = 0;
      }
      return {
        name: t.name,
        title: t.title,
        ...(t.plugin ? { plugin: t.plugin } : {}),
        enabled: this.flag(toolSwitch(t.name)),
        installed,
        ...(missing.length ? { missing } : {}),
        ...(!installed && t.needsService && missing.length === 0
          ? { needsService: true as const }
          : {}),
        testable: !!t.testable,
        ...(absent ? {} : { callsToday: calls }),
        ...(t.name === 'web_search'
          ? {
              quota: {
                title: '今日搜索',
                today: installed ? this.usage(t.calls.total, max) : 0,
                max,
              },
            }
          : {}),
        description: t.description,
      };
    });
  }

  private groups(): SettingsToolGroup[] {
    const listed = new Set(this.tools().map((t) => t.name));
    const groups: SettingsToolGroup[] = [];
    for (const pl of PLUGINS.filter((x) => !x.scene || x.scene === devUi.get().scene)) {
      const tools = CATALOG.filter((t) => t.plugin === pl.name && listed.has(t.name)).map(
        (t) => t.name,
      );
      if (tools.length) {
        groups.push({ id: pl.name, title: pl.title, desc: pl.summary, plugin: pl.name, tools });
      }
    }
    for (const g of CORE_GROUPS) {
      const tools = g.tools.filter((name) => listed.has(name));
      // 历史消息：检索库打不开（演示面板里「索引的状态」选了这一档）时这一组带「用不了」
      const down = g.id === 'history' && devUi.get().historyState === 'nodb';
      if (tools.length)
        groups.push({ ...g, tools, ...(down ? { unavailable: true as const } : {}) });
    }
    return groups;
  }

  /** settings 事件：改了插件的项（工具的开关也算）时另带工具、服务此刻的情况；只在 GET 里有的几样（说明、用量、监听任务数）事件里没有 */
  private event(withInfo: boolean): SettingsEvent {
    const items = this.items();
    if (!withInfo) return { items };
    const omit = <T extends object>(row: T, keys: string[]): T =>
      Object.fromEntries(Object.entries(row).filter(([k]) => !keys.includes(k))) as T;
    return {
      items,
      tools: this.tools().map((t) => omit(t, ['callsToday', 'quota', 'description'])),
      services: this.services().map((x) => omit(x, ['monitorTasks'])),
    };
  }

  async read(): Promise<SettingsResponse> {
    await delay(160);
    if (devUi.get().settingsRead === 'fail') throw new ApiError('请求失败（HTTP 404）', 404);
    return {
      items: this.items(),
      startup: STARTUP,
      tools: this.tools(),
      toolGroups: this.groups(),
      services: this.services(),
      systemTimeZone: SYSTEM_TIMEZONE,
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
        if (name === 'LUOLI_TIMEZONE' && !isTimeZone(t)) return bad('timezone', '时区无效');
        if (name === 'LUOLI_LOGIN_NOTIFY') {
          const users = merged('LUOLI_TELEGRAM_USERS');
          if (!Array.isArray(users) || !users.includes(t))
            return bad('not-private-user', '须为允许私聊的用户');
        }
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
        if (def.options && !def.options.includes(v)) {
          const last = def.options[def.options.length - 1];
          return bad('int-options', `仅可为 ${def.options.slice(0, -1).join('、')} 或 ${last}`, {
            options: [...def.options],
          });
        }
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
    onChange: (ev: SettingsEvent) => void,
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
    // 一个服务的凭据一起检查（只演示主机名的写法）：这次动了某个服务的凭据，改完以后主机名写法不对的回 config，原因记在主机名那一项上
    if (!problems.length) {
      for (const x of SERVICES) {
        const touches = entries.some(([name]) => {
          const owner = this.states.get(name)?.def.owner;
          return owner && owner.role !== 'tool' && owner.service === x.name;
        });
        const bad = touches ? this.hostProblem(x, merged) : null;
        if (bad) problems.push(bad);
      }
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
      // 没填写的项存成空串就是回到没填写（设置文件里不留）
      st.source = st.def.unset && next === '' ? st.base.source : 'file';
      changed = true;
    }
    if (changed) {
      onChange(this.event(entries.some(([name]) => this.states.get(name)?.def.group === 'tools')));
    }
    return { items: this.items() };
  }

  private keyN = 0;
  /** 规范的写法：文字去掉首尾空白，唤醒词转小写去重；密钥不留原文（只有有没有设置），每次替换换一个标记，才分得出「换了一把」 */
  private canonical(def: Def, v: SettingValue): SettingValue {
    if (def.kind === 'secret') return String(v).trim() === '' ? '' : `set-${++this.keyN}`;
    if (def.name === 'LUOLI_TIMEZONE' && typeof v === 'string' && v.trim() !== '') {
      // 核心服务存规范的写法（asia/tokyo 存成 Asia/Tokyo）
      return new Intl.DateTimeFormat('en', { timeZone: v.trim() }).resolvedOptions().timeZone;
    }
    if (typeof v === 'string') return v.trim();
    if (!Array.isArray(v)) return v;
    const xs = v.map((x) => x.trim()).filter(Boolean);
    return def.kind === 'words' ? [...new Set(xs.map((x) => x.toLowerCase()))] : xs;
  }

  /** 演示：插件报的状态换了（真的核心服务里启动以后不会变，这里只是为了看各种说法；推一次 settings 事件，只有各项设置） */
  externalStatus(onChange: (ev: SettingsEvent) => void) {
    onChange(this.event(false));
  }

  /** 演示：另一个标签页改了「最多步数」（推 settings 事件，不经过这一页的保存） */
  external(onChange: (ev: SettingsEvent) => void) {
    const st = this.states.get('LUOLI_MAX_STEPS')!;
    st.value = Number(st.value) + 1;
    st.source = 'file';
    onChange(this.event(false));
  }

  /** 演示：另一个标签页把「模型」改成了 value（接口四项里的一项；推 settings 事件） */
  externalModel(value: string, onChange: (ev: SettingsEvent) => void) {
    const st = this.states.get('LUOLI_MODEL')!;
    st.value = value;
    st.source = 'file';
    onChange(this.event(false));
  }

  /** 演示：时区填成 value（空串是未填写）；推 settings 事件 */
  setTimezone(value: string, onChange: (ev: SettingsEvent) => void) {
    const st = this.states.get('LUOLI_TIMEZONE')!;
    st.value = value;
    st.source = value === '' ? 'default' : 'file';
    onChange(this.event(false));
  }

  /** 演示：另一个标签页设置、清除了在线搜索的 API key（推 settings 事件，带工具、服务的情况） */
  externalExaKey(set: boolean, onChange: (ev: SettingsEvent) => void) {
    const st = this.states.get('EXA_API_KEY')!;
    st.value = set ? this.canonical(st.def, 'k') : '';
    st.source = set ? 'env' : 'default';
    onChange(this.event(true));
  }

  /** 演示：另一个标签页拨了「在线搜索」的开关（工具的开关；推 settings 事件，带工具、服务的情况） */
  externalTool(onChange: (ev: SettingsEvent) => void) {
    const st = this.states.get(toolSwitch('web_search'))!;
    st.value = st.value !== true;
    st.source = 'file';
    onChange(this.event(true));
  }

  private credN = 0;
  /** 演示：另一个标签页改了和风天气的「凭据 ID」（一项凭据；推 settings 事件） */
  externalCred(onChange: (ev: SettingsEvent) => void) {
    const st = this.states.get('QWEATHER_KEY_ID')!;
    st.value = `KEY-${++this.credN}`;
    st.source = 'file';
    onChange(this.event(true));
  }

  /** 演示：另一个标签页把在线搜索的「结果条数」加了 1（一项插件的设置项，到 10 回到 1；推 settings 事件） */
  externalParam(onChange: (ev: SettingsEvent) => void) {
    const st = this.states.get('EXA_RESULTS')!;
    st.value = Number(st.value) >= 10 ? 1 : Number(st.value) + 1;
    st.source = 'file';
    onChange(this.event(true));
  }

  /**
   * 演示：服务的三档。已安装：和风天气的五项凭据都有（私钥由文件给出）；缺变量：凭据 ID 和私钥没有；没有：没有插件声明服务。
   * 回到初始的值，开关开着。不推事件（演示面板接着重新读一次设置）
   */
  setService(mode: 'installed' | 'missing' | 'none') {
    for (const name of [...QWEATHER_CREDS, 'QWEATHER_ENABLED']) {
      const st = this.states.get(name)!;
      const init = st.def.initial;
      st.value = copy(init ? init.value : st.def.default);
      st.source = init ? init.source : 'default';
      if (st.def.file) st.file = { ...st.def.file };
    }
    if (mode === 'missing') {
      const key = this.states.get('QWEATHER_KEY_ID')!;
      key.value = undefined;
      key.source = 'default';
      const priv = this.states.get('QWEATHER_PRIVATE_KEY')!;
      priv.file = { env: 'QWEATHER_PRIVATE_KEY_FILE', set: false };
    }
  }

  /**
   * 测试凭据：先照改设置的规矩校验送来的值（只收这个目标自己的凭据），缺的每一项一个 required；没有这个目标、它不能测试时 400；
   * 都过了结果由演示面板里「测试凭据的结果」定：通、不通（401）、被拒（400）、核心服务没响应。不保存，不推事件
   */
  async probe(req: SettingsProbeRequest): Promise<SettingsProbeResponse> {
    await delay(700);
    const target = req.service ?? req.tool ?? '';
    const service = req.service ? this.services().find((x) => x.name === req.service) : undefined;
    const tool = req.tool ? CATALOG.find((t) => t.name === req.tool) : undefined;
    const spec = service ? SERVICES.find((x) => x.name === service.name) : undefined;
    const names = spec ? spec.creds : (tool?.creds ?? []);
    if (!service && !tool) {
      throw new ApiError('没有这个目标', 400, [
        { name: target, code: 'unknown', text: '没有这个服务或工具' },
      ]);
    }
    if (tool && !tool.testable) {
      throw new ApiError('不能测试', 400, [
        { name: target, code: 'not-testable', text: '此工具没有声明测试方法' },
      ]);
    }
    const values = req.values ?? {};
    const merged = (name: string) => {
      const v = name in values ? values[name] : undefined;
      return v === null || v === undefined ? this.states.get(name)?.value : v;
    };
    const problems: SettingProblemItem[] = [];
    for (const [name, v] of Object.entries(values)) {
      if (!names.includes(name)) {
        problems.push({ name, code: 'not-testable', text: '不能用于测试此目标' });
      } else if (v !== null) {
        const p = this.problem(name, v, merged);
        if (p) problems.push(p);
      }
    }
    if (!problems.length) {
      for (const name of names) {
        const v = values[name];
        const has =
          typeof v === 'string' ? v.trim() !== '' : v === undefined ? this.credSet(name) : false;
        if (!has) problems.push({ name, code: 'required', text: '须填写' });
      }
    }
    // 一个服务的凭据一起检查：照这份凭据（送来的叠在存着的上）看主机名的写法
    const bad = spec ? this.hostProblem(spec, merged) : null;
    if (bad && !problems.length) problems.push(bad);
    if (problems.length) throw new ApiError('有项不合规', 400, problems);
    const mode = devUi.get().credProbe;
    if (mode === 'down') throw new ApiError('与核心服务的连接中断', 0);
    if (mode === 'reject') {
      // 演示「被拒」：核心服务说这份凭据检查不过（服务：config，工具：值的类型有误），原因记在第一项凭据上
      const first = spec ? spec.hostCred : names[0];
      throw new ApiError(
        '有项不合规',
        400,
        spec
          ? [{ name: first, code: 'config', text: '主机名的写法不对' }]
          : [{ name: first, code: 'type', text: '值的类型有误' }],
      );
    }
    if (mode === 'fail') return { ok: false, durationMs: 340, error: '请求失败（401）' };
    return { ok: true, durationMs: 412 };
  }

  /**
   * 测试连接：只收接口四项，规矩同改设置（叠到当前的值上看）；结果由演示面板里「测试连接的结果」定：
   * 通、不通（接口回了错）、核心服务没响应。不保存，不推事件
   */
  async test(values: Record<string, SettingValue | null>): Promise<SettingsTestResponse> {
    await delay(900);
    const mode = devUi.get().settingsProbe;
    if (mode === 'down') throw new ApiError('与核心服务的连接中断', 0);
    const entries = Object.entries(values);
    const problems: SettingProblemItem[] = entries
      .filter(
        ([name]) =>
          !['LUOLI_BASE_URL', 'LUOLI_API_KEY', 'LUOLI_MODEL_HEADERS', 'LUOLI_MODEL'].includes(name),
      )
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

  /** 「正在算」档位里已算的片段数：每取一次状态往前走一截 */
  private historyDone = 1200;
  /** 演示面板选了「正在算」：从头算起 */
  restartHistoryProgress() {
    this.historyDone = 1200;
  }

  /**
   * 检索历史消息的索引状态（GET /api/settings/history）：检索库打不开是 available: false；向量的情况由演示面板里「索引的状态」定，
   * 地址、模型有一项是空的时一律是未启用
   */
  async historyStatus(): Promise<HistoryStatusResponse> {
    await delay(160);
    const mode = devUi.get().historyState;
    if (mode === 'nodb') return { available: false };
    const text = (name: string) => {
      const v = this.states.get(name)?.value;
      return typeof v === 'string' ? v.trim() : '';
    };
    const messages = 9092;
    if (
      mode === 'disabled' ||
      !text('LUOLI_EMBEDDING_BASE_URL') ||
      !text('LUOLI_EMBEDDING_MODEL')
    ) {
      return { available: true, messages, vectors: { state: 'disabled' } };
    }
    if (mode === 'computing') {
      // 每取一次往前算一截，算完（演示面板里的档位跟着回到「已就绪」）：看状态一行自己刷新
      const done = this.historyDone;
      if (done >= 1840) {
        devUi.set({ historyState: 'ready' });
        return { available: true, messages, vectors: { state: 'ready', total: 1840 } };
      }
      this.historyDone = Math.min(1840, done + 200);
      return { available: true, messages, vectors: { state: 'computing', done, total: 1840 } };
    }
    if (mode === 'failed') {
      return {
        available: true,
        messages,
        vectors: { state: 'failed', error: '无法连接到接口地址', done: 1200, total: 1840 },
      };
    }
    return { available: true, messages, vectors: { state: 'ready', total: 1840 } };
  }

  /**
   * 向量服务的测试连接（POST /api/settings/history/test）：只收地址、模型、API key，规矩同改设置（叠到当前的值上看），
   * 合起来地址、模型缺一项时那一项是必填；结果由演示面板里「向量测试连接的结果」定：通、不通（连不上接口）、核心服务没响应。不保存，不推事件
   */
  async testHistory(values: Record<string, SettingValue | null>): Promise<EmbeddingTestResponse> {
    await delay(900);
    const mode = devUi.get().historyProbe;
    if (mode === 'down') throw new ApiError('与核心服务的连接中断', 0);
    const allowed = [
      'LUOLI_EMBEDDING_BASE_URL',
      'LUOLI_EMBEDDING_MODEL',
      'LUOLI_EMBEDDING_API_KEY',
    ];
    const entries = Object.entries(values);
    const problems: SettingProblemItem[] = entries
      .filter(([name]) => !allowed.includes(name))
      .map(([name]) => ({
        name,
        code: 'not-testable',
        text: '测试连接仅可指定接口地址、模型、API key',
      }));
    const merged = (name: string) => {
      const v = name in values ? values[name] : undefined;
      return v === null || v === undefined ? this.states.get(name)?.value : v;
    };
    for (const [name, v] of entries) {
      if (v === null || problems.some((p) => p.name === name)) continue;
      const p = this.problem(name, v, merged);
      if (p) problems.push(p);
    }
    for (const name of ['LUOLI_EMBEDDING_BASE_URL', 'LUOLI_EMBEDDING_MODEL']) {
      const v = merged(name);
      if (!problems.some((p) => p.name === name) && !(typeof v === 'string' && v.trim())) {
        problems.push({ name, code: 'required', text: '须填写' });
      }
    }
    if (problems.length) throw new ApiError('有项不合规', 400, problems);
    if (mode === 'fail') return { ok: false, durationMs: 31, error: '无法连接到接口地址' };
    return { ok: true, dimensions: 768, durationMs: 32 };
  }
}
