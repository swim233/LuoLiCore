import { ToolError, type Logger } from '../../core/index.js';
import type { PluginDeclaration, ToolProbe } from '../plugin-host/declaration.js';
import type { Env } from '../../shared/config.js';
import { CredentialError, pluginCredentials, type CredentialSecrets } from '../credentials.js';
import type { PluginToolExtras } from '../plugin-tools.js';
import { prepareService } from '../services/install.js';
import { ServiceError, type ServiceLayer } from '../services/layer.js';
import { createServiceRedactor } from '../services/redact.js';
import { serviceLimitsFrom } from './plugin-settings.js';
import type { Settings, UpdateProblem } from './settings.js';

// 测试凭据（ADR-0023）：填完一个服务（或一个要凭据的工具）的凭据，用当前填的值真的请求一次，告诉人通不通、
// 用了多久。不保存，不改安装情况。做法照模型的测试连接（connection.ts）

/** 测试凭据最长等多久 */
const probeMs = 30_000;

/** 不通时那句话最多多少个字符（工具自己说的原因） */
const reasonChars = 200;

/** 测什么：一个服务，或者一个要凭据的插件工具 */
export type ProbeTarget = { kind: 'service' | 'tool'; name: string };

/**
 * 测试的结果。不通时 error 是给人看的一句话（抹掉凭据，不带地址和正文）；statusCode、errorType 只记日志，
 * 不交给面板
 */
export type ProbeResult =
  | { ok: true; durationMs: number }
  | { ok: false; durationMs: number; error: string; statusCode?: number; errorType: string };

/** 测之前没过的（照改设置的规矩、凭据不齐、检查不过）不测，给出原因；过了的给出测试的结果 */
export type ProbeOutcome =
  { ok: false; problems: UpdateProblem[] } | { ok: true; result: ProbeResult };

export type Probe = (request: {
  target: ProbeTarget;
  /** 送来的凭据：写法同改设置的接口，只收属于这个目标的凭据；没送的用当前的值 */
  values: Readonly<Record<string, unknown>>;
  /** 客户端断开时中止 */
  signal: AbortSignal;
}) => Promise<ProbeOutcome>;

/**
 * 测试凭据。先照改设置的规矩校验送来的项（只收这个目标的凭据，别的是 not-testable），叠到当前的设置上；
 * 合起来的凭据不齐时每项一个 required；再照「一个服务的凭据一起检查」的那一套检查（地址、认证、由文件给出的
 * 凭据），不过是 config，记在说得出的那一项凭据上，说不出时记在送来的第一项上（都没送时记在目标上）。
 * 都过了再测：服务照这份凭据临时准备一个（不是安装着的那一个），经服务层的同一条路请求声明的接口（计入当天的
 * 请求数，到了上限不发）；工具调它声明的 run（带上插件的设置项此刻的值和每天的计数口子）。最长 timeoutMs，
 * 客户端断开就中止。
 * 抹凭据：送来的密钥（连同由文件读来的密钥）先记进全局要抹的清单（日志、出错文字用的那一份），再用；不是密钥的
 * （主机名、各种 ID）和由它们算出的主机名只在这一次测试交出去的文字里抹，不永久记着（测试不保存，可以换着值试）。
 * 不保存任何东西，不改安装情况
 */
export function createProbe({
  plugins,
  tools,
  settings,
  env,
  layer,
  secrets,
  logger,
  extras,
  timeoutMs = probeMs,
}: {
  plugins: readonly PluginDeclaration[];
  /** 全部可能出现的工具的名字（认得的工具） */
  tools: readonly string[];
  settings: Pick<Settings, 'preview' | 'pluginValue' | 'catalog'>;
  /** 启动时的环境变量（能由文件给出的凭据的 fileEnv 只认它） */
  env: Env;
  /** 服务层：服务的测试经它发请求 */
  layer: Pick<ServiceLayer, 'probe'>;
  /** 这次运行里见过的凭据的值 */
  secrets: Pick<CredentialSecrets, 'add' | 'list'>;
  /** 交给工具的 run */
  logger: Logger;
  /** 插件的工具的设置项和每天的计数（见 plugin-tools.ts）；不给时 run 拿到的设置项是空的、没有计数 */
  extras?: Pick<PluginToolExtras, 'settingsOf' | 'quotaOf'>;
  /** 测试里改短 */
  timeoutMs?: number;
}): Probe {
  const declared = plugins.flatMap((plugin) => plugin.services);
  const pluginTools = plugins.flatMap((plugin) => plugin.tools);
  const probes = new Map<string, ToolProbe>(
    plugins.flatMap((plugin) => plugin.probes.map((probe) => [probe.tool, probe] as const)),
  );
  const known = new Set(tools);
  const limits = serviceLimitsFrom(settings);

  /**
   * 测一次：最长 timeoutMs，客户端断开就中止；attempt 不理会中止信号时也不多等。不通时写成一句话；local 是
   * 这一次测试自己要抹的（只有工具的 ToolError 用得上，服务层抛的都是固定的几句）
   */
  async function timed(
    signal: AbortSignal,
    attempt: (signal: AbortSignal) => Promise<unknown>,
    local: readonly string[] = [],
  ): Promise<ProbeResult> {
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), timeoutMs);
    const combined = AbortSignal.any([signal, timeout.signal]);
    let stop = () => {};
    const stopped = new Promise<never>((_resolve, reject) => {
      const onAbort = () => reject(new Error('aborted'));
      if (combined.aborted) onAbort();
      combined.addEventListener('abort', onAbort, { once: true });
      stop = () => combined.removeEventListener('abort', onAbort);
    });
    // 没人等它时的拒绝不算未处理
    stopped.catch(() => {});
    const started = performance.now();
    const elapsed = () => Math.round(performance.now() - started);
    try {
      await Promise.race([attempt(combined), stopped]);
      return { ok: true, durationMs: elapsed() };
    } catch (error) {
      const durationMs = elapsed();
      if (signal.aborted) return { ok: false, durationMs, error: '已中止', errorType: 'aborted' };
      if (timeout.signal.aborted) {
        return { ok: false, durationMs, error: '请求超时', errorType: 'timeout' };
      }
      return { ok: false, durationMs, ...describe(error, local) };
    } finally {
      clearTimeout(timer);
      stop();
    }
  }

  /** 不通的原因写成一句话；local 是这一次测试自己要抹的（不是密钥的凭据） */
  function describe(
    error: unknown,
    local: readonly string[],
  ): { error: string; statusCode?: number; errorType: string } {
    if (error instanceof ServiceError) {
      switch (error.kind) {
        case 'status':
          return {
            error: `请求失败（${error.status}）`,
            statusCode: error.status,
            errorType: 'status',
          };
        case 'network':
          return { error: '网络错误', errorType: 'network' };
        case 'timeout':
          return { error: '请求超时', errorType: 'timeout' };
        case 'quota':
          return { error: '今日额度已用完', errorType: 'quota' };
        default:
          return { error: '测试失败', errorType: error.kind };
      }
    }
    if (error instanceof ToolError) {
      const redact = createServiceRedactor([...secrets.list(), ...local]);
      const line = redact(error.message).replace(/\s+/g, ' ').trim();
      const chars = [...line];
      const brief =
        chars.length <= reasonChars ? line : `${chars.slice(0, reasonChars - 1).join('')}…`;
      return { error: brief || '测试失败', errorType: 'tool' };
    }
    return { error: '测试失败', errorType: 'error' };
  }

  return async ({ target, values, signal }) => {
    const problemOn = (problem: UpdateProblem['problem']): ProbeOutcome => ({
      ok: false,
      problems: [{ name: target.name, problem }],
    });
    const service =
      target.kind === 'service' ? declared.find(({ name }) => name === target.name) : undefined;
    const tool =
      target.kind === 'tool' ? pluginTools.find(({ name }) => name === target.name) : undefined;
    const toolProbe = tool && probes.get(tool.name);
    if (target.kind === 'service') {
      if (!service) return problemOn({ code: 'unknown', text: '没有此服务' });
      if (!service.probe) return problemOn({ code: 'not-testable', text: '此服务未声明测试方法' });
    } else {
      if (!tool && !known.has(target.name))
        return problemOn({ code: 'unknown', text: '没有此工具' });
      if (!tool || !toolProbe) {
        return problemOn({ code: 'not-testable', text: '此工具未声明测试方法' });
      }
    }
    const allowed = (service ?? tool)!.env;
    const notOwn = service ? '不是此服务的凭据' : '不是此工具的凭据';
    const isSecret = (name: string) => settings.catalog.pluginOf(name)?.kind === 'secret';
    // 这一次测试自己要抹的：不是密钥的凭据的值、由凭据算出的主机名
    const local: string[] = [];
    const remember = (name: string, value: unknown) => {
      if (!allowed.includes(name) || typeof value !== 'string' || !value) return;
      if (isSecret(name)) secrets.add(value);
      else local.push(value);
    };

    // 送来的密钥先记进要抹的清单
    for (const [name, value] of Object.entries(values)) remember(name, value);
    const preview = settings.preview(values, allowed);
    if (!preview.ok) {
      return {
        ok: false,
        problems: preview.problems.map((entry) =>
          entry.problem.code === 'not-testable'
            ? { name: entry.name, problem: { code: 'not-testable', text: notOwn } }
            : entry,
        ),
      };
    }
    // 规整过的值（多行的换行）也记
    for (const item of preview.plugin) remember(item.name, item.value);

    const credentials = pluginCredentials({
      items: () => preview.plugin,
      catalog: settings.catalog,
      env,
    });
    const missing = allowed.filter((name) => !credentials.has(name));
    if (missing.length > 0) {
      return {
        ok: false,
        problems: missing.map((name) => ({ name, problem: { code: 'required' } })),
      };
    }
    const sent = Object.keys(values).find((name) => allowed.includes(name));
    const where = (variable: string | undefined) =>
      variable !== undefined && allowed.includes(variable) ? variable : (sent ?? target.name);

    if (service) {
      // 配置有误时的话由 prepareService 照这个服务自己的凭据抹（local 里的都在其中）；全局的清单照安装时的做法也给
      const prepared = prepareService(service, credentials, limits(service), secrets.list());
      // 上面刚照同一份凭据查过缺不缺：走不到，留着给类型收窄
      if (prepared.kind === 'missing') {
        return {
          ok: false,
          problems: prepared.missing.map((name) => ({ name, problem: { code: 'required' } })),
        };
      }
      if (prepared.kind === 'invalid') {
        return {
          ok: false,
          problems: prepared.problems.map(({ text, variable }) => ({
            name: where(variable),
            problem: { code: 'config', text },
          })),
        };
      }
      // 由文件读来的密钥记进全局的清单；由凭据算出的主机名只在这一次抹（服务层照这个临时的服务自己的凭据抹，
      // 出错时的话是固定的几句，不用另给 local）
      for (const [name, value] of Object.entries(prepared.service.env)) remember(name, value);
      const probe = service.probe!;
      return {
        ok: true,
        result: await timed(signal, (combined) =>
          layer.probe(prepared.service, probe.endpoint, probe.params ?? {}, { signal: combined }),
        ),
      };
    }

    const toolEnv: Record<string, string> = {};
    const problems: UpdateProblem[] = [];
    for (const name of allowed) {
      try {
        toolEnv[name] = credentials.read(name) ?? '';
      } catch (error) {
        if (!(error instanceof CredentialError)) throw error;
        problems.push({
          name: where(error.variable),
          problem: { code: 'config', text: error.message },
        });
      }
    }
    if (problems.length > 0) return { ok: false, problems };
    for (const [name, value] of Object.entries(toolEnv)) remember(name, value);
    const quota = extras?.quotaOf(tool!.name);
    return {
      ok: true,
      result: await timed(
        signal,
        async (combined) =>
          toolProbe!.run({
            env: { ...toolEnv },
            signal: combined,
            logger,
            settings: extras?.settingsOf(tool!.name) ?? {},
            ...(quota ? { quota } : {}),
          }),
        local,
      ),
    };
  };
}
