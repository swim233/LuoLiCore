import type { ChatApi } from './chat-api';
import type { QuoteMeta } from './quote';
import type { ImageInfo, ModelCall, Part, ToolResultInfo } from './types';
import type {
  PromptItem,
  SettingItem,
  SettingValue,
  SettingsProbeRequest,
  SettingsProbeResponse,
  SettingsTestResponse,
} from '../../server/types';

/* 数据源：数据层（db、bus、status、nowModel）的「进口」。
   部件读的是客户端的数据层，不关心数据从哪来；数据源负责把数据灌进去、把实时事件发到总线上，并提供界面要用的几个操作。
   - live-source.ts：正式构建用，连洛璃服务（取会话与今日概况、连上 SSE、按需取消息、标记已读）；
   - dev/mock-source.ts：开发模式用，模拟服务的数据加定时脚本。
   两者灌数据的做法是同一份（sync.ts）：服务给的会话行、消息、段、今日概况放进 db，再发总线事件。
   部件读 db（同步）；按需取的数据（某个会话的消息）由数据源取回来放进 db，再发 conv:messages。 */
export interface DataSource {
  readonly kind: 'mock' | 'live';
  /** 启动时调用一次：载入初始数据、连上实时事件。返回断开的函数 */
  start(): () => void;
  /** 用户点了「立即重连」：不等原来的间隔，马上连一次。连上、没连上都由连接状态（link.ts 的 setLink）告诉界面 */
  reconnect(): void;
  /** 打开一个会话：取它最近的一批消息和全部段，放进 db（状态见 db.msgInfo）。取过的不重复取 */
  openConversation(convId: string): void;
  /** 往上翻：取更早的一批。manual：用户点了重试 */
  loadOlder(convId: string, manual?: boolean): void;
  /** 已经看到了这个会话的第 seq 条消息（一般是最后一条）：未读清零 */
  markRead(convId: string, seq: number): void;
  /** 取消一个任务：成功了任务这一行换成取消后的样子；失败时抛错，说明原因（已经结束了、没有这个任务、连不上） */
  cancelTask(id: number): Promise<void>;
  /** 取一次设置（设置的分组读取失败后点「重试」）。连上核心服务（含重连）后数据源自己取，见 settings.ts */
  loadSettings(): void;
  /** 改设置：成功时返回改完以后的各项；失败抛 ApiError（400 带各项的原因，别的状态码是核心服务没响应） */
  saveSettings(values: Record<string, SettingValue | null>): Promise<SettingItem[]>;
  /** 测试连接（接口三项）：把送去的几项（没送的用当前的）发一次最小的请求，不保存。通没通都是成功返回；送的值不合规抛 ApiError（400 带原因） */
  testSettings(values: Record<string, SettingValue | null>): Promise<SettingsTestResponse>;
  /** 测试凭据（服务、工具）：用送去的值（没送的用当前的）测一次，不保存。通没通都是成功返回；送的值不合规、凭据不齐抛 ApiError（400 带原因） */
  probeSettings(req: SettingsProbeRequest): Promise<SettingsProbeResponse>;
  /** 取一次提示词（提示词的分组读取失败后点「重试」）。连上核心服务（含重连）后数据源自己取，见 prompts.ts */
  loadPrompts(): void;
  /** 保存一个提示词的内容：成功时返回新的样子；失败抛 ApiError（400 带各条原因，别的状态码是核心服务没响应） */
  savePrompt(id: string, text: string): Promise<PromptItem>;
  /** 恢复一个提示词的默认内容：成功时返回新的样子；失败抛 ApiError（409 是不能恢复，别的状态码是核心服务没响应） */
  restorePrompt(id: string): Promise<PromptItem>;
  /** 网页对话要用的服务接口：发消息、中止、上传图片（正式构建是洛璃服务的 HTTP 接口，开发模式在浏览器里模拟） */
  chat: ChatApi;
}

/** 新写进服务的一条消息 */
export interface NewMessage {
  /** 消息 id；回复写入历史时用回复 id，和真实的服务一样 */
  id?: string;
  role: 'user' | 'assistant';
  /** 用户消息的发言人 */
  author?: { id?: string; name: string; username?: string };
  parts: Part[];
  /** 消息里的图片：luoli-file: 地址 → 信息 */
  images?: Record<string, ImageInfo | null>;
  /** 有结果的工具调用：toolCallId → 结果长度、摘要、耗时 */
  tools?: Record<string, ToolResultInfo>;
  /** 消息时间，默认现在 */
  at?: number;
  /**
   * 事件（任务触发、任务超时、监听触发、监听失败）：没有发言人的用户消息，说的是哪个任务。ref 是任务的编号
   * （不带 #），同真实的服务：换成随机编号以后写的事件才有
   */
  event?: {
    type: 'task' | 'task-missed' | 'monitor' | 'monitor-failed';
    taskId: number;
    ref?: string;
  };
  meta?: {
    aborted?: true;
    failed?: true;
    usage?: { input?: number; output?: number; cacheRead?: number };
    /** 每段思考用了多少毫秒（按 reasoning 段的顺序） */
    reasoningMs?: (number | null)[];
    /** 用户消息转发自哪里、回复了哪一条（Telegram） */
    forward?: QuoteMeta['forward'];
    replyTo?: QuoteMeta['replyTo'];
  };
}
export type NewCall = Partial<ModelCall> & {
  conversation_id: string;
  started_at: string;
  duration_ms: number;
  outcome: ModelCall['outcome'];
};

let current: DataSource | null = null;
export function setSource(s: DataSource) {
  current = s;
}
export function getSource(): DataSource {
  if (!current) throw new Error('数据源还没有设置');
  return current;
}
