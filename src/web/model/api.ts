import type {
  CancelTaskResponse,
  ConversationResponse,
  ConversationRow,
  ConversationsResponse,
  ErrorResponse,
  MessagesResponse,
  PromptItem,
  PromptProblem,
  PromptsResponse,
  SettingProblemItem,
  SettingValue,
  SettingsPatchResponse,
  SettingsResponse,
  SettingsTestResponse,
  TasksResponse,
  TodaySummary,
} from '../../server/types';

/* 洛璃服务的数据接口（src/server/api.ts）：用普通的 fetch 调，类型来自 src/server/types.ts。
   开发模式里模拟服务（dev/mock-server.ts）实现同一个接口，所以取数据、翻页、标记已读的逻辑只有一份（sync.ts） */
export interface Api {
  conversations(): Promise<ConversationsResponse>;
  conversation(id: string): Promise<ConversationResponse>;
  messages(id: string, q: { before?: number; limit?: number }): Promise<MessagesResponse>;
  markRead(id: string, seq: number): Promise<ConversationRow>;
  today(): Promise<TodaySummary>;
  /** 进行中的任务，加上最近 30 天里结束的 */
  tasks(): Promise<TasksResponse>;
  /** 取消一个任务（任何会话的都行）；已经结束的 409，没有这个任务 404 */
  cancelTask(id: number): Promise<CancelTaskResponse>;
  /** 各项设置的值和来历，加上只读的启动项、工具、服务 */
  settings(): Promise<SettingsResponse>;
  /** 改设置：一次几项，名字（环境变量名）→ 新的值，null 是恢复。几项一起成败；有项不合规时抛 400，problems 里是各项的原因 */
  patchSettings(values: Record<string, SettingValue | null>): Promise<SettingsPatchResponse>;
  /** 测试连接：用这些值（没送的用当前的）发一次最小的请求，不保存；通没通都回 200，送的值不合规时抛 400（problems） */
  testSettings(values: Record<string, SettingValue | null>): Promise<SettingsTestResponse>;
  /** 十三个提示词：人设在最前 */
  prompts(): Promise<PromptsResponse>;
  /** 保存一个提示词的内容；检查不过抛 400（problems 是 PromptProblem） */
  savePrompt(id: string, text: string): Promise<PromptItem>;
  /** 恢复一个提示词的默认内容（删掉数据目录里覆盖的那一份）；不能恢复的（设了 LUOLI_PROMPT 的人设）409 */
  restorePrompt(id: string): Promise<PromptItem>;
}

/** 核心服务回 400 时带的原因：改设置、测试连接给的是 SettingProblemItem（有 name），保存提示词给的是 PromptProblem */
export type ApiProblem = SettingProblemItem | PromptProblem;

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** 400 时服务给的不合规的原因（改设置、测试连接、保存提示词） */
    readonly problems?: ApiProblem[],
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
    res = await fetch(path, init);
  } catch {
    // 网络错误（服务没运行、连接断了）：浏览器给的是英文原文，换成中文的说法
    throw new ApiError('与核心服务的连接中断', 0);
  }
  if (!res.ok) {
    let message = `请求失败（HTTP ${res.status}）`;
    let problems: ApiProblem[] | undefined;
    try {
      const body = (await res.json()) as Partial<ErrorResponse> & {
        problems?: ApiProblem[];
      };
      if (body.error) message = body.error;
      if (Array.isArray(body.problems)) problems = body.problems;
    } catch {
      /* 不是 JSON：用状态码 */
    }
    throw new ApiError(message, res.status, problems);
  }
  try {
    return (await res.json()) as T;
  } catch {
    throw new ApiError('服务返回的内容读不懂', res.status);
  }
}

const seg = encodeURIComponent;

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
  testSettings: (values) =>
    request('/api/settings/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ values }),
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
};
