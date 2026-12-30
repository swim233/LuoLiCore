import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Logger } from '../../core/index.js';
import { defaultUserAgents, FetchError, type Requester } from '../../net/index.js';
import { ServiceError } from './errors.js';
import type { InstalledService } from './install.js';
import { buildPath, pathParams } from './params.js';
import { createServiceRedactor, normalizeJson } from './redact.js';
import type { RequestCounts } from '../request-counts.js';

export { ServiceError, type ServiceErrorKind } from './errors.js';

// 服务层（ADR-0014）：洛璃的工具和监听的引擎都经过它调外部服务、读服务的文档。
// 只调此刻安装着的服务、声明了的接口，只发 GET，不跟随跳转；凭据只在这里贴上；每天的请求数有上限，
// 计数存在 feeds.db 里；交给调用方的文字和日志里抹掉凭据。安装着的服务运行中会变（ADR-0023，见 install）：
// 每次调用、检查、读文档都按那一刻的

/**
 * 调用一个接口的结果（2xx）：状态码与正文（解压、解码过，最多 1 MB）。正文是 JSON 时已经规整、
 * 用 2 个空格排版；凭据（含 JSON 转义的写法）都抹成了 `***`，可以直接交出去
 */
export type ServiceResponse = {
  status: number;
  body: string;
  /** Content-Type 的类型部分，如 `application/json`；没写时为 undefined */
  mimeType: string | undefined;
  /** 正文超过上限，只读了前面一段 */
  truncated: boolean;
};

/** 装上的服务里给工具、监听看的部分 */
export type ServiceInfo = {
  name: string;
  title: string;
  summary: string;
  endpoints: Array<{ id: string; title: string; pathParams: string[]; query: string[] }>;
  /** 最短多久查一次（秒），监听的间隔不能比它短：设置里的监听最短间隔（ADR-0023） */
  minIntervalSeconds: number;
  /** 每天最多发多少次请求（一次性的查询和监听合在一起算）：设置里的每日请求上限 */
  maxRequestsPerDay: number;
};

/**
 * 最短间隔写成分钟：秒数向上取整，至少 1 分钟。校验监听的 interval_minutes、文档里告诉她的最短间隔、检查服务的
 * 声明都按它算
 */
export const minIntervalMinutes = (seconds: number) => Math.max(1, Math.ceil(seconds / 60));

export type ServiceLayer = {
  /** 此刻安装着的服务，按插件名的先后（安装着的服务变了以后是新的一份） */
  readonly services: readonly ServiceInfo[];
  /**
   * 换成这一组安装着的服务（ADR-0023：运行中安装、卸下，凭据、护栏换了）。之后的调用、检查、读文档都照它；
   * 已经在路上的请求照它开始时的那个服务做完
   */
  install(services: readonly InstalledService[]): void;
  /**
   * 调一个接口：params 里路径参数、查询参数都写在一起，值只收字符串、有限的数字、布尔值。
   * 2xx 时返回结果，其余都抛 ServiceError；服务层以外的错（feeds.db 出错、程序的毛病）原样抛出
   */
  call(
    service: string,
    endpoint: string,
    params?: unknown,
    options?: { signal?: AbortSignal },
  ): Promise<ServiceResponse>;
  /**
   * 只检查、不发请求（也不算次数）：服务装没装、有没有这个接口、参数过不过得了 call 的检查。
   * 不过时抛 ServiceError（unknown、params），说明和 call 的相同
   */
  check(service: string, endpoint: string, params?: unknown): void;
  /**
   * 测试凭据（ADR-0023）：用临时准备的这个服务（不是安装着的那一个）调一个接口，和 call 走同一条路：参数检查、
   * 认证、安全请求、不跟随跳转、时限、计入这个服务当天的请求数（到了上限不发）、抹凭据。2xx 时返回结果，
   * 出错时同 call
   */
  probe(
    service: InstalledService,
    endpoint: string,
    params?: unknown,
    options?: { signal?: AbortSignal },
  ): Promise<ServiceResponse>;
  /**
   * 读文档：不给 section 时是总说明（overview.md），给了是那个接口的一节（<接口 id>.md）。
   * 每次都重新读文件；读不到时抛 ServiceError
   */
  readDoc(service: string, section?: string): Promise<string>;
  /** 这个服务今天（服务器的时区）已经发了多少次请求（没安装的服务也照记下的算）；今天还没发过的是 0 */
  requestsToday(service: string): number;
};

/** 一次调用最长多久（毫秒），到读完正文为止 */
const serviceTimeoutMs = 20_000;
/** 正文最多读多少字节 */
const serviceMaxBytes = 1024 * 1024;
/** 出错时带上正文的前多少个字符（服务说的原因） */
const reasonChars = 500;

export function createServiceLayer({
  services: initial = [],
  feeds,
  requester,
  logger,
  secrets = () => [],
  now = () => new Date(),
  timeoutMs = serviceTimeoutMs,
  maxBytes = serviceMaxBytes,
}: {
  /** 一开始安装着的服务（之后经 install 换） */
  services?: readonly InstalledService[];
  /** 记每天的请求数 */
  feeds: RequestCounts;
  /** 防内网的安全请求（src/net/）。由调用方建、调用方关 */
  requester: Requester;
  logger: Logger;
  /**
   * 另外要抹掉的（ADR-0023）：这次运行里见过的凭据的值、由凭据算出的主机名（换掉的旧值也在里面）。每次调用时取
   */
  secrets?: () => readonly string[];
  /** 当前时间：算「今天」、交给认证；测试里换成假的 */
  now?: () => Date;
  timeoutMs?: number;
  maxBytes?: number;
}): ServiceLayer {
  let byName = new Map<string, InstalledService>();
  let infos: readonly ServiceInfo[] = [];
  const names = () => list([...byName.keys()]);

  function install(services: readonly InstalledService[]): void {
    byName = new Map(services.map((service) => [service.definition.name, service]));
    infos = services.map(infoOf);
  }
  install(initial);

  function find(name: string): InstalledService {
    const service = byName.get(name);
    if (!service)
      throw new ServiceError('unknown', `服务不存在：${name}（可用的服务：${names()}）`);
    return service;
  }

  function endpointOf(service: InstalledService, id: string) {
    const endpoint = service.definition.endpoints.find((candidate) => candidate.id === id);
    if (!endpoint) {
      const ids = list(service.definition.endpoints.map((candidate) => candidate.id));
      throw new ServiceError(
        'unknown',
        `服务 ${service.definition.name} 没有接口 ${id}（可用的接口：${ids}）`,
      );
    }
    return endpoint;
  }

  /**
   * 发一次请求（call 和 probe 共用这一条路）：resolve 给出这一次用的服务（安装着的那一个，或者测试凭据时临时准备
   * 的那一个）。日志记一行 service.call，测试凭据的那种带 probe
   */
  async function send(
    name: string,
    resolve: () => InstalledService,
    endpointId: string,
    params: unknown,
    signal: AbortSignal | undefined,
    probe: boolean,
  ): Promise<ServiceResponse> {
    const started = performance.now();
    const at = now();
    const day = localDay(at);
    let known = false;
    let knownEndpoint = false;
    let requests: number | undefined;
    // 日志：状态码或错误的类别、正文长度；不记参数、地址、正文。服务名、接口是模型给的字，
    // 认得出时才记。服务层以外的错另记抹过凭据的原文
    let outcome: Record<string, unknown> = {};
    // 失败记警告；被调用方中止的不算失败，和核心里 tool.end 的规矩一样
    let level: 'info' | 'warn' = 'info';
    let redact = (text: string) => text;
    try {
      const service = resolve();
      known = true;
      const endpoint = endpointOf(service, endpointId);
      knownEndpoint = true;
      const path = buildPath(endpoint, params);

      // 认证的请求头只在这里算、只贴在发往这个服务的请求上
      let authHeaders: Readonly<Record<string, string>>;
      try {
        authHeaders = service.sign?.({ now: at }) ?? {};
      } catch {
        throw new ServiceError('auth', `服务 ${name} 认证出错，请求未发出`);
      }
      // 要抹的：环境变量的值、算出来的主机名、贴上去的请求头的值，以及值里按空格切开的各段
      // （第一段是 Bearer 这样的认证方式，不算）。短的由抹的那一步去掉
      redact = createServiceRedactor([
        ...service.secrets,
        ...secrets(),
        ...Object.values(authHeaders).flatMap((value) => [
          value,
          ...value.trim().split(/\s+/).slice(1),
        ]),
      ]);

      requests = feeds.reserveRequest(name, day, service.maxRequestsPerDay);
      if (requests === undefined) {
        throw new ServiceError(
          'quota',
          `今日额度已用完（服务 ${name} 每天最多 ${service.maxRequestsPerDay} 次请求），请明天再试`,
        );
      }

      const response = await requester.get(`${service.baseUrl}${path}`, {
        userAgent: defaultUserAgents[1],
        headers: { accept: 'application/json, */*;q=0.8', ...authHeaders },
        signal,
        timeoutMs,
        followRedirects: false,
      });
      const { text, truncated } = await response.text({ maxBytes });
      outcome = { status: response.status, bodyLength: text.length };
      // 先规整 JSON（凭据的转义写法都还原成原文）、再抹凭据、最后截短，顺序不能反
      if (response.status < 200 || response.status > 299) {
        const reason = redact(normalizeJson(text.trim())).slice(0, reasonChars);
        const redirect =
          response.status >= 300 && response.status < 400 ? '（要求跳转，未跟随）' : '';
        throw new ServiceError(
          'status',
          `服务 ${name} 返回 HTTP ${response.status}${redirect}${reason ? `：${reason}` : ''}`,
          response.status,
        );
      }
      const body = redact(normalizeJson(text, 2));
      return { status: response.status, body, mimeType: response.mimeType, truncated };
    } catch (error) {
      // 只换服务层自己的错和安全请求的错；别的（feeds.db 出错、程序的毛病）原样抛出，不说成网络错误
      if (!(error instanceof ServiceError) && !(error instanceof FetchError)) {
        // 走工具时核心的日志只记错误的类名，原文在这里记
        outcome = { error: 'internal', reason: redact(String(error)) };
        level = 'warn';
        throw error;
      }
      const failure =
        error instanceof ServiceError ? error : fromFetchError(error, name, timeoutMs, redact);
      if (failure.kind !== 'status') outcome = { error: failure.kind };
      if (failure.kind !== 'aborted') level = 'warn';
      throw failure;
    } finally {
      logger[level](
        {
          ...(known ? { service: name } : {}),
          ...(probe ? { probe: true } : {}),
          ...(knownEndpoint ? { endpoint: endpointId } : {}),
          ...outcome,
          durationMs: Math.round(performance.now() - started),
          requestsToday: known ? (requests ?? feeds.requestsOn(name, day)) : undefined,
        },
        'service.call',
      );
    }
  }

  return {
    get services() {
      return infos;
    },
    install,

    check(name, endpointId, params = {}) {
      buildPath(endpointOf(find(name), endpointId), params);
    },

    call: (name, endpointId, params = {}, { signal } = {}) =>
      send(name, () => find(name), endpointId, params, signal, false),

    probe: (service, endpointId, params = {}, { signal } = {}) =>
      send(service.definition.name, () => service, endpointId, params, signal, true),

    async readDoc(name, section) {
      const service = find(name);
      if (section !== undefined && !service.definition.endpoints.some(({ id }) => id === section)) {
        const ids = list(service.definition.endpoints.map(({ id }) => id));
        throw new ServiceError(
          'unknown',
          `服务 ${name} 的文档没有此章节：${section}（可用的章节：${ids}）`,
        );
      }
      const file = section === undefined ? 'overview.md' : `${section}.md`;
      try {
        return await readFile(join(service.docsDir, file), 'utf8');
      } catch (error) {
        logger.error(
          { service: name, file, code: (error as NodeJS.ErrnoException).code },
          'service.docs_failed',
        );
        throw new ServiceError('docs', `服务 ${name} 的文档读取失败：${file}`);
      }
    },

    requestsToday(name) {
      return feeds.requestsOn(name, localDay(now()));
    },
  };
}

/** 安装着的一个服务里给工具、监听看的部分 */
function infoOf(service: InstalledService): ServiceInfo {
  return serviceInfoOf(service.definition, service);
}

/** 一个服务的声明加上护栏，写成给工具、监听看的样子（没安装的服务也能这样写，界面摘要用） */
export function serviceInfoOf(
  definition: InstalledService['definition'],
  {
    maxRequestsPerDay,
    minIntervalSeconds,
  }: Pick<ServiceInfo, 'maxRequestsPerDay' | 'minIntervalSeconds'>,
): ServiceInfo {
  return {
    name: definition.name,
    title: definition.title,
    summary: definition.summary,
    endpoints: definition.endpoints.map(({ id, title, path, query }) => ({
      id,
      title,
      pathParams: pathParams(path) ?? [],
      query: [...query],
    })),
    minIntervalSeconds,
    maxRequestsPerDay,
  };
}

/** 安全请求的错误换成服务层的类别；说明抹掉凭据（网络错误的原文里可能有主机名） */
function fromFetchError(
  error: FetchError,
  name: string,
  timeoutMs: number,
  redact: (text: string) => string,
): ServiceError {
  switch (error.kind) {
    case 'timeout':
      return new ServiceError('timeout', `服务 ${name} 超过 ${timeoutMs / 1000} 秒未响应`);
    case 'aborted':
      return new ServiceError('aborted', `对服务 ${name} 的调用已中止`);
    default:
      return new ServiceError('network', `服务 ${name} 请求出错：${redact(error.message)}`);
  }
}

/** 服务器时区的日期，YYYY-MM-DD */
export function localDay(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

const list = (items: readonly string[]) => (items.length > 0 ? items.join('、') : '没有');
