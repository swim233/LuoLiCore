import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { getSystemErrorMessage } from 'node:util';
import { Agent, fetch as undiciFetch } from 'undici';
import type {
  ChatChunk,
  ChatRequest,
  CommandEvent,
  CommandKind,
  CommandRequest,
  ConversationRow,
  ConversationsResponse,
  ErrorResponse,
  PluginCommandBody,
  PluginCommandResponse,
} from '../server/types.js';
import { readChatStream, readEventStream } from './chat-stream.js';

/** 发 HTTP 请求（测试里换成直接调服务的 app） */
export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** 连不上洛璃服务：没在运行、端口不对，或者回的不是洛璃服务 */
export class ServiceUnreachable extends Error {
  constructor(cause?: unknown) {
    super('无法连接核心服务', { cause });
    this.name = 'ServiceUnreachable';
  }
}

/**
 * 令牌的问题（ADR-0034）：服务回了 401。读不了令牌文件时是读不了的原因，读到了却不对时是「令牌无效」。message 是
 * 给人看的那一句（原文在 .grill/phase-9/final.md）
 */
export class TokenProblem extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TokenProblem';
  }
}

/** 令牌被服务拒绝时的那一句 */
export const tokenRejectedText = '令牌无效，请确认 CLI 与核心服务使用同一数据目录';

/** 读不了令牌文件时的那一句：权限不足时叫人换用户，文件不存在时写「文件不存在」，别的写系统的说明 */
export function tokenUnreadableText(path: string, error: unknown): string {
  const { code, errno } = error as NodeJS.ErrnoException;
  if (code === 'EACCES' || code === 'EPERM') {
    return `无法读取令牌文件 ${path}，请以运行核心服务的用户执行`;
  }
  const reason =
    code === 'ENOENT'
      ? '文件不存在'
      : typeof errno === 'number'
        ? getSystemErrorMessage(errno)
        : (error as Error).message;
  return `无法读取令牌文件 ${path}：${reason}`;
}

/** 发出去了：回复的流（会话 id 取自响应头），或者服务拒绝的原因 */
export type Sent =
  | { ok: true; conversationId?: string; chunks: AsyncGenerator<ChatChunk, void, undefined> }
  | { ok: false; status: number; error: string };

/** 指令发出去了：事件的流，或者服务拒绝的原因 */
export type CommandSent =
  | { ok: true; events: AsyncGenerator<CommandEvent, void, undefined> }
  | { ok: false; status: number; error: string };

/** 健康检查、读会话列表最多等这么久 */
const requestTimeoutMs = 5000;

/**
 * 发消息后等响应头、读回复时两段数据之间，最多等这么久。服务在回复的流里每 25 秒发一次心跳
 * （排队等别人的回复时也发），超过这个时间没有任何数据，就是服务卡住或连接断了
 */
export const readTimeoutMs = 60_000;

/**
 * 洛璃服务的客户端：只连 127.0.0.1:port，用服务的 HTTP 接口（访问控制要求非 GET 请求都是 JSON）。
 * 默认用 undici 的 fetch：等响应头、两段数据之间最多等 readTimeoutMs（Node 自带的 fetch 默认
 * 300 秒），超时按连接断了处理。
 * 每次连接都读一遍令牌文件（ADR-0034，核心服务每次启动换一个），带 Authorization: Bearer。读不了时照样发出去、
 * 不带令牌：服务没在运行时照旧是「无法连接核心服务」，连上了（401）才说读不了的原因。readToken 读文件，测试里换掉
 */
export function createClient({
  port,
  fetch,
  tokenPath,
  readToken = (path) => readFile(path, 'utf8'),
}: {
  port: number;
  fetch?: Fetch;
  /** 令牌文件（见 config.ts 的 cliTokenPath） */
  tokenPath: string;
  readToken?: (path: string) => Promise<string>;
}) {
  const address = `127.0.0.1:${port}`;
  const base = `http://${address}`;
  const agent = fetch
    ? undefined
    : new Agent({ headersTimeout: readTimeoutMs, bodyTimeout: readTimeoutMs });
  const send: Fetch =
    fetch ??
    ((url, init) =>
      undiciFetch(url, {
        ...(init as Parameters<typeof undiciFetch>[1]),
        dispatcher: agent,
      }) as unknown as Promise<Response>);

  /**
   * 发请求，带上令牌；连不上（不是自己中止的）抛 ServiceUnreachable，服务回 401 抛 TokenProblem。init.headers 只用
   * 普通对象
   */
  async function request(path: string, init: RequestInit = {}): Promise<Response> {
    const shown = resolve(tokenPath);
    let token: string | undefined;
    let unreadable: string | undefined;
    try {
      token = (await readToken(tokenPath)).trim() || undefined;
    } catch (error) {
      unreadable = tokenUnreadableText(shown, error);
    }
    const headers = {
      ...(init.headers as Record<string, string> | undefined),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    };
    let response: Response;
    try {
      response = await send(`${base}${path}`, { ...init, headers });
    } catch (error) {
      if (init.signal?.aborted) throw error;
      throw new ServiceUnreachable(error);
    }
    if (response.status === 401) {
      await response.body?.cancel().catch(() => {});
      throw new TokenProblem(unreadable ?? tokenRejectedText);
    }
    return response;
  }

  return {
    /** 显示在提示里的地址，如 127.0.0.1:7310 */
    address,

    /** 服务在运行：GET /api/health 回的是洛璃服务的状态。令牌的问题（401）抛 TokenProblem */
    async healthy(): Promise<boolean> {
      try {
        const response = await request('/api/health', {
          signal: AbortSignal.timeout(requestTimeoutMs),
        });
        if (!response.ok) return false;
        const status = (await response.json()) as Record<string, unknown>;
        return (
          typeof status.startedAt === 'string' &&
          typeof status.uptimeSeconds === 'number' &&
          typeof status.telegram === 'object' &&
          status.telegram !== null
        );
      } catch (error) {
        if (error instanceof TokenProblem) throw error;
        return false;
      }
    },

    /**
     * 最后消息最新的 CLI 会话（--resume 用）；没有时 undefined。连不上抛 ServiceUnreachable，令牌的问题抛
     * TokenProblem
     */
    async latestCliConversation(): Promise<ConversationRow | undefined> {
      const response = await request('/api/conversations', {
        signal: AbortSignal.timeout(requestTimeoutMs),
      }).catch((error: unknown) => {
        throw error instanceof ServiceUnreachable || error instanceof TokenProblem
          ? error
          : new ServiceUnreachable(error);
      });
      if (!response.ok) throw new ServiceUnreachable(`HTTP ${response.status}`);
      const { conversations } = (await response.json()) as ConversationsResponse;
      return conversations
        .filter((row) => row.platform === 'cli')
        .reduce<ConversationRow | undefined>(
          (latest, row) => (latest === undefined || row.lastAt > latest.lastAt ? row : latest),
          undefined,
        );
    },

    /**
     * 发一条消息：POST /api/chat。signal 中止时断开请求（服务把断开当作中止）。连不上抛
     * ServiceUnreachable，令牌的问题抛 TokenProblem；signal 已中止时照样抛出中止的错误
     */
    async chat(body: ChatRequest, signal?: AbortSignal): Promise<Sent> {
      const response = await request('/api/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal,
      });
      if (!response.ok || !response.body) return refused(response);
      return {
        ok: true,
        conversationId: response.headers.get('x-conversation-id') ?? undefined,
        chunks: readChatStream(response.body),
      };
    },

    /**
     * 执行一条指令：POST /api/conversations/:id/compact 或 /clear，执行人是 author。signal 中止时
     * 断开请求（服务把断开当作取消：等着的不执行，进行中的压缩中止）。连不上抛 ServiceUnreachable
     */
    async command(
      conversationId: string,
      kind: CommandKind,
      author: string,
      signal?: AbortSignal,
    ): Promise<CommandSent> {
      const body: CommandRequest = { author };
      const response = await request(
        `/api/conversations/${encodeURIComponent(conversationId)}/${kind}`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
          signal,
        },
      );
      if (!response.ok || !response.body) return refused(response);
      return { ok: true, events: readEventStream<CommandEvent>(response.body) };
    },

    /**
     * 执行插件的一条指令：POST /api/commands/:name。没有这条指令时 status 是 404（调用方照普通消息发出去）。
     * signal 中止时断开请求（服务把断开当作中止）。连不上抛 ServiceUnreachable
     */
    async pluginCommand(
      name: string,
      body: PluginCommandBody,
      signal?: AbortSignal,
    ): Promise<
      { ok: true; result: PluginCommandResponse } | { ok: false; status: number; error: string }
    > {
      const response = await request(`/api/commands/${encodeURIComponent(name)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal,
      });
      if (!response.ok) return refused(response);
      return { ok: true, result: (await response.json()) as PluginCommandResponse };
    },

    /** 中止这个会话的回复：POST /api/chat/:id/abort（JSON {}）。出错不抛 */
    async abort(conversationId: string): Promise<void> {
      try {
        const response = await request(`/api/chat/${encodeURIComponent(conversationId)}/abort`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: '{}',
          signal: AbortSignal.timeout(requestTimeoutMs),
        });
        await response.body?.cancel();
      } catch {
        // 连不上时回复的流也会断，由读流的那边处理
      }
    },

    /** 退出前关掉连接（不然空闲的 keep-alive 连接会让进程多等几秒）；最多等 1 秒，之后直接断掉 */
    async close(): Promise<void> {
      if (!agent) return;
      let timer: NodeJS.Timeout | undefined;
      const closed = await Promise.race([
        agent.close().then(() => true),
        new Promise<false>((resolve) => {
          timer = setTimeout(() => resolve(false), 1000);
        }),
      ]);
      clearTimeout(timer);
      if (!closed) await agent.destroy().catch(() => {});
    },
  };
}

export type Client = ReturnType<typeof createClient>;

/** 服务拒绝了请求：状态码与原因（ErrorResponse 的 error；读不出时写状态码） */
async function refused(response: Response): Promise<{ ok: false; status: number; error: string }> {
  const error = await response
    .json()
    .then((json) => (json as ErrorResponse).error)
    .catch(() => `HTTP ${response.status}`);
  return { ok: false, status: response.status, error };
}

/** 连不上时的提示（用户定的原话），地址取实际要连的那个 */
export function unreachableText(address: string): string {
  return `无法连接核心服务（${address}），请先运行 pnpm start 以启动服务`;
}
