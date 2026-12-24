import { Hono, type MiddlewareHandler } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { FileStore, Logger } from '../core/index.js';
import { accessControl } from './access.js';
import { clientIp } from './auth/client-ip.js';
import type { AppEnv } from './auth/context.js';
import type { Auth } from './auth/service.js';
import {
  apiRoutes,
  chatRoutes,
  promptRoutes,
  settingsRoutes,
  taskRoutes,
  workerRoutes,
  type PromptsApi,
  type SettingsApi,
} from './api.js';
import type { Chats } from './chat.js';
import type { Events } from './events.js';
import { locationRoutes } from './location/api.js';
import type { LocationService } from './location/service.js';
import { logRoutes } from './logs/api.js';
import type { LogSource } from './logs/read.js';
import { memoryRoutes, type MemoriesApi } from './memories/api.js';
import { memorySharingRoutes } from './memories/sharing-api.js';
import { webPages } from './pages.js';
import type { PluginCommands } from './plugin-host/commands.js';
import { commandRoutes } from './plugin-host/routes.js';
import type { PublicUrl } from './public-url.js';
import { securityHeaders } from './security-headers.js';
import type { TaskService } from './tasks/service.js';
import type { Workers } from './worker/service.js';
import type { ErrorResponse, ServiceStatus } from './types.js';
import { uploadRoutes } from './upload.js';
import type { Views } from './views.js';

/**
 * 洛璃服务对外的 HTTP 接口（Hono）。按顺序：每个请求记一行日志（同时取来源 IP）；访问控制；登录（ADR-0034，
 * 除了查登录状态、用密码登录和页面文件都要登录）；接口；网页面板。
 * - /api/auth：查登录状态、登录、退出登录、改密码，见 auth/service.ts；
 * - GET /api/health：服务此刻的状态（JSON）；
 * - GET /api/events：SSE，见 events.ts；带 ?location=1 的是能报位置的手机；
 * - 会话、消息、已读、数据统计、文件：见 api.ts；
 * - 对话（发消息、重试、中止）：见 api.ts 的 chatRoutes；取消任务：taskRoutes；worker 的详情、中止：workerRoutes；上传图片：见 upload.ts；
 * - 设置：见 api.ts 的 settingsRoutes；提示词：promptRoutes；
 * - 记忆：见 memories/api.ts；合并记忆、撤销：见 memories/sharing-api.ts；
 * - 位置（安卓 app 用）：见 location/api.ts；
 * - 读日志：见 logs/api.ts；
 * - 插件的指令（CLI 用）：见 plugin-host/routes.ts；
 * - /api/ 下其余的路径：404 与 JSON；
 * - 其余 GET：网页面板的静态文件，不认识的路径回退到 index.html。
 */
export function createApp({
  port,
  publicUrl,
  auth,
  dist,
  events,
  views,
  status,
  logger,
  chats,
  tasks,
  workers,
  fileStore,
  settings,
  prompts,
  memories,
  location,
  logs,
  commands,
  chatHeartbeat,
}: {
  /** 监听的端口：访问控制按它核对 Host 与 Origin */
  port: number;
  /** 公网地址（LUOLI_PUBLIC_URL）：设了时访问控制另认它，经它来的请求按 https 处理（cookie 的名字、Secure） */
  publicUrl?: PublicUrl;
  /** 登录（ADR-0034） */
  auth: Auth;
  /** 构建好的网页面板所在的目录 */
  dist: string;
  events: Events;
  /** 会话、消息等数据 */
  views: Views;
  status: () => ServiceStatus;
  logger: Logger;
  /** 网页会话的对话；不给时没有对话接口（只测别的接口时） */
  chats?: Chats;
  /** 任务服务；不给时没有取消任务的接口 */
  tasks?: Pick<TaskService, 'cancel'>;
  /** 派出去的 worker；不给时没有它们的接口 */
  workers?: Workers['panel'];
  /** 上传的图片存在这里；不给时没有上传接口 */
  fileStore?: FileStore;
  /** 设置的接口（读、改、测试连接）；不给时没有 */
  settings?: SettingsApi;
  /** 提示词的接口（读、存、恢复）；不给时没有 */
  prompts?: PromptsApi;
  /** 记忆的接口（ADR-0019）；不给时没有 */
  memories?: MemoriesApi;
  /** 位置的接口（ADR-0041）和核心服务是不是正在退出；不给时没有 */
  location?: { service: LocationService; closing: () => boolean };
  /** 读日志的接口；不给时没有 */
  logs?: LogSource;
  /** 插件的指令（ADR-0030）和核心服务是不是正在退出；不给时没有指令的接口 */
  commands?: {
    commands: PluginCommands;
    closing: () => boolean;
    /** 会话所在的平台；没有这个会话时 undefined（指令的接口只收 CLI 的会话） */
    platformOf: (conversationId: string) => Promise<string | undefined>;
  };
  /** 对话的流里心跳的间隔（毫秒），默认 25 秒（测试里改短） */
  chatHeartbeat?: number;
}) {
  const app = new Hono<AppEnv>();
  // 最外面一层：访问控制、登录挡下来的，出错、404 的响应也带上
  app.use(securityHeaders);
  app.use(requestLog(logger));
  app.use(accessControl({ port, publicUrl, logger }));
  app.use(auth.guard);
  // 本进程里撤掉了登录（改密码、退出登录）：开着的 SSE 马上重查
  auth.onRevoked(() => events.recheck());

  app.route('/api', auth.routes);
  app.get('/api/health', (c) => c.json(status()));
  app.get('/api/events', (c) =>
    events.handle(c, auth.watchOf(c), { locates: c.req.query('location') === '1' }),
  );
  app.route('/api', apiRoutes({ views, events }));
  if (chats) app.route('/api', chatRoutes({ chats, heartbeat: chatHeartbeat }));
  if (tasks) app.route('/api', taskRoutes({ tasks, views }));
  if (workers) app.route('/api', workerRoutes({ workers }));
  if (fileStore) app.route('/api', uploadRoutes({ fileStore, logger }));
  if (settings) app.route('/api', settingsRoutes(settings, logger));
  if (prompts) app.route('/api', promptRoutes(prompts, logger));
  if (memories) {
    app.route('/api', memoryRoutes(memories));
    app.route('/api', memorySharingRoutes(memories));
  }
  if (location) app.route('/api', locationRoutes(location));
  if (logs) app.route('/api', logRoutes(logs));
  if (commands) app.route('/api', commandRoutes(commands));
  app.all('/api', (c) => c.json({ error: '没有这个接口' }, 404));
  app.all('/api/*', (c) => c.json({ error: '没有这个接口' }, 404));

  app.get('*', webPages(dist));

  app.notFound((c) => c.json({ error: '没有这个地址' }, 404));
  app.onError((error, c) => {
    // 请求本身不对（如请求体不是合法的 JSON）：照它的状态码返回，不算服务出错
    if (error instanceof HTTPException) {
      const message = /json/i.test(error.message)
        ? '请求参数不对：请求体不是合法的 JSON'
        : `请求不对（${error.status}）`;
      return c.json<ErrorResponse>({ error: message }, error.status);
    }
    logger.error(
      { method: c.req.method, path: c.req.path, error: `${error.name}: ${error.message}` },
      'web.error',
    );
    return c.json<ErrorResponse>({ error: '服务内部出错' }, 500);
  });
  return app;
}

/**
 * 每个请求记一行 web.request：方法、路径（不含查询参数）、状态码、耗时（毫秒，到响应头发出为止；
 * SSE 是连上的那一刻）、来源 IP（见 auth/client-ip.ts；后面几层从请求上取）。不记请求体与响应体。
 * 字段不叫 host：日志每行的 host 是模型服务的主机名。读日志成功的不记：面板开着日志时每 2 秒取一次，记了就是
 * 看日志自己产生日志
 */
function requestLog(logger: Logger): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const started = performance.now();
    const ip = clientIp(c);
    c.set('ip', ip);
    await next();
    if (c.req.method === 'GET' && c.req.path === '/api/logs' && c.res.status < 400) return;
    logger.info(
      {
        method: c.req.method,
        path: c.req.path,
        status: c.res.status,
        ms: Math.round(performance.now() - started),
        ip,
      },
      'web.request',
    );
  };
}
