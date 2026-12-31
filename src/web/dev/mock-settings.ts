import { ApiError } from '../model/api';
import type { ModelSourcesApi } from '../model/api';
import { applyOp, toModel, usingSource } from '../model/sources-rules';
import type { SourceOp } from '../model/sources-rules';
import type {
  EmbeddingTestResponse,
  HistoryStatusResponse,
  ListedModel,
  ModelSourcesState,
  ModelSourcesStatus,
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
  SettingsTool,
  SettingsToolGroup,
  StartupItem,
} from '../../server/types';
import { isTimeZone } from '../model/settings-rules';
import { devUi } from './demo-state';

/* 模拟的设置（开发模式）：形状和洛璃服务的 GET、PATCH /api/settings 一致（28 项、值和来历、恢复以后是什么、白名单的名称），
   校验照服务的几条主要规则（必填、范围、唤醒词至少一个、id 是数字、等待合并不能大于最长等待），够演示就行。
   值、地址、id、名称都是假的。保存的结果（成功、被拒、失败）由演示面板里的开关定（devUi）。
   ADR-0023：28 项后面接插件的项（高德地图、抓取网页、在线搜索、和风天气的凭据和设置项，服务自动有的三项）和每个工具的开关，
   工具、工具的组、服务的情况（装没装上、缺什么、用量）都由这些项现算，规矩照真的接口（凭据不齐是未安装、组的开关是各工具的开关合成的）。
   三处测试连接的结果由演示面板里「测试连接的结果」定。更细的模拟（各种出错）以后再补。 */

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
  /** 插件给这一项报的一行状态（ADR-0025） */
  status?: string;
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
  /** 每天的上限：用量条的名称，和上限是哪一项设置 */
  quota?: { title: string; setting: string };
  description: string;
  workerDescription?: string;
  calls: { total: number; failed: number };
}

/** 全部可能出现的工具，照发给模型的次序（插件的、服务的两个、任务的四个、监听的两个、记忆的三个）。说明是模拟的字，不是真的提示词 */
const CATALOG: ToolSpec[] = [
  {
    name: 'search_places',
    title: '查找地点',
    plugin: 'amap',
    creds: ['AMAP_KEY'],
    testable: true,
    quota: { title: '今日查找地点', setting: 'AMAP_MAX_PLACES_PER_DAY' },
    // 高德地图两个工具的说明照 plugins/amap/texts.ts 抄
    description:
      '此工具用于在高德地图中查找地点，如餐馆、店铺、车站、景点。查找某个坐标附近的地点时，填写 latitude 和 longitude；查找某个城市中的地点时，填写 city。坐标须来自用户的消息或工具的结果，不要自行估计。此工具仅能查找中国境内的地点。查询结果仅在此次回复中可见，之后的回复需要时重新查询。',
    calls: { total: 6, failed: 0 },
  },
  {
    name: 'plan_route',
    title: '查询路线',
    plugin: 'amap',
    creds: ['AMAP_KEY'],
    quota: { title: '今日查询路线', setting: 'AMAP_MAX_ROUTES_PER_DAY' },
    description:
      '此工具用于在高德地图中查询从出发地到目的地的路线，查询结果包含路线的距离、预计用时和途经的主要路段。出发地和目的地均须填写坐标；仅知道地点的名称时，先使用 search_places 查找该地点的坐标。坐标须来自用户的消息或工具的结果，不要自行估计。此工具仅能查询中国境内的路线。查询结果仅在此次回复中可见，之后的回复需要时重新查询。',
    calls: { total: 9, failed: 1 },
  },
  {
    name: 'fetch',
    title: '抓取网页',
    plugin: 'fetch',
    // 照 plugins/fetch/index.ts 的 description 抄（面板不能引插件的代码）
    description: [
      '此工具用于访问网址（http、https），工具会把网页转成 Markdown 返回给你。会话中有人发了链接、问到网页上的内容，或者需要某个网页上的信息时可以使用此工具。此工具不能搜索，只能读给定的网址；此工具无法访问内网地址。',
      '结果开头几行为元数据（URL、标题、长度等），`---` 之后是正文。正文太长时一次只给一段，头部「长度」一行给出接着读用的参数；offset 按同一个 mode 和 render 计，自行更换其中任何一个时从 0 读起。',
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
    quota: { title: '今日搜索', setting: 'EXA_MAX_SEARCHES_PER_DAY' },
    description:
      '此工具用于在线搜索网页。需要新近的信息、需要查证，或有人要求查找资料时使用；已知网址时用 fetch 直接读取。\n结果为若干条网页，每条给出标题、网址、发布日期和与查询相关的原文摘录。摘录不足以回答时，用 fetch 读取对应的网址。\n查询使用哪种语言，结果多为哪种语言；需要英文资料时用英文填写 query。',
    calls: { total: 12, failed: 1 },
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
    description: '（示意）此工具用于创建定时任务。结果给出任务的编号和各项设置。',
    workerDescription: '（示意）此工具用于创建定时任务或监听任务。结果给出任务的编号和各项设置。',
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
    description:
      '（示意）此工具用于修改此会话中的任务：任务内容、时间，监听任务的间隔、条件、处理方式。',
    workerDescription: '（示意）此工具用于修改此会话中的任务：任务内容、时间，监听任务的描述。',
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
    // 照 src/server/history/tools.ts 的说明抄（配了语义检索时的那一份，演示里默认配着）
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
      '此工具用于把一项工作交给 worker 执行。worker 在单独的上下文中调用工具完成工作，仅交回结论，过程不占用此会话的上下文。以下情况必须使用此工具，不要自行逐步查询：\n- 查询外部服务的数据；\n- 创建监听任务，或修改监听任务请求的接口、参数和条件所用的字段；\n- 需要多次搜索、读取多个网页才能回答的问题；\n- 步骤多、耗时长的整理工作。',
    calls: { total: 1, failed: 0 },
  },
  {
    name: 'stop_worker',
    title: '中止 worker',
    description:
      '此工具用于中止此会话中正在后台执行的 worker，中止后不会有结论，中止前已做的改动不会撤回。有人表示不再需要，或要求有变、需要重新分派时使用。正在执行的 worker 及其编号见 <workers> 标签。',
    calls: { total: 0, failed: 0 },
  },
  {
    name: 'get_user_location',
    title: '查询位置',
    description:
      '此工具用于查询用户的即时位置，查询结果包含坐标。回答用户的问题需要知道用户在哪里，而请求末尾 <location> 中的信息不够用时使用：需要用户的准确位置（如查找用户附近的店铺、规划路线），<location> 中的上报时间较早，或请求末尾没有 <location>。此时直接使用此工具查询，不要询问用户在哪里。用户的问题与用户的位置无关时，不要使用此工具。记忆和对话中提到的用户所在地，不代表用户当前位于该地。查询结果仅在此次回复中可见，之后的回复需要时重新查询。回复中不要写出坐标。位置信息具有时效性，据此新增记忆时须写明日期。',
    calls: { total: 3, failed: 0 },
  },
  {
    name: 'set_location_interval',
    title: '调整上报间隔',
    description:
      '此工具用于调整用户的手机上报位置的时间间隔。手机默认每 60 分钟上报一次；用户进出标记的地点、使用 get_user_location 查询时，手机会另行上报，无需为此调整间隔。仅在完成用户的要求需要手机更频繁或更少地上报位置时使用。间隔越短，手机耗电越多。超过 hours 指定的时长后，间隔自动恢复为 60 分钟。',
    calls: { total: 1, failed: 0 },
  },
  {
    name: 'get_location_history',
    title: '查询历史位置',
    description:
      '此工具用于查询用户过去到过哪些地方，按日期列出用户在各处的起止时间。用户询问自己过去的行踪（如「上周三我在哪」「我平时几点出门」），或回答用户的问题需要知道用户过去到过哪里时使用。需要用户即时的位置时，使用 get_user_location。用户的问题与用户过去的行踪无关时，不要使用此工具。查询结果仅在此次回复中可见，之后的回复需要时重新查询。位置信息具有时效性，据此新增记忆时须写明日期。',
    calls: { total: 2, failed: 0 },
  },
  {
    name: 'get_raw_location_history',
    title: '查询原始位置记录',
    description:
      '此工具用于查询用户的手机上报的原始位置记录，逐条列出时刻、坐标、误差和上报触发来源，不作归纳。需要坐标，或需要分析用户的移动过程（如路线、速度、某一时刻的位置）时使用；仅需知道用户到过哪些地方时，使用 get_location_history。用户的问题与用户过去的行踪无关时，不要使用此工具。查询结果仅在此次回复中可见，之后的回复需要时重新查询。回复中不要写出坐标。位置信息具有时效性，据此新增记忆时须写明日期。',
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
  { id: 'worker', title: 'worker', tools: ['run_worker', 'stop_worker'], master: 'LUOLI_WORKER' },
  {
    id: 'location',
    title: '位置',
    desc: '查询用户的位置、历史位置和原始位置记录，调整手机上报位置的间隔。',
    tools: [
      'get_user_location',
      'set_location_interval',
      'get_location_history',
      'get_raw_location_history',
    ],
  },
];

/** 插件：名称和简介（工具的组用） */
const PLUGINS: Array<{ name: string; title: string; summary: string }> = [
  { name: 'amap', title: '高德地图', summary: '经高德地图查找地点、查询路线。' },
  {
    name: 'fetch',
    title: '抓取网页',
    summary: '读取网页、GitHub 与维基百科的内容，转换为 Markdown。',
  },
  { name: 'exa', title: '在线搜索', summary: '经 Exa 搜索网页，返回标题、网址与摘录。' },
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

/** 声明了服务的插件（演示：和风天气）。前缀是服务名转大写，凭据名、三项自动有的设置项由它推出 */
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
];
/** 声明了服务的插件名（「没有」那一档里都不列） */
const SERVICE_PLUGINS = new Set(SERVICES.map((x) => x.plugin));

const toolSwitch = (tool: string) => `LUOLI_TOOL_${tool.toUpperCase()}`;
const qweatherOwner = (role: 'credential' | 'enabled' | 'max-requests' | 'min-interval') =>
  ({ plugin: 'qweather', service: 'qweather', role }) as const;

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
  { name: 'LUOLI_WORKER', group: 'reply', kind: 'switch', default: true },
  {
    name: 'LUOLI_TELEGRAM_CHATS',
    group: 'telegram',
    kind: 'ids',
    default: [],
    // 读书会、星空观测站有会话；末一个没有
    initial: { value: ['-1001288361001', '-1001288362002', '-1001234500003'], source: 'env' },
  },
  {
    name: 'LUOLI_TELEGRAM_USERS',
    group: 'telegram',
    kind: 'ids',
    default: [],
    // 前两个发过言，700000008 只有私聊会话、没发过言，700000009 什么记录都没有
    initial: { value: ['700000001', '700000002', '700000008', '700000009'], source: 'env' },
  },
  // owner：能用群里的 /compact、/clear、/dismiss 的用户 id，不要求在私聊白名单里；没填写时谁都不能用
  {
    name: 'LUOLI_TELEGRAM_OWNER',
    group: 'telegram',
    kind: 'text',
    unset: true,
    initial: { value: '700000002', source: 'env' },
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
  // ---------- 插件的项（ADR-0023），照插件清单的先后：高德地图、抓取网页、在线搜索、和风天气 ----------
  {
    name: 'AMAP_KEY',
    group: 'tools',
    kind: 'secret',
    title: 'API key',
    desc: '在高德开放平台创建，服务平台须选择「Web 服务」，无需开启数字签名。',
    owner: { plugin: 'amap', role: 'credential' },
    initial: { value: 'set-0', source: 'file' },
  },
  {
    name: 'AMAP_MAX_PLACES_PER_DAY',
    group: 'tools',
    kind: 'int',
    default: 150,
    min: 1,
    max: 100000,
    title: '每日查找地点上限',
    desc: '到达后当天不再查找地点。',
    unit: '次',
    owner: { plugin: 'amap', role: 'setting' },
  },
  {
    name: 'AMAP_MAX_ROUTES_PER_DAY',
    group: 'tools',
    kind: 'int',
    default: 300,
    min: 1,
    max: 100000,
    title: '每日查询路线上限',
    desc: '到达后当天不再查询路线。',
    unit: '次',
    owner: { plugin: 'amap', role: 'setting' },
  },
  {
    name: 'FETCH_RENDER',
    group: 'tools',
    kind: 'switch',
    default: true,
    title: '浏览器渲染',
    desc: '页面须执行 JavaScript 才显示内容时，用 obscura 在本机渲染后再读取。须安装 obscura 和 bwrap。',
    owner: { plugin: 'fetch', role: 'setting' },
    status: 'obscura 0.2.8',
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
  // ---------- 每个工具的开关（排在插件的项后面） ----------
  ...CATALOG.map((t): Def => ({
    name: toolSwitch(t.name),
    group: 'tools',
    kind: 'switch',
    default: true,
    title: t.title,
    owner: { role: 'tool', tool: t.name, ...(t.plugin ? { plugin: t.plugin } : {}) },
  })),
];

/** 核心服务认得的会话：id → 名称（白名单里 id 旁边的名称；没有的显示「尚无会话」） */
const NAMES: Record<string, string> = {
  '-1001288361001': '读书会',
  '-1001288362002': '星空观测站',
  '700000001': '小雨',
  '700000008': '与 阿远 的私聊',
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
  { name: 'LUOLI_WORKERS_DB', value: '/srv/luoli/data/workers.db' },
  { name: 'LUOLI_LOCATION_DB', value: '/srv/luoli/data/location.db' },
  { name: 'LUOLI_SEARCH_DB', value: '/srv/luoli/data/search.db' },
  { name: 'LUOLI_TELEGRAM_DB', value: '/srv/luoli/data/telegram.db' },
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

/* ---------- 模型来源（名字、地址都是假的） ---------- */

const SOURCES: ModelSourcesState = {
  sources: [
    {
      id: 'main',
      name: '主网关',
      baseURL: 'https://llm.example.invalid/v1',
      apiKeySet: true,
      headersSet: false,
      models: [
        { id: 'demo-chat', contextLimit: 128000, images: true },
        { id: 'demo-large', contextLimit: null, images: true },
        { id: 'demo-mini', contextLimit: 32000, images: false },
      ],
      currentModel: 'demo-chat',
      sessionHeader: true,
      filesApi: false,
      filesApiDays: 7,
    },
    {
      id: 'backup',
      name: '备用',
      baseURL: 'https://backup.example.invalid/v1',
      apiKeySet: true,
      headersSet: true,
      models: [{ id: 'backup-chat', contextLimit: 64000, images: true }],
      currentModel: 'backup-chat',
      sessionHeader: false,
      filesApi: false,
      filesApiDays: 7,
    },
  ],
  purposes: {},
};

/** 「接口给出的模型列表」：42 个，含主网关已有的三个和两个特别长的名字 */
const LISTED: ListedModel[] = [
  { id: 'demo-chat', contextLimit: 128000, images: true },
  { id: 'demo-large' },
  { id: 'demo-mini', contextLimit: 32000, images: false },
  { id: 'demo-pro', contextLimit: 1048000, images: true },
  { id: 'demo-reasoning-preview-with-extended-context-and-tool-use-2026-11-20', images: true },
  { id: 'demo-experimental-multimodal-grounded-answering-checkpoint-preview' },
  ...Array.from({ length: 36 }, (_, i) => ({
    id: `demo-model-${String(i + 1).padStart(2, '0')}`,
    ...(i % 3 === 0 ? { contextLimit: 128000 } : {}),
    ...(i % 4 === 0 ? { images: i % 8 === 0 } : {}),
  })),
];

/** 一个来源暂停多久（和核心服务一样） */
const PAUSE_MS = 5 * 60_000;

/** 模型来源的假接口：只照着改，不查（重名、上限这些由真的服务查） */
export class MockSources {
  private state = structuredClone(SOURCES);
  private seq = 0;
  /** 暂停到时间的定时器 */
  private resume: ReturnType<typeof setTimeout> | undefined;
  reset() {
    clearTimeout(this.resume);
    this.state = structuredClone(SOURCES);
  }

  /** 此刻各来源的状态（model-sources 事件） */
  private status(): ModelSourcesStatus {
    const { sources } = this.state;
    return {
      using: usingSource(sources)!,
      sources: sources.map(({ id, name, paused }) => ({ id, name, ...(paused ? { paused } : {}) })),
    };
  }

  /**
   * 演示：第一个来源连不上，改用第二个。第一个暂停 5 分钟，到时间恢复，两次都照核心服务推状态。
   * 返回换来源的那一句；只有一个来源时不暂停，返回 undefined
   */
  pauseFirst(onChange: (ev: ModelSourcesStatus) => void): string | undefined {
    const [first, second] = this.state.sources;
    if (!second) return undefined;
    const { id } = first;
    clearTimeout(this.resume);
    for (const s of this.state.sources) delete s.paused;
    first.paused = { until: new Date(Date.now() + PAUSE_MS).toISOString(), failure: 'unreachable' };
    this.resume = setTimeout(() => {
      delete this.state.sources.find((s) => s.id === id)?.paused;
      onChange(this.status());
    }, PAUSE_MS);
    onChange(this.status());
    return `无法连接「${first.name}」，已改用「${second.name}」`;
  }

  view(): ModelSourcesState {
    return structuredClone(this.state);
  }

  externalModel(model: string, onChange: () => void) {
    const [first] = this.state.sources;
    if (!first.models.some((m) => m.id === model)) {
      first.models.push({ id: model, contextLimit: null, images: true });
    }
    first.currentModel = model;
    onChange();
  }

  api(onChange: () => void): ModelSourcesApi {
    // 照演示面板「保存的结果」；field 是被拒时记在哪一项上
    const save = async (field = '') => {
      await delay(200);
      const mode = devUi.get().settingsSave;
      if (mode === 'fail') throw new ApiError('与核心服务的连接中断', 0);
      if (mode === 'reject') {
        throw new ApiError('有项不合规', 400, [
          { name: field, code: 'type', text: '值的类型有误' },
        ]);
      }
    };
    const apply = async (op: SourceOp, field?: string) => {
      await save(field);
      this.state = applyOp(this.state, op);
      onChange();
      return { modelSources: this.view() };
    };
    return {
      add: async (body) => {
        await save('name');
        const id = `new-${++this.seq}`;
        const models = body.models.map(toModel);
        this.state.sources.push({
          id,
          name: body.name,
          baseURL: body.baseURL,
          apiKeySet: !!body.apiKey,
          headersSet: !!body.headers,
          models,
          currentModel: models[0].id,
          sessionHeader: false,
          filesApi: false,
          filesApiDays: 7,
        });
        onChange();
        return { modelSources: this.view(), id };
      },
      patch: async (id, { name, baseURL, apiKey, headers, ...patch }) => {
        const draft = Object.entries({ name, baseURL, apiKey, headers }).find(
          ([, v]) => v !== undefined,
        );
        const res = await apply({ t: 'source', id, patch }, draft?.[0]);
        const source = this.state.sources.find((s) => s.id === id);
        if (source) {
          if (name !== undefined) source.name = name;
          if (baseURL !== undefined) source.baseURL = baseURL;
          if (apiKey !== undefined) source.apiKeySet = apiKey !== '';
          if (headers !== undefined) source.headersSet = headers !== '';
          onChange();
        }
        return { ...res, modelSources: this.view() };
      },
      remove: (id) => apply({ t: 'remove', id }),
      order: (ids) => apply({ t: 'order', ids }),
      addModels: async (id, models) => {
        const have = this.state.sources.find((s) => s.id === id)?.models ?? [];
        const added = models.filter((m) => !have.some((x) => x.id === m.id)).map((m) => m.id);
        return { ...(await apply({ t: 'add-models', id, models })), added };
      },
      patchModel: (id, { model, ...patch }) => apply({ t: 'model', id, model, patch }),
      removeModels: (id, models) => apply({ t: 'remove-models', id, models }),
      choose: (purpose, choice) => apply({ t: 'purpose', purpose, choice }),
      test: async (body) => {
        await delay(900);
        const source = this.state.sources.find((s) => s.id === body.source);
        const mode = devUi.get().settingsProbe;
        if (mode === 'down') throw new ApiError('与核心服务的连接中断', 0);
        if (mode === 'fail') return { ok: false, durationMs: 340, error: '请求失败（401）' };
        return { ok: true, model: body.model ?? source?.currentModel ?? '', durationMs: 812 };
      },
      fetchModels: async () => {
        await delay(900);
        const mode = devUi.get().modelList;
        if (mode === 'unsupported') return { result: 'unsupported' };
        if (mode === 'fail') return { result: 'failed', error: 'API key 无效或无权限' };
        return { result: 'ok', models: LISTED };
      },
    };
  }
}

export class MockSettings {
  private states = new Map<string, State>();
  /** 模型来源 */
  readonly models = new MockSources();

  constructor() {
    this.reset();
  }

  reset() {
    this.models.reset();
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
          ...(def.status ? { status: def.status } : {}),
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

  /** 这一项此刻在不在：「没有」档位里没有插件声明服务（服务的项、要服务的四个工具的开关都不列） */
  private declared(def: Def): boolean {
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

  private services(): SettingsService[] {
    if (devUi.get().service === 'none') return [];
    return SERVICES.map((x): SettingsService => {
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
        requestsToday: x.requestsToday,
      };
    });
  }

  private tools(): SettingsTool[] {
    const none = devUi.get().service === 'none';
    const anyService = this.services().some((x) => x.installed);
    return CATALOG.filter((t) => !(none && t.needsService)).map((t): SettingsTool => {
      const missing = (t.creds ?? []).filter((name) => !this.credSet(name));
      const installed = missing.length === 0 && (!t.needsService || anyService);
      const calls = installed ? { ...t.calls } : { total: 0, failed: 0 };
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
        callsToday: calls,
        ...(t.quota
          ? {
              quota: {
                title: t.quota.title,
                today: installed ? t.calls.total : 0,
                max: this.num(t.quota.setting),
              },
            }
          : {}),
        description: t.description,
        // worker 开着时创建任务、修改任务另有一份给 worker 的说明
        ...(t.workerDescription && this.flag('LUOLI_WORKER')
          ? { workerDescription: t.workerDescription }
          : {}),
      };
    });
  }

  private groups(): SettingsToolGroup[] {
    const listed = new Set(this.tools().map((t) => t.name));
    const groups: SettingsToolGroup[] = [];
    for (const pl of PLUGINS) {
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
    const base = { items: this.items(), modelSources: this.models.view() };
    if (!withInfo) return base;
    const omit = <T extends object>(row: T, keys: string[]): T =>
      Object.fromEntries(Object.entries(row).filter(([k]) => !keys.includes(k))) as T;
    return {
      ...base,
      tools: this.tools().map((t) => omit(t, ['callsToday', 'quota', 'description'])),
      services: this.services().map((x) => omit(x, ['monitorTasks'])),
    };
  }

  async read(): Promise<SettingsResponse> {
    await delay(160);
    return {
      items: this.items(),
      modelSources: this.models.view(),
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
        if (name === 'LUOLI_TELEGRAM_OWNER' && !/^0*[1-9]\d*$/.test(t))
          return bad('ids', '不是数字 id');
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
      // 没填写的项存成空串就是回到没填写（设置文件里不留）；环境变量给过值的，文件里得留着空串盖住它
      st.source = st.def.unset && next === '' && st.base.source === 'default' ? 'default' : 'file';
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
    if (def.name === 'LUOLI_TELEGRAM_OWNER') return String(v).trim().replace(/^0+/, '');
    if (typeof v === 'string') return v.trim();
    if (!Array.isArray(v)) return v;
    const xs = v.map((x) => x.trim()).filter(Boolean);
    return def.kind === 'words' ? [...new Set(xs.map((x) => x.toLowerCase()))] : xs;
  }

  /** 演示：另一个标签页把第一个来源的当前模型改成了 value（推 settings 事件） */
  externalModel(value: string, onChange: (ev: SettingsEvent) => void) {
    this.models.externalModel(value, () => onChange(this.event(false)));
  }

  /** 模型来源的假接口；改了东西以后经 onChange 推 settings 事件 */
  sourcesApi(onChange: (ev: SettingsEvent) => void): ModelSourcesApi {
    return this.models.api(() => onChange(this.event(false)));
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
   * 都过了结果由演示面板里「测试连接的结果」定：通、不通（401）、核心服务没响应。不保存，不推事件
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
    const mode = devUi.get().settingsProbe;
    if (mode === 'down') throw new ApiError('与核心服务的连接中断', 0);
    if (mode === 'fail') return { ok: false, durationMs: 340, error: '请求失败（401）' };
    return { ok: true, durationMs: 412 };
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
   * 合起来地址、模型缺一项时那一项是必填；结果由演示面板里「测试连接的结果」定：通、不通（连不上接口）、核心服务没响应。不保存，不推事件
   */
  async testHistory(values: Record<string, SettingValue | null>): Promise<EmbeddingTestResponse> {
    await delay(900);
    const mode = devUi.get().settingsProbe;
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
