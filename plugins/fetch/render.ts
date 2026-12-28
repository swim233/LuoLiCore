import { spawn, type ChildProcess } from 'node:child_process';
import type { Duplex, Readable, Writable } from 'node:stream';
import { accessSync, constants, lstatSync, readlinkSync, realpathSync, statSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';
import { FetchError } from '@luoli/plugin-api';
import { seccompProgramFor } from './seccomp.js';

// 浏览器渲染（ADR-0025）：用本机的 obscura 打开网页、执行页面的脚本，取渲染后的 HTML。每次起一个
// `obscura fetch` 进程，关在 bwrap 里（系统目录只读、自己的临时目录、看不到家目录、清掉环境变量），装上 seccomp
// 规则挡住再建用户命名空间（ADR-0034，见 seccomp.ts；只有 x86_64、ARM64 有规则，别的架构上不渲染）。沙箱有自己的
// 网络，经 slirp4netns 出网：连不到主机的回环地址（核心服务的端口）和主机的抽象 Unix 套接字。
// 插件第一次安装时（模块里只查一次，ADR-0030）在 PATH 里找 obscura、bwrap、slirp4netns，把整条路跑一遍（bwrap
// 起沙箱、slirp4netns 接上网络、沙箱里跑 `obscura --version`），能用才渲染。进程的运行方式（Sandbox）能替换：测试里不经 bwrap 和
// slirp4netns，直接运行假的程序

/** 渲染出来的页面 */
export type RenderedPage = {
  /** 跳转后的网址（页面里的 location.href；页面的脚本能改它，用的地方要再核对） */
  url: string;
  /** document.title；空的时没有 */
  title?: string;
  /** 渲染后的整页 HTML（documentElement.outerHTML），最多 maxHtmlChars 个字符 */
  html: string;
  /** HTML 超过上限被截短 */
  truncated: boolean;
};

/**
 * 渲染失败的类别（记日志用，不给模型看）：unavailable 不可用（开关关着、启动时没找到程序，或者进程起不来、
 * 沙箱的网络没接上）；timeout 到了时限；error obscura 出错（非 0 退出、导航失败）；output 输出不对（不是预期的
 * JSON、太大）
 */
export type RenderFailure = 'unavailable' | 'timeout' | 'error' | 'output';

export type RenderOutcome =
  { ok: true; page: RenderedPage; ms: number } | { ok: false; failure: RenderFailure; ms: number };

export type Renderer = {
  /**
   * 渲染一个网址。失败都在结果里；只有中止信号触发时抛错（FetchError，kind 是 aborted，和请求器的一样往上传），
   * 这时进程已经杀掉。limitMs 给了时，这一次最多用这么久（比渲染器自己的上限短时照它）
   */
  render(url: string, signal: AbortSignal, limitMs?: number): Promise<RenderOutcome>;
};

/**
 * 怎么运行 obscura：给 obscura 的参数，得出怎么起进程（Launch）。正式的是关进 bwrap、经 slirp4netns 出网
 * （bwrapSandbox）；测试里换成直接运行假的程序
 */
export type Sandbox = (obscuraArgs: readonly string[]) => Launch;

/**
 * 起一个进程：程序和参数。给了 network 时，这个进程（沙箱）自己没有网络，起好以后由另一个程序（helper，正式的是
 * slirp4netns）给它接上，再放它往下走。约定的文件描述符：
 * - 沙箱：3 号写出一段 JSON，带 child-pid（bwrap 的 --info-fd 3）；4 号读到一个字节才往下走（--block-fd 4）；
 *   5 号读 data（--ro-bind-data 5 …），读完关上。3 号写在前、5 号读在后，中间沙箱配好自己的回环网卡：关上 5 号
 *   就是「回环配好了」，这时才起 helper（为什么要等，见 runProcess 里起 helper 的地方）
 * - helper：3 号在网络准备好时写一个字节（slirp4netns 的 --ready-fd 3）；4 号被关上时退出（--exit-fd 4，
 *   核心服务被 kill -9 时它也跟着退出）
 * 给了 seccomp 时（和 network 无关），这个进程从 6 号读到它（bwrap 的 --seccomp 6）
 */
export type Launch = {
  file: string;
  args: string[];
  /** 编好的 seccomp 规则（见 seccomp.ts），从 6 号文件描述符给 */
  seccomp?: Uint8Array;
  network?: {
    /** 沙箱从 5 号读的内容（正式的是 /etc/resolv.conf 的） */
    data: string;
    /** 给沙箱接网络的程序；childPid 是沙箱里第一个进程在核心服务这边的 pid */
    helper: (childPid: number) => { file: string; args: string[] };
  };
};

/** 渲染一次最多多久（含换一种等法再试） */
const defaultRenderTimeoutMs = 35_000;
/** 渲染出来的 HTML 最多取这么多字符，超出的截掉（页面里截） */
const defaultMaxHtmlChars = 5 * 1024 * 1024;
/**
 * 读 obscura 的输出最多读这么多字节，超出就杀掉进程、算输出不对。HTML 在页面里已经截到 5M 个字符，
 * 写成 JSON（UTF-8，转义）以后一般不超过 3 倍；留足余量，只为不让内存被吃满
 */
const defaultMaxOutputBytes = 32 * 1024 * 1024;

// 等法（实测定的，见 .handoff/obscura/step-2/dev-report.md 的「补充：第二次的等法」）：先等网络完全静下来
// （networkidle0），能等到异步加载的内容（hn.algolia.com 的搜索结果）；一直在轮询、开着长连接的页面永远静不下来，
// 到第一次的导航时限以出错结束，这时在剩下的时间里换成 load（load 事件以后 obscura 自适应地等页面安静，最多
// 5 秒）再渲染一次，不把整页丢掉。开着好几个长连接的页面（东方财富的行情页）networkidle2 也等不到，所以第二次用 load
const firstWait = 'networkidle0';
const secondWait = 'load';
/** 第一次的导航时限（秒，obscura 的 --timeout） */
const defaultFirstNavSeconds = 12;
/**
 * 第一次给进程的时间在导航时限之外只多留这么多，到了就杀掉（第一次最多 13 秒）。等到 networkidle0 的页面已经安静，
 * obscura 很快就出结果；等不到的，obscura 自己常常过了导航时限还不退（实测 --timeout 5 时 10 秒才退），不能等它，
 * 第二次的 load 还要时间（东方财富的行情页 load 要 12 到 16 秒）
 */
const firstAfterNavMs = 1_000;
/**
 * 第二次的导航时限是剩下的时间减去这么多（load 以后自适应的等待到导航时限为止，obscura 大约晚 1 秒出结果）；
 * 进程到总的时限才杀
 */
const secondAfterNavMs = 1_500;
/** 剩下的时间不到这么多就不再换等法 */
const minSecondMs = 4_000;

/** 取结果的脚本：一次取回跳转后的网址、标题、整页 HTML（超出上限的截掉，不切开代理对） */
function evalScript(maxHtmlChars: number): string {
  return `(() => {
  const max = ${maxHtmlChars};
  let html = document.documentElement ? document.documentElement.outerHTML : '';
  const truncated = html.length > max;
  if (truncated) {
    html = html.slice(0, max);
    const last = html.charCodeAt(html.length - 1);
    if (last >= 0xd800 && last <= 0xdbff) html = html.slice(0, -1);
  }
  return JSON.stringify({ url: String(location.href), title: String(document.title || ''), html, truncated });
})()`;
}

/**
 * 造一个渲染器。一次渲染起一个 obscura 进程（同时几个不限）：先用 networkidle0 等，失败了（出错、超时）在剩下的
 * 时间里换 load 再来一次；总共不超过 timeoutMs。带 --stealth，不给 --obey-robots、
 * --allow-private-network（obscura 自己拦内网地址）
 */
export function createRenderer({
  sandbox,
  timeoutMs = defaultRenderTimeoutMs,
  maxHtmlChars = defaultMaxHtmlChars,
  maxOutputBytes = defaultMaxOutputBytes,
  firstNavSeconds = defaultFirstNavSeconds,
}: {
  sandbox: Sandbox;
  timeoutMs?: number;
  maxHtmlChars?: number;
  maxOutputBytes?: number;
  /** 第一次的导航时限（秒），默认 12；测试里改短 */
  firstNavSeconds?: number;
}): Renderer {
  const script = evalScript(maxHtmlChars);
  const args = (url: string, waitUntil: string, navSeconds: number) => [
    'fetch',
    '--stealth',
    '-q',
    '--wait-until',
    waitUntil,
    '--timeout',
    String(navSeconds),
    '-e',
    script,
    '--',
    url,
  ];
  return {
    async render(url, signal, limitMs) {
      const started = Date.now();
      const total = Math.min(timeoutMs, limitMs ?? timeoutMs);
      const deadline = started + total;
      const elapsed = () => Date.now() - started;
      const attempt = (waitUntil: string, navSeconds: number, limitMs: number) =>
        runProcess(sandbox(args(url, waitUntil, navSeconds)), {
          signal,
          timeoutMs: limitMs,
          maxOutputBytes,
        });

      const firstNav = Math.min(firstNavSeconds, Math.max(1, Math.floor(total / 1000) - 1));
      let result = await attempt(
        firstWait,
        firstNav,
        Math.min(total, firstNav * 1000 + firstAfterNavMs),
      );
      // 出错、超时才换等法；起不来、输出不对的再来一次也一样
      const remaining = deadline - Date.now();
      const retry = (result.kind === 'exited' && result.code !== 0) || result.kind === 'timeout';
      if (retry && remaining >= minSecondMs) {
        const navSeconds = Math.max(1, Math.floor((remaining - secondAfterNavMs) / 1000));
        result = await attempt(secondWait, navSeconds, remaining);
      }
      const failed = (failure: RenderFailure): RenderOutcome => ({
        ok: false,
        failure,
        ms: elapsed(),
      });
      switch (result.kind) {
        case 'spawn-failed':
          return failed('unavailable');
        case 'timeout':
          return failed('timeout');
        case 'too-large':
          return failed('output');
        case 'exited': {
          // obscura 自己的硬时限到了以 124 退出
          if (result.code === 124) return failed('timeout');
          if (result.code !== 0) return failed('error');
          const page = parseOutput(result.stdout);
          return page ? { ok: true, page, ms: elapsed() } : failed('output');
        }
        // 沙箱的网络没接上：和起不来一样，不再来一次
        case 'network-failed':
          return failed('unavailable');
      }
    },
  };
}

/** 解析取结果的脚本的输出；不是预期的样子时 undefined */
function parseOutput(stdout: Buffer): RenderedPage | undefined {
  let value: unknown;
  try {
    value = JSON.parse(stdout.toString('utf8'));
  } catch {
    return undefined;
  }
  if (typeof value !== 'object' || value === null) return undefined;
  const { url, title, html, truncated } = value as Record<string, unknown>;
  if (typeof url !== 'string' || url === '' || typeof html !== 'string') return undefined;
  if (title !== undefined && typeof title !== 'string') return undefined;
  if (typeof truncated !== 'boolean') return undefined;
  return { url, ...(title ? { title } : {}), html, truncated };
}

/**
 * 进程的结果：退出了（带标准输出）、到了时限被杀、输出超过上限被杀、起不来、沙箱的网络没接上（沙箱报了 child-pid、
 * 还没放行的时候，它自己退出了，helper 起不来、没准备好就退出，或者到了时限）
 */
export type RunResult =
  | { kind: 'exited'; code: number | null; stdout: Buffer }
  | { kind: 'timeout' }
  | { kind: 'too-large' }
  | { kind: 'spawn-failed' }
  | { kind: 'network-failed' };

// 杀掉以后最多等这么久等进程退出、输出关上；超过就不等了（照常返回）
const killWaitMs = 2_000;

/**
 * 起一个进程，收它的标准输出（stderr 不收：可能带网址），到时限、输出超过上限、中止信号触发时杀掉。
 * 进程自成一个进程组（detached），杀的是整个组；bwrap 的 --die-with-parent 让沙箱里的进程跟着 bwrap 一起死。
 * 给了 network 时照 Launch 里的约定先接网络（helper 同样自成一组），进程结束（正常、出错、被杀）以后 helper 也杀掉。
 * 杀掉以后等它们真的退出再返回。中止时抛 FetchError（aborted）
 */
export function runProcess(
  command: Launch,
  {
    signal,
    timeoutMs,
    maxOutputBytes,
  }: { signal: AbortSignal; timeoutMs: number; maxOutputBytes: number },
): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(aborted(signal));
      return;
    }
    const { network, seccomp } = command;
    const stdio: Array<'ignore' | 'pipe'> = ['ignore', 'pipe', 'ignore'];
    if (network || seccomp) {
      const forNetwork = network ? 'pipe' : 'ignore';
      stdio.push(forNetwork, forNetwork, forNetwork);
    }
    if (seccomp) stdio.push('pipe');
    const child = spawn(command.file, command.args, { stdio, detached: true });
    // 沙箱写 child-pid 的、等放行的、读 data 的（没有 network 时都没有）、读 seccomp 规则的。读 data 的两头都能收发：
    // 沙箱那一头关上时，这一头读到尽头
    const info = child.stdio[3] as Readable | null | undefined;
    const block = child.stdio[4] as Writable | null | undefined;
    const data = (child.stdio as unknown[])[5] as Duplex | null | undefined;
    const filter = (child.stdio as unknown[])[6] as Writable | null | undefined;
    let helper: ChildProcess | undefined;
    let helperClosed = false;
    // starting：等沙箱报 child-pid；network：等沙箱配好回环网卡、helper 接好网络；running：沙箱放行以后
    let phase: 'starting' | 'network' | 'running' = network ? 'starting' : 'running';
    const chunks: Buffer[] = [];
    let size = 0;
    // 杀进程的原因；没杀时是 undefined
    let killed: 'timeout' | 'too-large' | 'aborted' | 'network-failed' | undefined;
    let settling = false;
    let settled = false;
    let fallback: NodeJS.Timeout | undefined;

    // 对方先关了、先死了时写、读会出错：只等进程的结果，这些错误不管
    for (const stream of [info, block, data, filter]) stream?.on('error', () => {});
    if (filter && seccomp) filter.end(seccomp);

    const finish = (outcome: RunResult | Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(fallback);
      signal.removeEventListener('abort', onAbort);
      for (const stream of [info, block, data, filter]) stream?.destroy();
      if (outcome instanceof Error) reject(outcome);
      else resolve(outcome);
    };
    /** 杀掉 helper，等它退出（最多 killWaitMs） */
    const stopHelper = () =>
      new Promise<void>((done) => {
        // 没起、起不来（没有 pid）、已经退出了的不用等
        if (!helper || helper.pid === undefined || helperClosed) {
          done();
          return;
        }
        helper.once('close', () => done());
        killGroup(helper);
        setTimeout(done, killWaitMs).unref();
      });
    const settle = (code: number | null) => {
      if (settling) return;
      settling = true;
      void stopHelper().then(() => {
        if (killed === 'aborted') finish(aborted(signal));
        else if (killed) finish({ kind: killed });
        else if (phase === 'network') finish({ kind: 'network-failed' });
        else finish({ kind: 'exited', code, stdout: Buffer.concat(chunks) });
      });
    };
    const kill = (reason: NonNullable<typeof killed>) => {
      if (killed || settled) return;
      killed = reason;
      killGroup(child);
      if (helper && !helperClosed) killGroup(helper);
      fallback = setTimeout(() => settle(null), killWaitMs);
    };

    // 到时限时还在等网络：算网络没接上
    const timer = setTimeout(
      () => kill(phase === 'network' ? 'network-failed' : 'timeout'),
      Math.max(0, timeoutMs),
    );
    const onAbort = () => kill('aborted');
    signal.addEventListener('abort', onAbort, { once: true });

    child.stdout!.on('data', (chunk: Buffer) => {
      if (killed) return;
      size += chunk.length;
      if (size > maxOutputBytes) {
        kill('too-large');
        return;
      }
      chunks.push(chunk);
    });
    child.on('error', () => {
      // 起不来（没有这个程序、没有执行权限）：不会再有 close 以外的事件
      if (!killed) finish({ kind: 'spawn-failed' });
    });
    child.on('close', (code) => settle(code));

    if (!network) return;
    let text = '';
    let childPid: number | undefined;
    let loopbackReady = false;
    info!.on('data', (chunk: Buffer) => {
      if (phase !== 'starting' || killed) return;
      text += chunk.toString('utf8');
      childPid = childPidOf(text);
      if (childPid === undefined) return;
      phase = 'network';
      startHelper();
    });
    data!.on('end', () => {
      loopbackReady = true;
      startHelper();
    });
    data!.resume();
    data!.end(network.data);

    /**
     * 起 helper：拿到 child-pid、沙箱也读完并关上 5 号才起，两件事谁先到都行，各叫一次，后到的那次起。
     * 不等 5 号的话，两边会抢着给沙箱的回环网卡配 127.0.0.1：bwrap 报了 child-pid 才去配；slirp4netns 一进来就打开这张
     * 网卡，内核随即自动配上。slirp4netns 抢先时，bwrap 看到地址已经有了就出错退出，沙箱起不来。bwrap 配完网卡没有
     * 别的信号，但它配完才布置文件，读 5 号是其中一步，读完马上关上，所以关上就说明已经配好
     */
    const startHelper = () => {
      if (childPid === undefined || !loopbackReady || killed) return;
      const { file, args } = network.helper(childPid);
      const started = spawn(file, args, {
        stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'],
        detached: true,
      });
      helper = started;
      const ready = started.stdio[3] as Readable;
      const exit = started.stdio[4] as Writable;
      for (const stream of [ready, exit]) stream.on('error', () => {});
      started.on('error', () => {
        // helper 起不来
        if (phase === 'network') kill('network-failed');
      });
      started.on('close', () => {
        helperClosed = true;
        ready.destroy();
        exit.destroy();
        // 没准备好就退出了
        if (phase === 'network') kill('network-failed');
      });
      ready.once('data', () => {
        if (phase !== 'network' || killed) return;
        phase = 'running';
        // 放行：沙箱往下走，运行 obscura
        block!.end('1');
      });
    };
  });
}

/** 沙箱写出的 JSON 里的 child-pid；还没写完、不是这个样子时 undefined */
function childPidOf(text: string): number | undefined {
  try {
    const pid = (JSON.parse(text) as Record<string, unknown>)['child-pid'];
    return typeof pid === 'number' && Number.isSafeInteger(pid) && pid > 0 ? pid : undefined;
  } catch {
    return undefined;
  }
}

/** 杀掉一个进程所在的整个进程组（SIGKILL）；组已经没了时只杀它自己 */
function killGroup(child: ChildProcess): void {
  try {
    // 负的 pid：整个进程组
    process.kill(-child.pid!, 'SIGKILL');
  } catch {
    child.kill('SIGKILL');
  }
}

function aborted(signal: AbortSignal): FetchError {
  return new FetchError('aborted', '请求已中止', { cause: signal.reason });
}

/** 启动时查不到的原因（照这个先后查） */
export type UnavailableReason =
  | 'unsupported-arch'
  | 'no-obscura'
  | 'no-bwrap'
  | 'no-slirp4netns'
  | 'cannot-network'
  | 'cannot-run';

/**
 * 面板上「浏览器渲染」开关下面的状态、启动时提示里的原因（.grill/obscura/final.md 的原文；slirp4netns 的两句见
 * .handoff/obscura/step-2/spec-b.md；架构那一句在 .grill/phase-9/final.md）
 */
const unavailableTexts: Record<UnavailableReason, string> = {
  'unsupported-arch': '沙箱仅支持 x86_64 和 ARM64',
  'no-obscura': '未找到 obscura',
  'no-bwrap': '未找到 bwrap',
  'no-slirp4netns': '未找到 slirp4netns',
  'cannot-network': '无法用 slirp4netns 为沙箱联网',
  'cannot-run': '无法在 bwrap 中运行 obscura',
};

/** 启动时查的结果：能用时带版本那一行（`obscura 0.2.8`）和运行方式 */
export type RendererCheck =
  { ok: true; version: string; sandbox: Sandbox } | { ok: false; reason: UnavailableReason };

/**
 * 找到的三个程序：obscura 是解开链接以后的真实路径（要挂进沙箱），bwrap、slirp4netns 是 PATH 里的那个
 */
export type Programs = { obscura: string; bwrap: string; slirp4netns: string };

/** 在 bwrap 里跑 `obscura --version` 最多等多久 */
const defaultVersionTimeoutMs = 5_000;

/** 核心服务此刻的时区（进程的时区；设置里改了时区时跟着变，ADR-0034） */
const processTimeZone = (): string | undefined => Intl.DateTimeFormat().resolvedOptions().timeZone;

/**
 * 启动时查一次：先看本机的架构有没有 seccomp 规则（没有时 unsupported-arch，不渲染：沙箱少了这一道不用），再在 PATH
 * 里依次找 obscura、bwrap、slirp4netns，都在时照运行方式（默认 bwrapSandbox，带上规则）把整条路跑一遍：
 * 起沙箱、接网络、沙箱里跑 `obscura --version`。网络没接上是 cannot-network；输出的第一行是 `obscura <版本>`
 * 才算能用，否则是 cannot-run（规则让 obscura 起不来时也是）。sandbox 能换（测试里不经 bwrap 和 slirp4netns）
 */
export async function checkRenderer({
  path,
  timeZone = processTimeZone,
  signal,
  arch = process.arch,
  sandbox = (programs) => bwrapSandbox({ ...programs, timeZone }),
  versionTimeoutMs = defaultVersionTimeoutMs,
}: {
  /** PATH 的值 */
  path: string;
  /**
   * 页面脚本的时区（IANA 名字，每次启动沙箱时现取；给出 undefined 时不设）。默认核心服务此刻的时区（进程的时区，设置里
   * 改了时区时跟着变，ADR-0034）
   */
  timeZone?: () => string | undefined;
  signal: AbortSignal;
  /** 本机的架构（process.arch 的叫法）；测试里换 */
  arch?: string;
  sandbox?: (programs: Programs) => Sandbox;
  /** 跑 `obscura --version` 最多等多久，默认 5 秒 */
  versionTimeoutMs?: number;
}): Promise<RendererCheck> {
  if (!seccompProgramFor(arch)) return { ok: false, reason: 'unsupported-arch' };
  const obscura = findProgram('obscura', path);
  if (!obscura) return { ok: false, reason: 'no-obscura' };
  const bwrap = findProgram('bwrap', path);
  if (!bwrap) return { ok: false, reason: 'no-bwrap' };
  const slirp4netns = findProgram('slirp4netns', path);
  if (!slirp4netns) return { ok: false, reason: 'no-slirp4netns' };
  const run = sandbox({ obscura: realpathSync(obscura), bwrap, slirp4netns });
  let result: RunResult;
  try {
    result = await runProcess(run(['--version']), {
      signal,
      timeoutMs: versionTimeoutMs,
      maxOutputBytes: 64 * 1024,
    });
  } catch (error) {
    if (signal.aborted) throw error;
    return { ok: false, reason: 'cannot-run' };
  }
  if (result.kind === 'network-failed') return { ok: false, reason: 'cannot-network' };
  if (result.kind !== 'exited' || result.code !== 0) return { ok: false, reason: 'cannot-run' };
  const line = result.stdout.toString('utf8').split('\n')[0]!.trim();
  if (!/^obscura \S+$/.test(line) || line.length > 100) return { ok: false, reason: 'cannot-run' };
  return { ok: true, version: line, sandbox: run };
}

/** 在 PATH 的各个目录里找一个能执行的文件；空的目录（指当前目录）、相对路径跳过 */
export function findProgram(name: string, path: string): string | undefined {
  for (const dir of path.split(delimiter)) {
    if (dir === '' || !isAbsolute(dir)) continue;
    const candidate = join(dir, name);
    try {
      if (!statSync(candidate).isFile()) continue;
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // 没有，或者不能执行：看下一个目录
    }
  }
  return undefined;
}

// 沙箱里只读挂上的 /etc：域名解析要的几个文件、证书、字体的配置（都是公开的东西），没有的跳过。
// 别的（账号、各种服务的配置）不挂。/etc/resolv.conf 不用主机的，另外写一份（见 resolvConf）
const etcFiles = [
  '/etc/hosts',
  '/etc/nsswitch.conf',
  '/etc/host.conf',
  '/etc/gai.conf',
  '/etc/ssl',
  '/etc/ca-certificates',
  '/etc/pki',
  '/etc/fonts',
];
/** 沙箱里的 /etc/resolv.conf：只用 slirp4netns 自带的域名解析转发 */
const resolvConf = 'nameserver 10.0.2.3\n';
/**
 * slirp4netns 的选项：主机的回环地址不通（--disable-host-loopback），它自己也关进沙箱（--enable-sandbox：
 * 自己的挂载命名空间，看不到文件）、用 seccomp 限制系统调用（--enable-seccomp）。--userns-path 接进沙箱的
 * 用户命名空间（不带时接不进 bwrap 的网络命名空间）
 */
const slirpOptions = [
  '--configure',
  '--mtu=65520',
  '--disable-host-loopback',
  '--enable-sandbox',
  '--enable-seccomp',
];
// 根目录下指向 /usr 的那几个（合并了 /usr 的系统上是链接，照原样建；是目录时只读挂上）
const rootDirs = ['/bin', '/sbin', '/lib', '/lib64', '/lib32'];

/**
 * 关进 bwrap 运行 obscura：/usr 只读，根下的几个链接照原样，/etc 只挂上面那几个、resolv.conf 另写；自己的 /tmp、
 * 空的 /home，新的 /proc、/dev；命名空间都不共享（网络也是，沙箱里只有经 slirp4netns 出去的 tap0）；
 * 装上 seccomp 规则（6 号文件描述符给，bwrap 在运行 obscura 之前装上，只管沙箱里的进程）；
 * bwrap 的父进程（核心服务）死了它跟着死；新的会话（页面拿不到终端）；环境变量清空，只设 PATH、HOME（临时目录）、
 * TZ（timeZone 每次启动时现取：核心服务此刻的时区，运行中会变，ADR-0034）。obscura 不在 /usr 下时把它这一个文件
 * 只读挂进去。
 * 沙箱里的用户是 0（--uid 0 --gid 0，没有任何能力）：这样 bwrap 只建一层用户命名空间，slirp4netns 照
 * /proc/<pid>/ns/user 接进去的就是网络命名空间所属的那一层（用户不是 0 时 bwrap 为挂 devpts 会再套一层，接进去的
 * 那层管不了网络），slirp4netns 的 --enable-sandbox 也要它
 */
export function bwrapSandbox({
  bwrap,
  obscura,
  slirp4netns,
  timeZone,
  seccomp = hostSeccomp(),
}: Programs & {
  /** 页面脚本的时区（IANA 名字）：每次启动时调一次；不给、给出 undefined 时不设 TZ */
  timeZone?: () => string | undefined;
  /** 编好的 seccomp 规则；默认是本机架构的（没有规则的架构上抛错：不建少了这一道的沙箱） */
  seccomp?: Uint8Array;
}): Sandbox {
  const fixed = ['--ro-bind', '/usr', '/usr'];
  for (const dir of rootDirs) {
    try {
      const stat = lstatSync(dir);
      if (stat.isSymbolicLink()) fixed.push('--symlink', readlinkSync(dir), dir);
      else if (stat.isDirectory()) fixed.push('--ro-bind', dir, dir);
    } catch {
      // 没有这个目录
    }
  }
  for (const file of etcFiles) fixed.push('--ro-bind-try', file, file);
  fixed.push('--ro-bind-data', '5', '/etc/resolv.conf');
  fixed.push('--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp', '--tmpfs', '/home');
  // 挂在两个 tmpfs 之后：obscura 在 /tmp、/home 下时不被盖掉
  if (!obscura.startsWith('/usr/')) fixed.push('--ro-bind', obscura, obscura);
  fixed.push(
    '--unshare-all',
    '--unshare-user',
    '--uid',
    '0',
    '--gid',
    '0',
    '--info-fd',
    '3',
    '--block-fd',
    '4',
    '--die-with-parent',
    '--new-session',
    '--seccomp',
    '6',
    '--clearenv',
    '--setenv',
    'PATH',
    '/usr/bin',
    '--setenv',
    'HOME',
    '/tmp',
  );
  return (obscuraArgs) => {
    const zone = timeZone?.();
    return {
      file: bwrap,
      args: [...fixed, ...(zone ? ['--setenv', 'TZ', zone] : []), '--', obscura, ...obscuraArgs],
      seccomp,
      network: {
        data: resolvConf,
        helper: (pid) => ({
          file: slirp4netns,
          args: [
            ...slirpOptions,
            '--userns-path',
            `/proc/${pid}/ns/user`,
            '--ready-fd',
            '3',
            '--exit-fd',
            '4',
            String(pid),
            'tap0',
          ],
        }),
      },
    };
  };
}

/** 本机架构的 seccomp 规则；没有规则的架构上抛错（启动时的检查先看架构，到不了这里） */
function hostSeccomp(): Uint8Array {
  const program = seccompProgramFor();
  if (!program) throw new Error(`没有 ${process.arch} 的 seccomp 规则`);
  return program;
}

/** 浏览器渲染查下来的结果：能用时有渲染器；status 是「浏览器渲染」那一项的状态，不能用时另带一句提示 */
export type RenderingCheck = { renderer?: Renderer; status: string; notice?: string };

/** 查本机的浏览器渲染最多多久 */
const renderingCheckMs = 10_000;

/**
 * 查一次本机的 obscura 和 bwrap（checkRenderer）：能用时交出渲染器，状态是版本那一行；不能用时状态是缺了什么，
 * 另带一句提示。查的时候出错、超时（timeoutMs）算「无法在 bwrap 中运行 obscura」
 */
export async function checkRendering({
  path = process.env.PATH ?? '',
  timeZone,
  arch,
  sandbox,
  timeoutMs = renderingCheckMs,
}: {
  path?: string;
  /** 页面脚本的时区（见 checkRenderer）；默认核心服务此刻的时区 */
  timeZone?: () => string | undefined;
  /** 本机的架构；测试里换 */
  arch?: string;
  sandbox?: (programs: Programs) => Sandbox;
  timeoutMs?: number;
} = {}): Promise<RenderingCheck> {
  let check: RendererCheck;
  try {
    check = await checkRenderer({
      path,
      ...(timeZone ? { timeZone } : {}),
      signal: AbortSignal.timeout(timeoutMs),
      ...(arch ? { arch } : {}),
      ...(sandbox ? { sandbox } : {}),
    });
  } catch {
    check = { ok: false, reason: 'cannot-run' };
  }
  if (check.ok) {
    return { renderer: createRenderer({ sandbox: check.sandbox }), status: check.version };
  }
  const text = unavailableTexts[check.reason];
  return { status: text, notice: `抓取网页的浏览器渲染不可用：${text}` };
}
