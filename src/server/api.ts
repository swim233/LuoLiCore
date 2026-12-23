import { randomUUID } from 'node:crypto';
import { zValidator } from '@hono/zod-validator';
import { createUIMessageStreamResponse } from 'ai';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { fileTypeOfUrl, type Logger } from '../core/index.js';
import { limitBody } from './body-limit.js';
import { contentHeaders, fileSafetyHeaders, parseRange } from './file-response.js';
import { heartbeatMs } from './events.js';
import { withHeartbeat } from './heartbeat.js';
import { maxAuthorChars, maxFiles, maxTextChars, type Chats } from './chat.js';
import type { Events } from './events.js';
import type { TaskService } from './tasks/service.js';
import type {
  AbortResponse,
  AvatarsResponse,
  CancelTaskResponse,
  ChatAcceptedResponse,
  CommandEvent,
  CommandRequest,
  ConversationResponse,
  EmbeddingTestResponse,
  HistoryStatusResponse,
  ConversationRow,
  ConversationsResponse,
  ErrorResponse,
  GroupCard,
  ImageDetail,
  MessagesResponse,
  PersonCard,
  PromptItem,
  PromptSaveError,
  PromptsResponse,
  SettingProblemItem,
  SettingsKeptDeleteResponse,
  SettingsPatchError,
  SettingsPatchResponse,
  SettingsResponse,
  SettingsProbeResponse,
  SettingsTestResponse,
  StatsHistory,
  TasksResponse,
  TelegramGroupsResponse,
  TelegramUsersResponse,
  TodaySummary,
  WorkerDetail,
  WorkerRow,
} from './types.js';
import type { Workers } from './worker/service.js';
import type { PluginStatuses } from './plugin-host/declaration.js';
import { PromptReadError, PromptWriteError, type PromptStore } from './prompts.js';
import type { EmbeddingTest } from './history/embedding.js';
import type { ConnectionTest } from './settings/connection.js';
import type { Probe, ProbeTarget } from './settings/probe.js';
import { problemText } from './settings/definitions.js';
import type { PluginRows } from './settings/plugins-view.js';
import { modelOptionsOf, sessionHeadersOf } from './settings/runtime.js';
import {
  SettingsApplyError,
  SettingsWriteError,
  type Settings,
  type UpdateProblem,
  type UpdateResult,
} from './settings/settings.js';
import { settingItems, type TelegramNames } from './settings/view.js';
import { defaultMessages, fileScheme, maxMessages, type Views } from './views.js';

/**
 * 对话的接口（挂在 /api 下，经过访问控制），网页会话与 CLI 会话共用，见 types.ts 的 ChatRequest：
 * - POST /chat  ChatRequest → 回复的 UI message stream（ChatChunk），响应头 X-Conversation-Id；
 *   带 detached 时 → 202 ChatAcceptedResponse，响应头相同
 * - POST /chat/:id/abort  {} → AbortResponse
 * - POST /conversations/:id/compact、/clear  CommandRequest → 指令的事件流（CommandEvent），
 *   见 types.ts 的 CommandRequest；现在只收 CLI 会话
 * 请求体最多 1 MB；参数不对 400。回复与指令的流每 heartbeat 毫秒（默认 25 秒，与 SSE 相同）插一行
 * 注释 `: ping`，排队等别人的回复时也有数据，客户端可以设一个有限的读取超时
 */
export function chatRoutes({
  chats,
  heartbeat = heartbeatMs,
}: {
  chats: Chats;
  heartbeat?: number;
}) {
  const conversationId = z.string().min(1).max(200);
  // 先上传得到的文件存储地址
  const fileRef = z.string().regex(/^luoli-file:[0-9a-f]{64}\.(jpg|png|webp|gif)$/);
  const detached = z.literal(true).optional();
  const chatBody = z.union([
    z.object({ conversationId, retry: z.literal(true), detached }),
    z.object({
      platform: z.enum(['web', 'cli']).optional(),
      conversationId: conversationId.optional(),
      author: z.string().max(maxAuthorChars).optional(),
      clientId: z.string().min(1).max(100).optional(),
      text: z.string().max(maxTextChars).optional(),
      files: z.array(fileRef).max(maxFiles).optional(),
      detached,
      retry: z.undefined().optional(),
    }),
  ]);
  // 指令的执行人：去掉首尾空白后不能是空的，由 chats.command 判断
  const commandBody = z.object({
    author: z.string().min(1).max(maxAuthorChars),
  }) satisfies z.ZodType<CommandRequest>;
  return new Hono()
    .post(
      '/chat',
      limitBody(1024 * 1024, () =>
        Response.json({ error: '请求体太大' } satisfies ErrorResponse, { status: 413 }),
      ),
      zValidator('json', chatBody, invalid),
      async (c) => {
        const body = c.req.valid('json');
        const signal = c.req.raw.signal;
        const result =
          body.retry === true ? await chats.retry(body, signal) : await chats.send(body, signal);
        if (!result.ok) return c.json<ErrorResponse>({ error: result.error }, result.status);
        const headers = { 'X-Conversation-Id': result.conversationId };
        if (body.detached) {
          const { conversationId, seq, title } = result;
          return c.json<ChatAcceptedResponse>({ conversationId, seq, title }, 202, headers);
        }
        const response = createUIMessageStreamResponse({ stream: result.stream, headers });
        return new Response(withHeartbeat(response.body!, heartbeat), {
          status: response.status,
          headers: response.headers,
        });
      },
    )
    .post('/chat/:id/abort', zValidator('param', z.object({ id: conversationId }), invalid), (c) =>
      c.json<AbortResponse>({ aborted: chats.abort(c.req.valid('param').id) }),
    )
    .post(
      '/conversations/:id/:command{compact|clear}',
      limitBody(1024 * 1024, () =>
        Response.json({ error: '请求体太大' } satisfies ErrorResponse, { status: 413 }),
      ),
      zValidator(
        'param',
        z.object({ id: conversationId, command: z.enum(['compact', 'clear']) }),
        invalid,
      ),
      zValidator('json', commandBody, invalid),
      async (c) => {
        const { id, command } = c.req.valid('param');
        const result = await chats.command(
          id,
          command,
          c.req.valid('json').author,
          c.req.raw.signal,
        );
        if (!result.ok) return c.json<ErrorResponse>({ error: result.error }, result.status);
        return new Response(withHeartbeat(eventStream(result.stream), heartbeat), {
          headers: {
            'content-type': 'text/event-stream',
            'cache-control': 'no-cache',
            connection: 'keep-alive',
            'x-accel-buffering': 'no',
          },
        });
      },
    );
}

/**
 * 指令的事件流写成 SSE 的字节：一个事件一行 `data: {JSON}`，事件之间空一行，结束时一行
 * `data: [DONE]`（和对话接口的流一样）。对面不读了时取消原来的流（即取消这条指令）
 */
function eventStream(events: ReadableStream<CommandEvent>): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return events.pipeThrough(
    new TransformStream<CommandEvent, Uint8Array>({
      transform(event, controller) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
      },
      flush(controller) {
        controller.enqueue(encoder.encode('data: [DONE]\n\n'));
      },
    }),
  );
}

/**
 * 读数据的接口（挂在 /api 下，经过访问控制），返回的类型见 types.ts：
 * - GET  /conversations                        ConversationsResponse
 * - GET  /conversations/:id                    ConversationResponse
 * - GET  /conversations/:id/messages?before=&limit=   MessagesResponse
 * - POST /conversations/:id/read  { seq }      ConversationRow（同时推给所有面板）
 * - GET  /today                                TodaySummary
 * - GET  /stats/history                        StatsHistory（今天以前每一天的汇总）
 * - GET  /avatars                              AvatarsResponse
 * - GET  /telegram/users                       TelegramUsersResponse（发过言、私聊过的用户）
 * - GET  /telegram/groups                      TelegramGroupsResponse（bot 在里面的群）
 * - GET  /tasks                                TasksResponse
 * - GET  /files/:name?download=                文件存储里的文件本身（各种类型；见下面路由前的说明）
 * - GET  /images/:name                         ImageDetail（看图层：大小、宽高、描述）；不是图片、文件不存在 404
 * - GET  /conversations/:id/people/:personId   PersonCard（人的资料卡，按平台里的 id）
 * - GET  /conversations/:id/people?username=   PersonCard（按用户名找人，带不带 @ 都认、不分大小写）
 * - GET  /conversations/:id/card               GroupCard（群的资料卡；不是群 404）
 * 资料卡在和这个会话同一个平台的会话里找人，找不到 404（见 views.ts 的 personCard）。
 * 参数不对返回 400，会话不存在返回 404，都是 ErrorResponse
 */
export function apiRoutes({ views, events }: { views: Views; events: Events }) {
  const conversationId = z.object({ id: z.string().min(1).max(200) });
  const pageQuery = z.object({
    before: z.coerce.number().int().min(1).optional(),
    limit: z.coerce.number().int().min(1).max(maxMessages).default(defaultMessages),
  });
  const readBody = z.object({ seq: z.number().int().min(0) });
  // 文件存储的文件名：内容的哈希加类型表里的扩展名，规矩只在核心（fileTypeOfUrl），拼不出目录外的路径
  const fileName = z.object({
    name: z
      .string()
      .max(100)
      .refine((name) => fileTypeOfUrl(fileScheme + name) !== undefined, '不是文件存储的文件名'),
  });

  // 人的资料卡：平台里的 id；按用户名找时的用户名（英文字母、数字、下划线，开头可以带一个 @）
  const person = conversationId.extend({ personId: z.string().min(1).max(100) });
  const usernameQuery = z.object({
    username: z.string().regex(/^@?[A-Za-z0-9_]{1,64}$/, '不是用户名'),
  });

  const notFound = (c: Context) => c.json<ErrorResponse>({ error: '没有这个会话' }, 404);
  const cardOf = (c: Context, result: Awaited<ReturnType<Views['personCard']>>) =>
    'card' in result
      ? c.json<PersonCard>(result.card)
      : result.missing === 'conversation'
        ? notFound(c)
        : c.json<ErrorResponse>({ error: '没有这个人' }, 404);

  return new Hono()
    .get('/conversations', async (c) =>
      c.json<ConversationsResponse>({ conversations: await views.conversations() }),
    )
    .get('/conversations/:id', zValidator('param', conversationId, invalid), async (c) => {
      const detail = await views.conversation(c.req.valid('param').id);
      return detail ? c.json<ConversationResponse>(detail) : notFound(c);
    })
    .get(
      '/conversations/:id/messages',
      zValidator('param', conversationId, invalid),
      zValidator('query', pageQuery, invalid),
      async (c) => {
        const page = await views.messages(c.req.valid('param').id, c.req.valid('query'));
        return page ? c.json<MessagesResponse>(page) : notFound(c);
      },
    )
    .post(
      '/conversations/:id/read',
      zValidator('param', conversationId, invalid),
      zValidator('json', readBody, invalid),
      async (c) => {
        const row = await views.markRead(c.req.valid('param').id, c.req.valid('json').seq);
        if (!row) return notFound(c);
        events.broadcast('conversation', row);
        return c.json<ConversationRow>(row);
      },
    )
    .get('/today', async (c) => c.json<TodaySummary>(await views.today()))
    .get('/stats/history', async (c) => c.json<StatsHistory>(await views.statsHistory()))
    .get('/avatars', (c) => c.json<AvatarsResponse>(views.avatars()))
    .get('/telegram/users', async (c) =>
      c.json<TelegramUsersResponse>({ users: await views.telegramUsers() }),
    )
    .get('/telegram/groups', async (c) =>
      c.json<TelegramGroupsResponse>({ groups: await views.telegramGroups() }),
    )
    .get('/tasks', async (c) => c.json<TasksResponse>({ tasks: await views.tasks() }))
    .get('/files/:name', zValidator('param', fileName, invalid), (c) =>
      serveFile(c, views, c.req.valid('param').name),
    )
    .get('/images/:name', zValidator('param', fileName, invalid), async (c) => {
      const detail = await views.imageDetail(c.req.valid('param').name);
      return detail
        ? c.json<ImageDetail>(detail)
        : c.json<ErrorResponse>({ error: '没有这张图片' }, 404);
    })
    .get(
      '/conversations/:id/people',
      zValidator('param', conversationId, invalid),
      zValidator('query', usernameQuery, invalid),
      async (c) =>
        cardOf(
          c,
          await views.personCard(c.req.valid('param').id, {
            username: c.req.valid('query').username,
          }),
        ),
    )
    .get('/conversations/:id/people/:personId', zValidator('param', person, invalid), async (c) => {
      const { id, personId } = c.req.valid('param');
      return cardOf(c, await views.personCard(id, { id: personId }));
    })
    .get('/conversations/:id/card', zValidator('param', conversationId, invalid), async (c) => {
      const card = await views.groupCard(c.req.valid('param').id);
      return card ? c.json<GroupCard>(card) : c.json<ErrorResponse>({ error: '没有这个群' }, 404);
    });
}

/**
 * 取文件（ADR-0024）：文件存储的全部类型。响应头见 file-response.ts：类型（文本类带 charset，HTML 当纯文字）、
 * 内联还是附件、download 给的文件名，每个都带 nosniff 和 CSP 的 sandbox；按内容命名，长缓存。
 * 认单个范围的 Range（视频拖进度）：206 加 Content-Range，范围不成立 416，认不得的当作没有；都带
 * Accept-Ranges。边读边给（FileStore 的 stream），不把整个文件读进内存。HEAD 只回响应头、不打开文件
 */
async function serveFile(c: Context, views: Views, name: string): Promise<Response> {
  const file = await views.file(name);
  const missing = () => c.json<ErrorResponse>({ error: '没有这个文件' }, 404);
  if (!file) return missing();
  const common = { ...fileSafetyHeaders, 'Accept-Ranges': 'bytes' };
  const answer = parseRange(c.req.header('range'), file.size);
  if (answer.kind === 'unsatisfiable') {
    return c.body(null, 416, { ...common, 'Content-Range': `bytes */${file.size}` });
  }
  const range = answer.kind === 'partial' ? answer.range : undefined;
  const status = range ? 206 : 200;
  const headers = {
    ...common,
    ...contentHeaders(file.type, c.req.query('download')),
    // 按内容的哈希命名，内容不会变：浏览器长缓存；private，中间的缓存（代理、CDN）不留
    'Cache-Control': 'private, max-age=31536000, immutable',
    'Content-Length': String(range ? range.end - range.start + 1 : file.size),
    ...(range ? { 'Content-Range': `bytes ${range.start}-${range.end}/${file.size}` } : {}),
  };
  // HEAD 也走这里（Hono 拿 GET 的响应去掉正文）：不打开文件，免得没人读的流占着它
  if (c.req.method === 'HEAD') return c.body(null, status, headers);
  const body = await file.stream(range);
  if (!body) return missing();
  return c.body(body, status, headers);
}

/**
 * 任务的接口（挂在 /api 下，经过访问控制）：
 * - POST /tasks/:id/cancel  {} → CancelTaskResponse（取消后的那一行；task 事件由存储的通知推）
 * 没有这个任务 404，已经结束的 409，id 不是数字 400，都是 ErrorResponse
 */
export function taskRoutes({ tasks, views }: { tasks: Pick<TaskService, 'cancel'>; views: Views }) {
  const taskId = z.object({ id: z.coerce.number().int().min(1).max(Number.MAX_SAFE_INTEGER) });
  return new Hono().post('/tasks/:id/cancel', zValidator('param', taskId, invalid), async (c) => {
    const result = await tasks.cancel(c.req.valid('param').id);
    if (!result.ok) {
      return result.reason === 'missing'
        ? c.json<ErrorResponse>({ error: '没有这个任务' }, 404)
        : c.json<ErrorResponse>({ error: '任务已经结束了' }, 409);
    }
    const row = await views.task(result.task.id);
    return row
      ? c.json<CancelTaskResponse>(row)
      : c.json<ErrorResponse>({ error: '没有这个任务' }, 404);
  });
}

/**
 * worker 的接口（挂在 /api 下，经过访问控制），见 types.ts 的 WorkerDetail：
 * - GET  /workers/:ref           WorkerDetail
 * - POST /workers/:ref/stop  {} → WorkerRow（中止以后的那一行，同时推 worker 事件）
 * 编号的认法同工具里的（见核心的 parseRef）；认不出、没有的 404，中止时已经结束的 409，都是 ErrorResponse
 */
export function workerRoutes({ workers }: { workers: Pick<Workers['panel'], 'detail' | 'stop'> }) {
  const workerRef = z.object({ ref: z.string().min(1).max(100) });
  const missing = (c: Context) => c.json<ErrorResponse>({ error: '未找到此 worker' }, 404);
  return new Hono()
    .get('/workers/:ref', zValidator('param', workerRef, invalid), (c) => {
      const detail = workers.detail(c.req.valid('param').ref);
      return detail ? c.json<WorkerDetail>(detail) : missing(c);
    })
    .post('/workers/:ref/stop', zValidator('param', workerRef, invalid), (c) => {
      const result = workers.stop(c.req.valid('param').ref);
      if (result.ok) return c.json<WorkerRow>(result.row);
      return result.reason === 'missing'
        ? missing(c)
        : c.json<ErrorResponse>({ error: '此 worker 已结束' }, 409);
    });
}

/** 设置的接口要用的：读整份的内容、当前的设置（改它）、测试连接、核心服务是不是正在退出 */
export type SettingsApi = {
  /** GET 的内容（设置取当时的，白名单的名称、服务今天的请求数现取） */
  read: () => Promise<SettingsResponse>;
  /** 白名单里 id 的名称（PATCH 的返回带上；见 view.ts 的 telegramNames） */
  names: () => Promise<TelegramNames | undefined>;
  /** 插件的设置项的状态（插件安装时报的，ADR-0025、ADR-0030；PATCH 的返回带上） */
  statuses?: PluginStatuses;
  /**
   * 当前的设置：PATCH 改它，DELETE /settings/kept 删它留着的；改成以后 settings 事件由它的订阅者推。测试连接只看不存
   */
  current: Pick<
    Settings,
    'update' | 'preview' | 'items' | 'defaultOf' | 'pluginItems' | 'catalog' | 'forget'
  >;
  /** 插件、留着的设置（ADR-0030，见 pluginRows）：不给时 DELETE /settings/kept 回 404 */
  plugins?: () => PluginRows;
  /** 测试连接：拿这四样发一次最小的请求 */
  test: ConnectionTest;
  /** 测试凭据（ADR-0023）：不给时 POST /settings/probe 回 404 */
  probe?: Probe;
  /**
   * 检索历史消息：索引此刻的状态、向量服务的测试连接，测试连接通了以后叫后台的计算重来（tested）。不给时
   * GET /settings/history、POST /settings/history/test 回 404
   */
  history?: {
    status: () => HistoryStatusResponse;
    test: EmbeddingTest;
    tested: () => void;
  };
  /** 核心服务正在退出：PATCH、测试连接、测试凭据回 503 */
  closing: () => boolean;
};

/** 修改设置的请求体最多多少字节 */
export const maxSettingsBody = 64 * 1024;

const settingsBodyShape = '请求体有误，应为 { "values": { 名称: 值 } }';

const probeBodyShape = '请求体有误，应为 { "service" 或 "tool": 名称, "values": { 名称: 值 } }';

const keptBodyShape = '请求体有误，应为 { "block": 块名, "keys": [键名] }';

/**
 * 删留着的设置的请求体：block 不写或是字符串，keys 不写或是不空的字符串数组（去重）；不是这样时 undefined
 */
function keptTargetOf(
  body: Record<string, unknown>,
): { block?: string; keys?: string[] } | undefined {
  const { block, keys } = body;
  if (block !== undefined && typeof block !== 'string') return undefined;
  if (
    keys !== undefined &&
    (!Array.isArray(keys) || keys.length === 0 || keys.some((key) => typeof key !== 'string'))
  ) {
    return undefined;
  }
  return {
    ...(block === undefined ? {} : { block }),
    ...(keys === undefined ? {} : { keys: [...new Set(keys as string[])] }),
  };
}

/** 测试连接能送的四项 */
const connectionNames = [
  'LUOLI_BASE_URL',
  'LUOLI_API_KEY',
  'LUOLI_MODEL',
  'LUOLI_MODEL_HEADERS',
] as const;

/** 向量服务的测试连接能送的三项 */
const embeddingTestNames = [
  'LUOLI_EMBEDDING_BASE_URL',
  'LUOLI_EMBEDDING_MODEL',
  'LUOLI_EMBEDDING_API_KEY',
] as const;

/** 不过的项写成接口里的样子：代号、说法和代号带的数 */
function problemItems(problems: readonly UpdateProblem[]): SettingProblemItem[] {
  return problems.map(({ name, problem }): SettingProblemItem => {
    const { code, ...numbers } = problem;
    return { name, code, text: problemText(problem), ...numbers };
  });
}

/** 有几项不过（同一项有两个问题时算一项） */
function problemCount(problems: readonly SettingProblemItem[]): number {
  return new Set(problems.map((problem) => problem.name)).size;
}

/**
 * 设置的接口（挂在 /api 下，经过访问控制，ADR-0016）：
 * - GET   /settings  SettingsResponse（各项设置的值和来历、只读的启动项、工具、服务）
 * - PATCH /settings  SettingsPatchRequest → SettingsPatchResponse；出错是 SettingsPatchError，
 *   见 types.ts 的 SettingsPatchRequest。每次成功的修改记一行 settings.changed（改了的、恢复了的名字，
 *   不记值）；写设置文件失败记一行 settings.write_failed，要打开请求记录却打不开记一行
 *   settings.apply_failed（都是系统给的原因）
 * - POST  /settings/test  SettingsTestRequest → SettingsTestResponse（测试连接），见 types.ts。
 *   记一行 settings.test：通没通、用了多久、状态码或错误的类别；不记地址、模型、值
 * - POST  /settings/probe  SettingsProbeRequest → SettingsProbeResponse（测试凭据，ADR-0023），见 types.ts。
 *   测了的记一行 settings.probe：目标是服务还是工具、名字、通没通、用了多久、状态码或错误的类别；不记值
 * - DELETE /settings/kept  SettingsKeptDeleteRequest → SettingsKeptDeleteResponse（删留着的设置，ADR-0030），见
 *   types.ts。删成了记一行 settings.kept_removed：块名、删了的键名，不记值
 * - GET   /settings/history  HistoryStatusResponse（检索历史消息的索引此刻的状态），见 types.ts
 * - POST  /settings/history/test  EmbeddingTestRequest → EmbeddingTestResponse（向量服务的测试连接），见 types.ts。
 *   记一行 settings.embedding_test：通没通、用了多久、状态码或错误的类别，连不上时另记原始原因（会带主机和端口，
 *   抹掉密钥）；不记模型和送来的值
 */
export function settingsRoutes(
  { read, names, statuses, current, plugins, test, probe, history, closing }: SettingsApi,
  logger: Logger,
) {
  const isObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);
  /** 读请求体里的 values；不是 { values: { … } } 时为 undefined */
  const valuesOf = async (c: Context): Promise<Record<string, unknown> | undefined> => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return undefined;
    }
    const values = isObject(body) ? body.values : undefined;
    return isObject(values) ? values : undefined;
  };
  const tooLarge = limitBody(maxSettingsBody, () =>
    Response.json({ error: '请求体太大' } satisfies ErrorResponse, { status: 413 }),
  );
  const leaving = (c: Context) => c.json<ErrorResponse>({ error: '核心服务正在退出' }, 503);
  return new Hono()
    .get('/settings', async (c) => c.json<SettingsResponse>(await read()))
    .patch('/settings', tooLarge, async (c) => {
      if (closing()) return leaving(c);
      const values = await valuesOf(c);
      if (!values) return c.json<SettingsPatchError>({ error: settingsBodyShape }, 400);
      if (Object.keys(values).length === 0) {
        return c.json<SettingsPatchError>({ error: '未指定要修改的项' }, 400);
      }
      // 读请求体期间开始退出了：不再排进修改（退出时等排上的修改做完再关请求记录）
      if (closing()) return leaving(c);
      let result: UpdateResult;
      try {
        result = await current.update(values);
      } catch (error) {
        if (error instanceof SettingsWriteError) {
          logger.error({ error: error.message }, 'settings.write_failed');
          return c.json<SettingsPatchError>({ error: '设置未保存：设置文件写入失败' }, 500);
        }
        if (error instanceof SettingsApplyError) {
          logger.error({ error: error.message }, 'settings.apply_failed');
          return c.json<SettingsPatchError>({ error: `设置未保存：${error.reason}` }, 500);
        }
        throw error;
      }
      if (!result.ok) {
        const problems = problemItems(result.problems);
        return c.json<SettingsPatchError>(
          { error: `设置未保存：${problemCount(problems)} 项有误`, problems },
          400,
        );
      }
      if (result.change) {
        const { changed, restored } = result.change;
        logger.info({ changed, restored }, 'settings.changed');
      }
      return c.json<SettingsPatchResponse>({
        items: settingItems(current, await names(), statuses),
      });
    })
    .delete('/settings/kept', tooLarge, async (c) => {
      if (!plugins) return c.json<ErrorResponse>({ error: '未找到' }, 404);
      if (closing()) return leaving(c);
      let body: unknown;
      try {
        body = await c.req.json();
      } catch {
        body = undefined;
      }
      const target = isObject(body) ? keptTargetOf(body) : undefined;
      if (!target) return c.json<ErrorResponse>({ error: keptBodyShape }, 400);
      if (closing()) return leaving(c);
      // 只删列出来的那一处里列出来的键（表里有的、没在运行的插件要用的不在里面）
      const row = plugins().kept.find((entry) => entry.block === target.block);
      const keys = target.keys ?? row?.keys ?? [];
      if (!row || keys.length === 0 || keys.some((key) => !row.keys.includes(key))) {
        return c.json<ErrorResponse>({ error: '未找到这项保留的设置' }, 404);
      }
      let removed: boolean;
      try {
        removed = await current.forget({
          ...(target.block === undefined ? {} : { block: target.block }),
          keys,
        });
      } catch (error) {
        if (error instanceof SettingsWriteError) {
          logger.error({ error: error.message }, 'settings.write_failed');
          return c.json<ErrorResponse>({ error: '未删除：设置文件写入失败' }, 500);
        }
        throw error;
      }
      if (!removed) return c.json<ErrorResponse>({ error: '未找到这项保留的设置' }, 404);
      logger.info({ block: target.block, keys }, 'settings.kept_removed');
      return c.json<SettingsKeptDeleteResponse>({ kept: plugins().kept });
    })
    .post('/settings/test', tooLarge, async (c) => {
      if (closing()) return leaving(c);
      const values = await valuesOf(c);
      if (!values) return c.json<SettingsPatchError>({ error: settingsBodyShape }, 400);
      const checked = current.preview(values, connectionNames);
      if (!checked.ok) {
        const problems = problemItems(checked.problems);
        return c.json<SettingsPatchError>(
          { error: `未进行测试：${problemCount(problems)} 项有误`, problems },
          400,
        );
      }
      // 会话请求头照存着的开关（测试连接不收这一项）：开着时带一个现生成的 session id，附加请求头里同名的一行不发
      const sessionHeaders = sessionHeadersOf(checked.values);
      const result = await test({
        ...modelOptionsOf(checked.values),
        ...(checked.values.LUOLI_MODEL_HEADERS !== undefined
          ? { headersText: checked.values.LUOLI_MODEL_HEADERS }
          : {}),
        ...(sessionHeaders ? { requestHeaders: sessionHeaders(randomUUID()) } : {}),
        signal: c.req.raw.signal,
      });
      if (result.ok) {
        logger.info({ ok: true, durationMs: result.durationMs }, 'settings.test');
        return c.json<SettingsTestResponse>(result);
      }
      const { durationMs, error, statusCode, errorType } = result;
      logger.info({ ok: false, durationMs, statusCode, errorType }, 'settings.test');
      return c.json<SettingsTestResponse>({ ok: false, durationMs, error });
    })
    .post('/settings/probe', tooLarge, async (c) => {
      if (!probe) return c.json<ErrorResponse>({ error: '未找到' }, 404);
      if (closing()) return leaving(c);
      let body: unknown;
      try {
        body = await c.req.json();
      } catch {
        body = undefined;
      }
      const target = isObject(body) ? probeTargetOf(body) : undefined;
      const values = isObject(body) ? (body.values ?? {}) : undefined;
      if (!target || !isObject(values)) {
        return c.json<SettingsPatchError>({ error: probeBodyShape }, 400);
      }
      if (closing()) return leaving(c);
      const outcome = await probe({ target, values, signal: c.req.raw.signal });
      if (!outcome.ok) {
        const problems = problemItems(outcome.problems);
        return c.json<SettingsPatchError>(
          { error: `未进行测试：${problemCount(problems)} 项有误`, problems },
          400,
        );
      }
      const { result } = outcome;
      const logged = { target: target.kind, name: target.name, durationMs: result.durationMs };
      if (result.ok) {
        logger.info({ ...logged, ok: true }, 'settings.probe');
        return c.json<SettingsProbeResponse>({ ok: true, durationMs: result.durationMs });
      }
      const { error, statusCode, errorType } = result;
      logger.info({ ...logged, ok: false, statusCode, errorType }, 'settings.probe');
      return c.json<SettingsProbeResponse>({ ok: false, durationMs: result.durationMs, error });
    })
    .get('/settings/history', (c) => {
      if (!history) return c.json<ErrorResponse>({ error: '未找到' }, 404);
      return c.json<HistoryStatusResponse>(history.status());
    })
    .post('/settings/history/test', tooLarge, async (c) => {
      if (!history) return c.json<ErrorResponse>({ error: '未找到' }, 404);
      if (closing()) return leaving(c);
      const values = await valuesOf(c);
      if (!values) return c.json<SettingsPatchError>({ error: settingsBodyShape }, 400);
      const checked = current.preview(values, embeddingTestNames);
      const problems: UpdateProblem[] = checked.ok
        ? (['LUOLI_EMBEDDING_BASE_URL', 'LUOLI_EMBEDDING_MODEL'] as const)
            .filter((name) => checked.values[name] === undefined)
            .map((name) => ({ name, problem: { code: 'required' } }))
        : checked.problems.map((item) =>
            item.problem.code === 'not-testable'
              ? { ...item, problem: { code: 'not-testable', text: embeddingNotTestable } }
              : item,
          );
      if (!checked.ok || problems.length > 0) {
        const items = problemItems(problems);
        return c.json<SettingsPatchError>(
          { error: `未进行测试：${problemCount(items)} 项有误`, problems: items },
          400,
        );
      }
      const { values: merged } = checked;
      const result = await history.test({
        baseURL: merged.LUOLI_EMBEDDING_BASE_URL!,
        modelId: merged.LUOLI_EMBEDDING_MODEL!,
        ...(merged.LUOLI_EMBEDDING_API_KEY === undefined
          ? {}
          : { apiKey: merged.LUOLI_EMBEDDING_API_KEY }),
        signal: c.req.raw.signal,
      });
      if (result.ok) {
        logger.info({ ok: true, durationMs: result.durationMs }, 'settings.embedding_test');
        history.tested();
        return c.json<EmbeddingTestResponse>(result);
      }
      const { durationMs, error, statusCode, errorType, cause } = result;
      logger.info(
        { ok: false, durationMs, statusCode, errorType, ...(cause === undefined ? {} : { cause }) },
        'settings.embedding_test',
      );
      return c.json<EmbeddingTestResponse>({ ok: false, durationMs, error });
    });
}

/** 向量服务的测试连接送了别的项时的说法 */
const embeddingNotTestable = '测试连接仅可指定接口地址、模型、API key';

/** 测试凭据的目标：service、tool 给且只给一个，是字符串；不是时 undefined */
function probeTargetOf(body: Record<string, unknown>): ProbeTarget | undefined {
  const { service, tool } = body;
  if (service !== undefined && tool === undefined && typeof service === 'string') {
    return { kind: 'service', name: service };
  }
  if (tool !== undefined && service === undefined && typeof tool === 'string') {
    return { kind: 'tool', name: tool };
  }
  return undefined;
}

/** 参数校验失败：400，说明哪一项不对（只有参数名与原因，不回显值） */
export function invalid(
  result:
    | { success: true }
    | {
        success: false;
        error: { issues: ReadonlyArray<{ path: readonly PropertyKey[]; message: string }> };
      },
  c: Context,
) {
  if (result.success) return;
  const detail = result.error.issues
    .map((issue) => [issue.path.map(String).join('.'), issue.message].filter(Boolean).join(' '))
    .join('；');
  return c.json<ErrorResponse>({ error: `请求参数不对：${detail}` }, 400);
}

/** 提示词的接口要用的：读、存、恢复，推事件，核心服务是不是正在退出 */
export type PromptsApi = {
  store: PromptStore;
  /** 一次成功的保存、恢复以后：推 prompts 事件 */
  notify: (item: PromptItem) => void;
  /** 核心服务正在退出：保存、恢复回 503 */
  closing: () => boolean;
};

/** 保存提示词的请求体最多多少字节 */
export const maxPromptBody = 256 * 1024;

/**
 * 提示词的接口（挂在 /api 下，经过访问控制，ADR-0016）：
 * - GET  /prompts  PromptsResponse（三十二个提示词，人设在最前）；某一个读不了时 500
 * - PUT  /prompts/:id  PromptSaveRequest → PromptItem；出错是 PromptSaveError，见 types.ts 的 PromptSaveRequest。
 *   先看正在退出（503）、有没有这个 id（404），再看请求体（400）
 * - POST /prompts/:id/restore  {} → PromptItem
 * 每次成功（真的写了、删了）的保存、恢复推一个 prompts 事件，记一行 prompts.saved、prompts.restored（只有 id，
 * 不记内容）；写文件失败记一行 prompts.write_failed（id 和系统给的原因）
 */
export function promptRoutes({ store, notify, closing }: PromptsApi, logger: Logger) {
  const leaving = (c: Context) => c.json<ErrorResponse>({ error: '核心服务正在退出' }, 503);
  const missing = (c: Context) => c.json<ErrorResponse>({ error: '没有这个提示词' }, 404);
  const readFailed = (c: Context, error: unknown) => {
    if (!(error instanceof PromptReadError)) throw error;
    logger.error({ file: error.file, reason: error.reason }, 'prompts.read_failed');
    return c.json<ErrorResponse>({ error: error.message }, 500);
  };
  const writeFailed = (c: Context, id: string, error: unknown) => {
    if (!(error instanceof PromptWriteError)) return readFailed(c, error);
    logger.error({ id, error: error.message }, 'prompts.write_failed');
    return c.json<PromptSaveError>({ error: '提示词未保存：文件写入失败' }, 500);
  };
  return new Hono()
    .get('/prompts', async (c) => {
      try {
        return c.json<PromptsResponse>({ prompts: await store.list() });
      } catch (error) {
        return readFailed(c, error);
      }
    })
    .put(
      '/prompts/:id',
      limitBody(maxPromptBody, () =>
        Response.json({ error: '请求体太大' } satisfies ErrorResponse, { status: 413 }),
      ),
      async (c) => {
        if (closing()) return leaving(c);
        const id = c.req.param('id');
        // 没有这个 id 时先回 404，不看请求体
        if (!store.has(id)) return missing(c);
        let body: unknown;
        try {
          body = await c.req.json();
        } catch {
          body = undefined;
        }
        const text =
          typeof body === 'object' && body !== null && !Array.isArray(body)
            ? (body as { text?: unknown }).text
            : undefined;
        if (typeof text !== 'string') {
          return c.json<PromptSaveError>({ error: '请求体有误，应为 { "text": "内容" }' }, 400);
        }
        // 读请求体期间开始退出了：不再写
        if (closing()) return leaving(c);
        let result: Awaited<ReturnType<PromptStore['save']>>;
        try {
          result = await store.save(id, text);
        } catch (error) {
          return writeFailed(c, id, error);
        }
        if (!result) return missing(c);
        if (!result.ok) {
          return c.json<PromptSaveError>(
            { error: '提示词未保存：内容有误', problems: result.problems },
            400,
          );
        }
        if (result.changed) {
          logger.info({ id }, 'prompts.saved');
          notify(result.item);
        }
        return c.json<PromptItem>(result.item);
      },
    )
    .post('/prompts/:id/restore', async (c) => {
      if (closing()) return leaving(c);
      const id = c.req.param('id');
      let result: Awaited<ReturnType<PromptStore['restore']>>;
      try {
        result = await store.restore(id);
      } catch (error) {
        return writeFailed(c, id, error);
      }
      if (!result) return missing(c);
      if (!result.ok) {
        return c.json<ErrorResponse>({ error: '人设文件由 LUOLI_PROMPT 指定，无默认内容' }, 409);
      }
      if (result.changed) {
        logger.info({ id }, 'prompts.restored');
        notify(result.item);
      }
      return c.json<PromptItem>(result.item);
    });
}
