import { guardedFetch } from './guard';
import type {
  AvatarsResponse,
  CancelTaskResponse,
  TelegramGroupsResponse,
  TelegramUsersResponse,
  ConversationResponse,
  ConversationRow,
  ConversationsResponse,
  EmbeddingTestResponse,
  ErrorResponse,
  GroupCard,
  HistoryStatusResponse,
  ImageDetail,
  LogsQuery,
  LogsResponse,
  MemoriesResponse,
  MemoryClearResponse,
  MemoryDeleteResponse,
  MemoryErrorResponse,
  MemoryMergeStartResponse,
  MemoryResponse,
  MemoryUndoResponse,
  MessagesResponse,
  PersonCard,
  PromptItem,
  PromptProblem,
  PromptsResponse,
  SettingProblemItem,
  SettingValue,
  ModelChoice,
  ModelListRequest,
  ModelListResponse,
  ModelPurpose,
  ModelSourceAddRequest,
  ModelSourceAddResponse,
  ModelSourcePatchRequest,
  ModelSourcesResponse,
  NewSourceModel,
  SourceModelPatchRequest,
  SourceModelsAddResponse,
  SettingsTestRequest,
  SettingsKeptDeleteRequest,
  SettingsKeptDeleteResponse,
  SettingsPatchResponse,
  SettingsProbeRequest,
  SettingsProbeResponse,
  SettingsResponse,
  SettingsTestResponse,
  TasksResponse,
  StatsHistory,
  TodaySummary,
  WorkerDetail,
  WorkerRow,
} from '../../server/types';

/** 改模型来源的几个接口（/api/settings/ 下，见 server/types.ts「模型来源」） */
export interface ModelSourcesApi {
  add(body: ModelSourceAddRequest): Promise<ModelSourceAddResponse>;
  patch(id: string, body: ModelSourcePatchRequest): Promise<ModelSourcesResponse>;
  remove(id: string): Promise<ModelSourcesResponse>;
  order(ids: string[]): Promise<ModelSourcesResponse>;
  addModels(id: string, models: NewSourceModel[]): Promise<SourceModelsAddResponse>;
  patchModel(id: string, body: SourceModelPatchRequest): Promise<ModelSourcesResponse>;
  removeModels(id: string, models: string[]): Promise<ModelSourcesResponse>;
  choose(purpose: ModelPurpose, choice: ModelChoice | null): Promise<ModelSourcesResponse>;
  test(body: SettingsTestRequest): Promise<SettingsTestResponse>;
  fetchModels(body: ModelListRequest): Promise<ModelListResponse>;
}

/* 洛璃服务的数据接口（src/server/api.ts）：用普通的 fetch 调，类型来自 src/server/types.ts。
   开发模式里模拟服务（dev/mock-server.ts）实现同一个接口，所以取数据、翻页、标记已读的逻辑只有一份（sync.ts） */
export interface Api {
  conversations(): Promise<ConversationsResponse>;
  conversation(id: string): Promise<ConversationResponse>;
  messages(id: string, q: { before?: number; limit?: number }): Promise<MessagesResponse>;
  markRead(id: string, seq: number): Promise<ConversationRow>;
  today(): Promise<TodaySummary>;
  /** 核心服务的日志，按条件取一批（见 LogsQuery） */
  logs(q: LogsQuery): Promise<LogsResponse>;
  /** 过去每一天的汇总 */
  statsHistory(): Promise<StatsHistory>;
  /** 进行中的任务，加上最近 30 天里结束的 */
  tasks(): Promise<TasksResponse>;
  /** 取消一个任务（任何会话的都行）；已经结束的 409，没有这个任务 404 */
  cancelTask(id: number): Promise<CancelTaskResponse>;
  /** 一个 worker 的详情；没有这个编号、清理掉了的 404 */
  worker(ref: string): Promise<WorkerDetail>;
  /** 中止一个 worker，返回中止以后的那一行；没有的 404，已经结束的 409 */
  stopWorker(ref: string): Promise<WorkerRow>;
  /** 各项设置的值和来历，加上只读的启动项、工具、服务 */
  settings(): Promise<SettingsResponse>;
  /** 改设置：一次几项，名字（环境变量名）→ 新的值，null 是恢复。几项一起成败；有项不合规时抛 400，problems 里是各项的原因 */
  patchSettings(values: Record<string, SettingValue | null>): Promise<SettingsPatchResponse>;
  /** 模型来源的接口 */
  modelSources: ModelSourcesApi;
  /** 检索历史消息的索引和向量此刻的状态（「工具与服务」里「历史消息」一组打开时取）；没有检索功能的装配回 404 */
  historyStatus(): Promise<HistoryStatusResponse>;
  /** 向量服务的测试连接：用这些值（只收地址、模型、API key，没送的用当前的）发一次最小的 embedding 请求，不保存；通没通都回 200，送的值不合规时抛 400（problems） */
  testHistory(values: Record<string, SettingValue | null>): Promise<EmbeddingTestResponse>;
  /** 测试凭据：服务或工具（给一个），用这些凭据（没送的用当前的）测一次，不保存；通没通都回 200，凭据不合规或不齐时抛 400（problems） */
  probeSettings(req: SettingsProbeRequest): Promise<SettingsProbeResponse>;
  /** 删设置文件里原样留着的设置（一次一处）：成功回删完以后留着的；没有这一处、键不在列出的里面 404 */
  deleteKept(req: SettingsKeptDeleteRequest): Promise<SettingsKeptDeleteResponse>;
  /** 十七个提示词：人设在最前 */
  prompts(): Promise<PromptsResponse>;
  /** 保存一个提示词的内容；检查不过抛 400（problems 是 PromptProblem） */
  savePrompt(id: string, text: string): Promise<PromptItem>;
  /** 恢复一个提示词的默认内容（删掉数据目录里覆盖的那一份）；不能恢复的（设了 LUOLI_PROMPT 的人设）409 */
  restorePrompt(id: string): Promise<PromptItem>;
  /** 取到了头像的全部对象：平台 → 平台里的 id → 取文件的地址 */
  avatars(): Promise<AvatarsResponse>;
  /** 在 Telegram 里发过言的全部用户，最近发言的在前 */
  telegramUsers(): Promise<TelegramUsersResponse>;
  /** bot 在里面的 Telegram 群，最近有动静的在前 */
  telegramGroups(): Promise<TelegramGroupsResponse>;
  /** 看图层要的一张图的详情（大小、宽高、描述）；name 是文件存储里的名字；没有这个文件 404 */
  imageDetail(name: string): Promise<ImageDetail>;
  /** 人的资料卡：按平台里的 id 取（convId 是看着的会话，统计按它算） */
  person(convId: string, personId: string): Promise<PersonCard>;
  /** 按用户名找人（不带 @，不分大小写，所有会话里找）；找不到 404 */
  personByUsername(convId: string, username: string): Promise<PersonCard>;
  /** 群的资料卡（只有群） */
  groupCard(convId: string): Promise<GroupCard>;
  /** 一个会话的全部记忆、往事、最近的留底、四个上限 */
  memories(convId: string): Promise<MemoriesResponse>;
  /** 新增一条（内容由核心服务整理）；出错带代号：empty、too-long、duplicate、full、no-conversation */
  addMemory(convId: string, content: string): Promise<MemoryResponse>;
  /** 更新一条（ref 不带 #；往事的编号改的是往事，上限另算）；出错另有 missing */
  updateMemory(convId: string, ref: string, content: string): Promise<MemoryResponse>;
  /** 删除一条，返回撤销的凭据（60 秒内、只能用一次） */
  deleteMemory(convId: string, ref: string): Promise<MemoryDeleteResponse>;
  /** 清空，返回撤销的凭据（一条都没有时没有） */
  clearMemories(convId: string): Promise<MemoryClearResponse>;
  /** 撤销删除、清空：出错代号 undo-expired、ref-taken、full */
  undoMemories(convId: string, undo: string): Promise<MemoryUndoResponse>;
  /** 恢复一条留底：出错代号 backup-missing、memory-missing、ref-taken、full */
  restoreMemory(convId: string, backupId: number): Promise<MemoryResponse>;
  /**
   * 合并往事：马上回 202「已开始」，不等合并做完（做完由 merge_end 事件告知）；这个会话已经有一次在合并（定时的、别处点的）
   * 回 409，出错代号 merging
   */
  mergeMemories(convId: string): Promise<MemoryMergeStartResponse>;
}

/** 核心服务回 400 时带的原因：改设置、测试连接给的是 SettingProblemItem（有 name），保存提示词给的是 PromptProblem */
type ApiProblem = SettingProblemItem | PromptProblem;

/** 记忆的接口出错时带的代号和用得上的数（code、chars、ref）；别的接口没有 */
type ApiErrorExtra = Partial<Pick<MemoryErrorResponse, 'code' | 'chars' | 'ref'>>;

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** 400 时服务给的不合规的原因（改设置、测试连接、保存提示词） */
    readonly problems?: ApiProblem[],
    /** 记忆的接口给的代号（面板按代号换成自己的字） */
    readonly extra?: ApiErrorExtra,
  ) {
    super(message);
  }
}

/** 400 带的原因里属于设置的（每条有 name） */
export function settingProblems(e: unknown): SettingProblemItem[] | undefined {
  if (!(e instanceof ApiError)) return undefined;
  return e.problems?.filter((p): p is SettingProblemItem => 'name' in p);
}
/** 400 带的原因里属于提示词的 */
export function promptProblems(e: unknown): PromptProblem[] {
  if (!(e instanceof ApiError)) return [];
  return (e.problems ?? []).filter((p): p is PromptProblem => !('name' in p));
}

export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    // 收到 401 时报警（登录可能被撤掉了），由会话层查一次再定回不回登录页
    res = await guardedFetch(path, init);
  } catch {
    // 网络错误（服务没运行、连接断了）：浏览器给的是英文原文，换成中文的说法
    throw new ApiError('与核心服务的连接中断', 0);
  }
  if (!res.ok) {
    let message = `请求失败（HTTP ${res.status}）`;
    let problems: ApiProblem[] | undefined;
    let extra: ApiErrorExtra | undefined;
    try {
      const body = (await res.json()) as Partial<ErrorResponse> &
        ApiErrorExtra & {
          problems?: ApiProblem[];
        };
      if (body.error) message = body.error;
      if (Array.isArray(body.problems)) problems = body.problems;
      if (typeof body.code === 'string') {
        extra = { code: body.code };
        if (typeof body.chars === 'number') extra.chars = body.chars;
        if (typeof body.ref === 'string') extra.ref = body.ref;
      }
    } catch {
      /* 不是 JSON：用状态码 */
    }
    throw new ApiError(message, res.status, problems, extra);
  }
  try {
    return (await res.json()) as T;
  } catch {
    throw new ApiError('服务返回的内容读不懂', res.status);
  }
}

const seg = encodeURIComponent;

/** 设置接口里带请求体的请求。删除来源没有请求体，也要带 JSON 的 Content-Type */
const send = <T>(method: string, path: string, body?: unknown): Promise<T> =>
  request<T>(`/api/settings/${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

export const httpApi: Api = {
  conversations: () => request('/api/conversations'),
  conversation: (id) => request(`/api/conversations/${seg(id)}`),
  messages(id, { before, limit }) {
    const q = new URLSearchParams();
    if (before !== undefined) q.set('before', String(before));
    if (limit !== undefined) q.set('limit', String(limit));
    const qs = q.toString();
    return request(`/api/conversations/${seg(id)}/messages${qs ? '?' + qs : ''}`);
  },
  // 非 GET 的请求必须带 Content-Type: application/json（访问控制）
  markRead: (id, seq) =>
    request(`/api/conversations/${seg(id)}/read`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ seq }),
    }),
  today: () => request('/api/today'),
  // 编号里带 #，要编码
  worker: (ref) => request(`/api/workers/${seg(ref)}`),
  stopWorker: (ref) =>
    request(`/api/workers/${seg(ref)}/stop`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    }),
  logs(q) {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(q)) {
      if (v !== undefined && v !== false) p.set(k, String(v));
    }
    const qs = p.toString();
    return request(`/api/logs${qs ? '?' + qs : ''}`);
  },
  statsHistory: () => request('/api/stats/history'),
  tasks: () => request('/api/tasks'),
  cancelTask: (id) =>
    request(`/api/tasks/${id}/cancel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    }),
  settings: () => request('/api/settings'),
  patchSettings: (values) =>
    request('/api/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ values }),
    }),
  modelSources: {
    add: (body) => send('POST', 'model-sources', body),
    patch: (id, body) => send('PATCH', `model-sources/${seg(id)}`, body),
    remove: (id) => send('DELETE', `model-sources/${seg(id)}`),
    order: (ids) => send('PUT', 'model-sources/order', { ids }),
    addModels: (id, models) => send('POST', `model-sources/${seg(id)}/models`, { models }),
    patchModel: (id, body) => send('PATCH', `model-sources/${seg(id)}/models`, body),
    removeModels: (id, models) => send('DELETE', `model-sources/${seg(id)}/models`, { models }),
    choose: (purpose, choice) => send('PUT', `model-purposes/${purpose}`, { choice }),
    test: (body) => send('POST', 'model-sources/test', body),
    fetchModels: (body) => send('POST', 'model-sources/fetch-models', body),
  },
  historyStatus: () => request('/api/settings/history'),
  testHistory: (values) =>
    request('/api/settings/history/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ values }),
    }),
  probeSettings: (req) =>
    request('/api/settings/probe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req),
    }),
  deleteKept: (req) =>
    request('/api/settings/kept', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req),
    }),
  prompts: () => request('/api/prompts'),
  savePrompt: (id, text) =>
    request(`/api/prompts/${seg(id)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    }),
  restorePrompt: (id) =>
    request(`/api/prompts/${seg(id)}/restore`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    }),
  avatars: () => request('/api/avatars'),
  telegramUsers: () => request('/api/telegram/users'),
  telegramGroups: () => request('/api/telegram/groups'),
  imageDetail: (name) => request(`/api/images/${seg(name)}`),
  person: (convId, personId) =>
    request(`/api/conversations/${seg(convId)}/people/${seg(personId)}`),
  personByUsername: (convId, username) =>
    request(`/api/conversations/${seg(convId)}/people?username=${seg(username)}`),
  groupCard: (convId) => request(`/api/conversations/${seg(convId)}/card`),
  memories: (convId) => request(`/api/conversations/${seg(convId)}/memories`),
  addMemory: (convId, content) =>
    request(`/api/conversations/${seg(convId)}/memories`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content }),
    }),
  updateMemory: (convId, ref, content) =>
    request(`/api/conversations/${seg(convId)}/memories/${seg(ref)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content }),
    }),
  deleteMemory: (convId, ref) =>
    request(`/api/conversations/${seg(convId)}/memories/${seg(ref)}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    }),
  clearMemories: (convId) =>
    request(`/api/conversations/${seg(convId)}/memories`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    }),
  undoMemories: (convId, undo) =>
    request(`/api/conversations/${seg(convId)}/memories/undo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ undo }),
    }),
  restoreMemory: (convId, backupId) =>
    request(`/api/conversations/${seg(convId)}/memory-backups/${backupId}/restore`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    }),
  mergeMemories: (convId) =>
    request(`/api/conversations/${seg(convId)}/memories/merge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    }),
};
