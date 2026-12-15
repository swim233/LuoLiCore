import { statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Logger } from '../../core/index.js';
import { ServiceConfigError, type ServiceDefinition, type ServiceEnv } from '../../plugin-api.js';
import { CredentialError, type CredentialSource } from '../credentials.js';
import { maxRequestsRange, minIntervalRange } from '../settings/plugin-settings.js';
import { ServiceError } from './errors.js';
import { buildPath, pathParams } from './params.js';
import { createServiceRedactor } from './redact.js';

export { pathParams } from './params.js';

// 服务（ADR-0014）：启动时检查插件声明的服务，按凭据装上。检查声明不看凭据，有误时把问题列全；
// 缺凭据的服务不装、提示一行；装上的服务再检查配置（地址、认证），有误时不装、提示一行（ADR-0030）。
// 凭据取合并以后的设置（ADR-0023，见 credentials.ts）；每天的上限、监听的最短间隔取服务的两项设置

/** 一个服务的护栏：每天最多发多少次请求、监听最短多久执行一次（秒） */
export type ServiceLimits = {
  readonly maxRequestsPerDay: number;
  readonly minIntervalSeconds: number;
};

/** 声明里写的护栏（没有设置时，如测试里直接装服务） */
export const declaredLimits = ({ limits }: ServiceDefinition): ServiceLimits => ({
  maxRequestsPerDay: limits.maxRequestsPerDay,
  minIntervalSeconds: limits.minIntervalSeconds,
});

/** 装上的一个服务：声明，加上它的凭据的值、算好的地址、认证、护栏、文档目录 */
export type InstalledService = {
  readonly definition: ServiceDefinition;
  /** 声明里 env 列出的凭据的值（由文件给出的是文件的内容） */
  readonly env: ServiceEnv;
  /** 地址，结尾没有 /；接口的路径接在后面 */
  readonly baseUrl: string;
  /** 每次请求前调用，返回要贴的请求头；没有认证时为 undefined */
  readonly sign?: (request: { now: Date }) => Readonly<Record<string, string>>;
  readonly maxRequestsPerDay: number;
  /** 监听最短多久执行一次（秒） */
  readonly minIntervalSeconds: number;
  readonly docsDir: string;
  /**
   * 交给调用方之前要抹掉的：凭据的值、由凭据算出来的地址的主机名
   * （太短的由抹的那一步去掉，见 createServiceRedactor）
   */
  readonly secrets: readonly string[];
};

/** 缺凭据没装上的一个服务：服务名与缺的凭据名 */
export type SkippedService = { readonly name: string; readonly missing: readonly string[] };

/** 声明有误（名字不合规、重名、接口 id 重复、路径写法不对、缺文档……）。信息里列出每个服务与它的问题 */
export class ServiceDefinitionError extends Error {
  constructor(readonly problems: Array<{ service: string; problems: string[] }>) {
    const list = problems.map(
      (entry) => `${entry.service || '（空）'}（${entry.problems.join('，')}）`,
    );
    super(`服务定义有误：${list.join('；')}`);
    this.name = 'ServiceDefinitionError';
  }
}

// 服务名、接口 id：同工具名
const nameRule = /^[a-z][a-z0-9_]*$/;
// 参数名（路径参数、查询参数）：字母开头，字母、数字、下划线
const paramRule = /^[A-Za-z][A-Za-z0-9_]*$/;
// 请求头的名字（HTTP 的 token）
const headerRule = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/;
const envRule = /^[A-Za-z_][A-Za-z0-9_]*$/;

const positiveInteger = (value: unknown) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

/** 检查全部服务的声明（不看凭据），有误时抛 ServiceDefinitionError，一次把问题列全 */
export function checkServices(definitions: readonly ServiceDefinition[]): void {
  // 按名字归并问题，按第一次出现的顺序列出
  const problems = new Map<string, string[]>();
  const report = (name: string, problem: string) => {
    const list = problems.get(name) ?? [];
    if (!list.includes(problem)) list.push(problem);
    problems.set(name, list);
  };
  const counts = new Map<string, number>();
  for (const { name } of definitions) counts.set(name, (counts.get(name) ?? 0) + 1);

  for (const definition of definitions) {
    const { name, title, summary, env, baseUrl, auth, endpoints, limits, docs } = definition;
    const problem = (text: string) => report(name, text);
    if (!nameRule.test(name)) problem('名字只能用小写字母、数字和下划线，以字母开头');
    if (counts.get(name)! > 1) problem('重名');
    if (typeof title !== 'string' || !title.trim()) problem('没有名称');
    if (typeof summary !== 'string' || !summary.trim()) problem('没有简介');

    for (const variable of env) {
      if (!envRule.test(variable)) problem(`凭据名 ${variable} 不合规`);
    }
    if (new Set(env).size !== env.length) problem('凭据重复');

    if (typeof baseUrl === 'string') {
      const reason = urlProblem(baseUrl);
      if (reason) problem(`地址${reason}`);
    } else if (typeof baseUrl !== 'function') {
      problem('地址只能是字符串或函数');
    }

    if (auth?.type === 'header') {
      if (!headerRule.test(auth.header)) problem(`认证的请求头名 ${auth.header} 不合规`);
      if (!env.includes(auth.env)) problem(`认证用的凭据 ${auth.env} 不在 env 里`);
      if (auth.prefix !== undefined && typeof auth.prefix !== 'string') {
        problem('认证的前缀只能是字符串');
      }
    } else if (auth?.type === 'custom') {
      if (typeof auth.setup !== 'function') problem('自己写的认证要给 setup 函数');
    } else if (auth !== undefined) {
      problem('认证只能是 header 或 custom');
    }

    if (endpoints.length === 0) problem('没有接口');
    const ids = new Map<string, number>();
    for (const { id } of endpoints) ids.set(id, (ids.get(id) ?? 0) + 1);
    for (const { id, title: endpointTitle, path, query } of endpoints) {
      if (!nameRule.test(id))
        problem(`接口 id ${id || '（空）'} 只能用小写字母、数字和下划线，以字母开头`);
      if (ids.get(id)! > 1) problem(`接口 id ${id} 重复`);
      if (typeof endpointTitle !== 'string' || !endpointTitle.trim()) {
        problem(`接口 ${id} 没有名称`);
      }
      const params = pathParams(path);
      if (!params) {
        problem(`接口 ${id} 的路径 ${path} 写法不对（以 / 开头，路径参数单独占一段，写成 {名字}）`);
      } else if (new Set(params).size !== params.length) {
        problem(`接口 ${id} 的路径参数重复`);
      }
      for (const name of query) {
        if (!paramRule.test(name)) problem(`接口 ${id} 的查询参数名 ${name} 不合规`);
        if (params?.includes(name)) problem(`接口 ${id} 的查询参数 ${name} 和路径参数重名`);
      }
      if (new Set(query).size !== query.length) problem(`接口 ${id} 的查询参数重复`);
    }

    // 测试凭据用的接口和参数（ADR-0023）：接口要是放行的，参数要过这个接口的参数检查
    if (definition.probe !== undefined) {
      const { endpoint: probeEndpoint, params: probeParams = {} } = definition.probe;
      const target = endpoints.find(({ id }) => id === probeEndpoint);
      if (!target) {
        problem(`测试用的接口 ${String(probeEndpoint) || '（空）'} 不在放行的接口里`);
      } else if (pathParams(target.path)) {
        try {
          buildPath(target, probeParams);
        } catch (error) {
          if (!(error instanceof ServiceError)) throw error;
          problem(`测试用的参数有误：${error.message}`);
        }
      }
    }

    // 两项都是设置的默认值（ADR-0023）：最短间隔换成分钟、向上取整以后，和每天的上限一样要在设置的范围里
    if (!positiveInteger(limits.minIntervalSeconds)) {
      problem('最短间隔要是正整数（秒）');
    } else if (Math.ceil(limits.minIntervalSeconds / 60) > minIntervalRange.max) {
      problem(`最短间隔不可超过 ${minIntervalRange.max} 分钟`);
    }
    if (!positiveInteger(limits.maxRequestsPerDay)) {
      problem('每天的上限要是正整数');
    } else if (limits.maxRequestsPerDay > maxRequestsRange.max) {
      problem(`每天的上限不可超过 ${maxRequestsRange.max}`);
    }

    const dir = docsDir(docs);
    if (dir === undefined) {
      problem('文档目录要是 file: 的 URL');
    } else {
      const files = new Set([
        'overview.md',
        ...endpoints.filter(({ id }) => nameRule.test(id)).map(({ id }) => `${id}.md`),
      ]);
      const missing = [...files].filter((file) => !isFile(join(dir, file)));
      if (missing.length > 0) problem(`缺文档 ${missing.join('、')}`);
    }
  }
  if (problems.size > 0) {
    throw new ServiceDefinitionError(
      [...problems].map(([service, list]) => ({ service, problems: list })),
    );
  }
}

/** 一个服务的配置检查没过的一条：给人看的一句（不带凭据的值、路径），说得出是哪个凭据时带上它的名字 */
export type ServiceProblem = { readonly text: string; readonly variable?: string };

/**
 * 照凭据准备一个服务（启动时、运行中安装、保存凭据前的检查都用它，ADR-0023）：缺凭据时给出缺的名字；凭据齐了
 * 就取凭据（由文件给出的这时才读）、检查配置（地址、认证），没过时给出每一条问题（已经抹掉这个服务的凭据，
 * 也照 extraSecrets 抹）；都过了给出装好的服务（护栏照 limits）。不记日志、不提示
 */
export function prepareService(
  definition: ServiceDefinition,
  credentials: CredentialSource,
  limits: ServiceLimits,
  extraSecrets: readonly string[] = [],
):
  | { kind: 'installed'; service: InstalledService }
  | { kind: 'missing'; missing: string[] }
  | { kind: 'invalid'; problems: ServiceProblem[] } {
  const missing = definition.env.filter((name) => !credentials.has(name));
  if (missing.length > 0) return { kind: 'missing', missing };
  // 取凭据：由文件给出的这时才读，读不了算配置有误
  const values: Record<string, string> = {};
  const unreadable: ServiceProblem[] = [];
  for (const name of definition.env) {
    try {
      values[name] = credentials.read(name) ?? '';
    } catch (error) {
      if (!(error instanceof CredentialError)) throw error;
      unreadable.push({ text: error.message, variable: error.variable });
    }
  }
  if (unreadable.length > 0) return { kind: 'invalid', problems: unreadable };
  const configured = configure(definition, values, limits);
  if (configured.ok) return { kind: 'installed', service: configured.service };
  const redact = createServiceRedactor([...Object.values(values), ...extraSecrets]);
  return {
    kind: 'invalid',
    problems: configured.problems.map((problem) => ({ ...problem, text: redact(problem.text) })),
  };
}

/**
 * 启动时装上服务：先检查声明（有误时返回错误信息，服务打到 stderr 后退出）；开关关着的不装（ADR-0023，停用），
 * 各提示一行、记一条 info services.skipped（服务名与 reason: disabled）；缺凭据的不装，各提示一行、
 * 记一条 warn services.skipped（只有服务名与缺的凭据名）；凭据齐了的再检查配置（见 prepareService），有误时
 * 这个服务不装（ADR-0030，用户定的：不再整个启动报错退出），提示一行（说清哪一项，不带凭据的值、文件的路径）、
 * 记一条 error services.config_failed，记进 failures（服务名 → 原因；之后重建时同一个原因不再说）；最后记一条
 * info services.installed。每天的上限、监听的最短间隔照 limits（核心服务给的是两项设置的值；不给时用声明里的），
 * 开关照 enabled（不给时都开着）。返回装上的服务，和缺凭据、停用的（服务名与缺的凭据名，按声明的先后；停用的
 * missing 是空的）
 */
export function installServices(
  definitions: readonly ServiceDefinition[],
  credentials: CredentialSource,
  {
    logger,
    report,
    limits = declaredLimits,
    enabled = () => true,
    failures = new Map<string, string>(),
  }: {
    logger: Logger;
    report: (line: string) => void;
    limits?: (definition: ServiceDefinition) => ServiceLimits;
    enabled?: (definition: ServiceDefinition) => boolean;
    /** 配置有误、提示过的服务和原因（见 serviceFailed） */
    failures?: Map<string, string>;
  },
):
  | { ok: true; services: InstalledService[]; skipped: SkippedService[] }
  | { ok: false; error: string } {
  try {
    checkServices(definitions);
  } catch (error) {
    if (error instanceof ServiceDefinitionError) return { ok: false, error: error.message };
    throw error;
  }

  const services: InstalledService[] = [];
  const skipped: SkippedService[] = [];
  for (const definition of definitions) {
    if (!enabled(definition)) {
      failures.delete(definition.name);
      report(`服务 ${definition.name} 已停用`);
      logger.info({ service: definition.name, reason: 'disabled' }, 'services.skipped');
      skipped.push({ name: definition.name, missing: [] });
      continue;
    }
    const prepared = prepareService(definition, credentials, limits(definition));
    if (prepared.kind !== 'invalid') failures.delete(definition.name);
    if (prepared.kind === 'missing') {
      const { missing } = prepared;
      report(`服务 ${definition.name} 未安装：缺少凭据 ${missing.join('、')}`);
      logger.warn({ service: definition.name, missing }, 'services.skipped');
      skipped.push({ name: definition.name, missing });
    } else if (prepared.kind === 'invalid') {
      serviceFailed(definition.name, prepared.problems, { logger, report, failures });
    } else {
      services.push(prepared.service);
    }
  }
  logger.info(
    { services: services.map((service) => service.definition.name) },
    'services.installed',
  );
  return { ok: true, services, skipped };
}

/**
 * 凭据齐了、配置有误的服务（不装）：提示一行「服务 {名字} 安装失败：{原因}」（几处问题用「；」连起来），记一条
 * error services.config_failed。failures 记着提示过的服务和原因：同一个服务同一个原因只说一次（插件运行中装卸、
 * 工具箱重建时不重复说）；装上了、不再是配置有误时由调用方拿掉
 */
export function serviceFailed(
  name: string,
  problems: readonly ServiceProblem[],
  {
    logger,
    report,
    failures,
  }: { logger: Logger; report: (line: string) => void; failures: Map<string, string> },
): void {
  const reason = problems.map(({ text }) => text).join('；');
  if (failures.get(name) === reason) return;
  failures.set(name, reason);
  report(`服务 ${name} 安装失败：${reason}`);
  logger.error({ service: name, problems: problems.length }, 'services.config_failed');
}

function configure(
  definition: ServiceDefinition,
  values: ServiceEnv,
  limits: ServiceLimits,
): { ok: true; service: InstalledService } | { ok: false; problems: ServiceProblem[] } {
  const problems: ServiceProblem[] = [];
  const failed = (error: unknown, fallback: string) =>
    problems.push(
      error instanceof ServiceConfigError
        ? {
            text: error.message,
            ...(error.variable !== undefined ? { variable: error.variable } : {}),
          }
        : { text: fallback },
    );

  let baseUrl: string | undefined;
  try {
    const raw =
      typeof definition.baseUrl === 'function' ? definition.baseUrl(values) : definition.baseUrl;
    const reason = urlProblem(raw);
    if (reason) problems.push({ text: `地址${reason}` });
    else baseUrl = raw.replace(/\/+$/, '');
  } catch (error) {
    failed(error, '地址算不出来');
  }

  let sign: InstalledService['sign'];
  const { auth } = definition;
  if (auth?.type === 'header') {
    const value = `${auth.prefix ?? ''}${values[auth.env]!}`;
    sign = () => ({ [auth.header]: value });
  } else if (auth?.type === 'custom') {
    try {
      sign = auth.setup(values);
    } catch (error) {
      failed(error, '认证的配置检查出错');
    }
  }

  if (problems.length > 0 || baseUrl === undefined) return { ok: false, problems };
  // 由凭据算出来的地址（如和风天气每个账号的主机名）也算凭据的一部分
  const { hostname, host } = new URL(baseUrl);
  const hosts = typeof definition.baseUrl === 'function' ? [host, hostname] : [];
  return {
    ok: true,
    service: {
      definition,
      env: values,
      baseUrl,
      sign,
      maxRequestsPerDay: limits.maxRequestsPerDay,
      minIntervalSeconds: limits.minIntervalSeconds,
      docsDir: docsDir(definition.docs)!,
      secrets: [...Object.values(values), ...hosts],
    },
  };
}

/** 地址的毛病（「不是合法的网址」等）；没有毛病时为 undefined。说明里不带地址本身 */
function urlProblem(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return '不是字符串';
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return '不是合法的网址';
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return '只能是 http 或 https';
  if (url.search || url.hash || raw.includes('?') || raw.includes('#')) {
    return '不能带查询串或 #';
  }
  if (url.username || url.password) return '不能带用户名和密码';
  return undefined;
}

function docsDir(docs: unknown): string | undefined {
  if (!(docs instanceof URL) || docs.protocol !== 'file:') return undefined;
  return fileURLToPath(docs);
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}
