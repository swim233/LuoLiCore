import {
  chmodSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { FetchError } from '@luoli/plugin-api';
import {
  bwrapSandbox,
  checkRenderer,
  checkRendering,
  createRenderer,
  findProgram,
  runProcess,
  type Programs,
  type Sandbox,
} from './render.js';
import { seccompProgram } from './seccomp.js';

// 浏览器渲染器（ADR-0025）的进程部分：不调真的 obscura、不用 bwrap、不访问外网。运行方式换成直接用 node 运行
// 一个假的 obscura（下面写进临时目录的小脚本），它照第一个参数（模式）行事，把自己的 pid 和收到的参数记进日志文件

const dir = mkdtempSync(join(tmpdir(), 'luoli-render-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => {
  vi.useRealTimers();
});

const fake = join(dir, 'fake-obscura.mjs');
writeFileSync(
  fake,
  `import { appendFileSync, closeSync, readSync, writeSync } from 'node:fs';
import { spawn } from 'node:child_process';
// 第一个参数是 sandbox、helper 时扮沙箱、接网络的程序（照 Launch 的约定用 3、4、5 号文件描述符），否则扮 obscura
const argv = process.argv.slice(2);
const role = argv[0] === 'sandbox' || argv[0] === 'helper' ? argv.shift() : 'obscura';
const [mode, log, ...args] = argv;
const record = (entry) => appendFileSync(log, JSON.stringify(entry) + '\\n');
// 不理会 SIGTERM，一直不退出
const hang = () => { process.on('SIGTERM', () => {}); setInterval(() => {}, 1000); };
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
/** 读一个文件描述符直到读到 n 个字节或读完；没有这个描述符时是空的 */
const readFd = (fd, limit = 1 << 20) => {
  const out = [];
  const buffer = Buffer.alloc(4096);
  let total = 0;
  for (;;) {
    let n;
    try { n = readSync(fd, buffer); } catch (error) {
      if (error.code === 'EAGAIN') { sleep(10); continue; }
      return Buffer.concat(out).toString('utf8');
    }
    if (n === 0) break;
    out.push(Buffer.from(buffer.subarray(0, n)));
    total += n;
    if (total >= limit) break;
  }
  return Buffer.concat(out).toString('utf8');
};

const obscura = (mode, args) => {
  record({ pid: process.pid, role: 'obscura', args });
  const url = args[args.indexOf('--') + 1];
  const wait = args[args.indexOf('--wait-until') + 1];
  const page = (u) => JSON.stringify({ url: u, title: '渲染的标题', html: '<html><body><p>渲染出来的内容</p></body></html>', truncated: false });
  switch (mode) {
    case 'ok':
    case 'read-first': process.stdout.write(page(url) + '\\n'); break;
    case 'idle-then-ok':
      if (wait === 'networkidle0') process.exit(1);
      process.stdout.write(page(url));
      break;
    // 等 networkidle0 时一直不退（过了导航时限也不退），load 时正常
    case 'hang-unless-load':
      if (wait === 'networkidle0') hang();
      else process.stdout.write(page(url));
      break;
    case 'fail': process.exit(1);
    case 'exit124': process.exit(124);
    case 'garbage': process.stdout.write('不是 JSON'); break;
    case 'wrong-shape': process.stdout.write(JSON.stringify({ url: 1, html: 2 })); break;
    case 'hang': hang(); break;
    case 'hang-family': {
      // 再起一个子进程（同一个进程组），两个都不退出
      const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
      record({ pid: child.pid, role: 'grandchild' });
      hang();
      break;
    }
    case 'huge': process.stdout.write('x'.repeat(200000)); hang(); break;
    case 'version-ok': process.stdout.write('obscura 0.2.8\\n'); break;
    case 'version-bad': process.stdout.write('Usage: obscura <COMMAND>\\n'); break;
    case 'version-fail': process.exit(2);
    case 'version-hang': hang(); break;
  }
};

if (role === 'obscura') obscura(mode, args);
if (role === 'sandbox') {
  if (mode === 'die-early') process.exit(3);
  const report = () => {
    writeSync(3, JSON.stringify({ 'child-pid': process.pid, 'net-namespace': 1 }, null, 4) + '\\n');
    closeSync(3);
  };
  // 读完 5 号，记一行，再关上
  const readData = () => {
    record({ pid: process.pid, role: 'sandbox', data: readFd(5) });
    closeSync(5);
  };
  if (mode === 'never-report') {
    record({ pid: process.pid, role: 'sandbox' });
    hang();
  } else if (mode === 'die-unread') {
    report();
    record({ pid: process.pid, role: 'sandbox' });
    process.exit(4);
  } else if (mode === 'never-close') {
    report();
    // 读完了不关：被杀掉时 5 号才关上，那时不能再去起接网络的程序。没读就被杀的话，那一头收到的是出错，不是读到尽头，试不出来
    readFd(5);
    record({ pid: process.pid, role: 'sandbox' });
    hang();
  } else {
    if (mode === 'read-first') {
      readData();
      report();
    } else {
      // 照 bwrap 的样子：先报 child-pid，过一会儿（这时在配回环网卡）才读 5 号
      report();
      sleep(50);
      readData();
    }
    if (mode === 'die-read') process.exit(5);
    const released = readFd(4, 1);
    record({ pid: process.pid, role: 'sandbox', released });
    if (released !== '1') process.exit(9);
    obscura(mode, args);
  }
}
if (role === 'helper') {
  record({ pid: process.pid, role: 'helper', target: args[0] });
  if (mode === 'fail') process.exit(1);
  if (mode === 'hang') hang();
  if (mode === 'ok') {
    writeSync(3, '1');
    // 4 号被关上（或核心服务没了）时退出
    readFd(4);
    record({ pid: process.pid, role: 'helper', exited: true });
    process.exit(0);
  }
}
`,
);

let runs = 0;
const newLog = () => {
  const log = join(dir, `run-${++runs}.log`);
  writeFileSync(log, '');
  return log;
};
/** 用假的 obscura 的运行方式（不接网络）；log 是它记 pid 和参数的文件 */
function fakeSandbox(mode: string): { sandbox: Sandbox; log: string } {
  const log = newLog();
  return {
    sandbox: (args) => ({ file: process.execPath, args: [fake, mode, log, ...args] }),
    log,
  };
}
/**
 * 照 Launch 的约定接网络的运行方式：假的沙箱（之后扮 obscura）加假的接网络的程序。helperStarts 是每次起接网络的程序时，
 * 沙箱读完 5 号了没有
 */
function networkSandbox(
  mode: string,
  helperMode: string,
): { sandbox: Sandbox; log: string; helperStarts: boolean[] } {
  const log = newLog();
  const helperStarts: boolean[] = [];
  return {
    helperStarts,
    sandbox: (args) => ({
      file: process.execPath,
      args: [fake, 'sandbox', mode, log, ...args],
      network: {
        data: 'nameserver 10.0.2.3\n',
        helper: (pid) => {
          helperStarts.push(entries(log).some((entry) => entry.data !== undefined));
          return {
            file: process.execPath,
            args: [fake, 'helper', helperMode, log, String(pid)],
          };
        },
      },
    }),
    log,
  };
}

type Entry = {
  pid: number;
  role: 'obscura' | 'grandchild' | 'sandbox' | 'helper';
  args?: string[];
  data?: string;
  released?: string;
  target?: string;
  exited?: true;
};
function entries(log: string): Entry[] {
  return readFileSync(log, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Entry);
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** 等这些进程都没了（被杀的孙进程要等系统回收），最多 3 秒 */
async function gone(pids: number[]): Promise<boolean> {
  const until = Date.now() + 3000;
  while (Date.now() < until) {
    if (pids.every((pid) => !alive(pid))) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return pids.every((pid) => !alive(pid));
}

/** 还在跑的假程序（照命令行里的日志文件认）：起来了、还没来得及记下自己的也算 */
const running = (log: string) =>
  readdirSync('/proc').filter((pid) => {
    if (!/^\d+$/.test(pid)) return false;
    try {
      return readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes(log);
    } catch {
      return false;
    }
  });

const realTimeout = setTimeout;
/** 照真的时间等到日志里有了 role 那一行，最多 10 秒。中止、到时限都等走到了那一步再来：定死几百毫秒的话，机器忙时还没走到 */
async function recorded(log: string, role: Entry['role']): Promise<void> {
  for (let i = 0; i < 1000 && !entries(log).some((entry) => entry.role === role); i++) {
    await new Promise((resolve) => realTimeout(resolve, 10));
  }
}
/** 从这里起，时限的计时器是假的，用 expireAt 让它到 */
const fakeTimeouts = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
/** 走到 role 那一步，让 ms 毫秒的时限到，换回真的计时器 */
async function expireAt(log: string, role: Entry['role'], ms: number): Promise<void> {
  await recorded(log, role);
  // 沙箱先报 child-pid、后记的这一行：这里看到了那一行，child-pid 可能还没收到，再让出一轮
  await new Promise((resolve) => setImmediate(resolve));
  vi.advanceTimersByTime(ms);
  vi.useRealTimers();
}

const signal = () => new AbortController().signal;
const url = 'https://example.com/a';

describe('渲染一个网址', () => {
  it('正常取回跳转后的网址、标题、HTML；参数带 --stealth、-q、networkidle0、时限和取结果的脚本，网址在 -- 后面', async () => {
    const { sandbox, log } = fakeSandbox('ok');
    const outcome = await createRenderer({ sandbox }).render(url, signal());
    expect(outcome).toMatchObject({
      ok: true,
      page: {
        url,
        title: '渲染的标题',
        html: '<html><body><p>渲染出来的内容</p></body></html>',
        truncated: false,
      },
    });
    expect(outcome.ms).toBeGreaterThanOrEqual(0);
    const [run] = entries(log);
    expect(run!.role).toBe('obscura');
    expect(run!.args!.slice(0, 7)).toEqual([
      'fetch',
      '--stealth',
      '-q',
      '--wait-until',
      'networkidle0',
      '--timeout',
      '12',
    ]);
    expect(run!.args).not.toContain('--obey-robots');
    expect(run!.args).not.toContain('--allow-private-network');
    expect(run!.args!.slice(-2)).toEqual(['--', url]);
    const script = run!.args![run!.args!.indexOf('-e') + 1]!;
    expect(script).toContain('outerHTML');
    expect(script).toContain('location.href');
  });

  const waits = (log: string) =>
    entries(log)
      .filter((entry) => entry.role === 'obscura')
      .map((entry) => {
        const args = entry.args!;
        return [args[args.indexOf('--wait-until') + 1], args[args.indexOf('--timeout') + 1]];
      });

  it('networkidle0 出错时在剩下的时间里换 load 再来一次', async () => {
    const { sandbox, log } = fakeSandbox('idle-then-ok');
    const outcome = await createRenderer({ sandbox }).render(url, signal());
    expect(outcome.ok).toBe(true);
    const runs = waits(log);
    expect(runs).toHaveLength(2);
    expect(runs[0]).toEqual(['networkidle0', '12']);
    expect(runs[1]![0]).toBe('load');
    // 剩下约 35 秒，留出 load 以后自适应等待、取结果的时间
    expect(Number(runs[1]![1])).toBeGreaterThanOrEqual(32);
    expect(Number(runs[1]![1])).toBeLessThanOrEqual(33);
  });

  it('第一次过了导航时限还不退：导航时限后 1 秒杀掉，用剩下的时间换 load 再来一次', async () => {
    const { sandbox, log } = fakeSandbox('hang-unless-load');
    const started = Date.now();
    // 第一次的导航时限改成 1 秒（默认 12 秒，13 秒时杀）
    const outcome = await createRenderer({ sandbox, firstNavSeconds: 1 }).render(url, signal());
    const elapsed = Date.now() - started;
    expect(outcome.ok).toBe(true);
    expect(elapsed).toBeGreaterThanOrEqual(2000);
    expect(elapsed).toBeLessThan(5000);
    const runs = waits(log);
    expect(runs.map(([wait]) => wait)).toEqual(['networkidle0', 'load']);
    expect(runs[0]![1]).toBe('1');
    // 第一次在 2 秒时被杀，剩下约 33 秒，减去留给 load 以后的 1.5 秒
    expect(Number(runs[1]![1])).toBeGreaterThanOrEqual(30);
    expect(Number(runs[1]![1])).toBeLessThanOrEqual(31);
    expect(await gone(entries(log).map((entry) => entry.pid))).toBe(true);
  });

  it('调用方给了更短的时限（limitMs）：照它算两次的时限，到点算超时', async () => {
    const { sandbox, log } = fakeSandbox('hang');
    const started = Date.now();
    const outcome = await createRenderer({ sandbox }).render(url, signal(), 3000);
    expect(outcome).toMatchObject({ ok: false, failure: 'timeout' });
    expect(Date.now() - started).toBeLessThan(5000);
    // 第一次的导航时限照 3 秒算（不到 12 秒），剩下的不够第二次
    expect(waits(log)).toEqual([['networkidle0', '2']]);
    expect(await gone(entries(log).map((entry) => entry.pid))).toBe(true);
  });

  it('两次都非 0 退出：obscura 出错（error）', async () => {
    const { sandbox, log } = fakeSandbox('fail');
    expect(await createRenderer({ sandbox }).render(url, signal())).toMatchObject({
      ok: false,
      failure: 'error',
    });
    expect(entries(log)).toHaveLength(2);
  });

  it('obscura 自己的硬时限（124 退出）算超时', async () => {
    const { sandbox } = fakeSandbox('exit124');
    expect(await createRenderer({ sandbox }).render(url, signal())).toMatchObject({
      ok: false,
      failure: 'timeout',
    });
  });

  it.each(['garbage', 'wrong-shape'])(
    '输出不是预期的 JSON（%s）：output，不再换等法',
    async (mode) => {
      const { sandbox, log } = fakeSandbox(mode);
      expect(await createRenderer({ sandbox }).render(url, signal())).toMatchObject({
        ok: false,
        failure: 'output',
      });
      expect(entries(log)).toHaveLength(1);
    },
  );

  it('程序起不来：unavailable', async () => {
    const sandbox: Sandbox = () => ({ file: join(dir, 'no-such-program'), args: [] });
    expect(await createRenderer({ sandbox }).render(url, signal())).toMatchObject({
      ok: false,
      failure: 'unavailable',
    });
  });

  it('到了时限：杀掉进程（连同它起的子进程），算超时；剩下的时间不够时不再换等法', async () => {
    const { sandbox, log } = fakeSandbox('hang-family');
    const started = Date.now();
    const outcome = await createRenderer({ sandbox, timeoutMs: 1500 }).render(url, signal());
    expect(outcome).toMatchObject({ ok: false, failure: 'timeout' });
    expect(Date.now() - started).toBeLessThan(4000);
    const pids = entries(log).map((entry) => entry.pid);
    expect(pids).toHaveLength(2);
    expect(await gone(pids)).toBe(true);
  });

  it('中止：杀掉进程，以中止结束（FetchError，aborted）', async () => {
    const { sandbox, log } = fakeSandbox('hang-family');
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 300);
    const error = await createRenderer({ sandbox })
      .render(url, controller.signal)
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    expect(error).toBeInstanceOf(FetchError);
    expect(error).toMatchObject({ kind: 'aborted' });
    expect(await gone(entries(log).map((entry) => entry.pid))).toBe(true);
  });

  it('已经中止时不起进程', async () => {
    const { sandbox, log } = fakeSandbox('ok');
    const controller = new AbortController();
    controller.abort();
    await expect(createRenderer({ sandbox }).render(url, controller.signal)).rejects.toMatchObject({
      kind: 'aborted',
    });
    expect(entries(log)).toHaveLength(0);
  });

  it('输出超过上限：杀掉进程，算输出不对', async () => {
    const { sandbox, log } = fakeSandbox('huge');
    const outcome = await createRenderer({ sandbox, maxOutputBytes: 1000 }).render(url, signal());
    expect(outcome).toMatchObject({ ok: false, failure: 'output' });
    expect(await gone(entries(log).map((entry) => entry.pid))).toBe(true);
  });

  it('HTML 的上限写进取结果的脚本', async () => {
    const { sandbox, log } = fakeSandbox('ok');
    await createRenderer({ sandbox, maxHtmlChars: 1234 }).render(url, signal());
    const args = entries(log)[0]!.args!;
    expect(args[args.indexOf('-e') + 1]).toContain('const max = 1234;');
  });
});

describe('接网络（照 Launch 的约定：假的沙箱加假的接网络的程序）', () => {
  it.each([
    ['先报 child-pid、再关上 5 号', 'ok'],
    ['先关上 5 号、再报 child-pid', 'read-first'],
  ])(
    '沙箱%s：两样都有了才起接网络的程序，只起一次；它拿到这个 pid、准备好以后才放行；沙箱收到 data；结束以后接网络的程序也没了',
    async (_name, mode) => {
      const { sandbox, log, helperStarts } = networkSandbox(mode, 'ok');
      const outcome = await createRenderer({ sandbox }).render(url, signal());
      expect(outcome).toMatchObject({ ok: true, page: { url, title: '渲染的标题' } });
      expect(helperStarts).toEqual([true]);
      const list = entries(log);
      const [box, released] = list.filter((entry) => entry.role === 'sandbox');
      const helper = list.find((entry) => entry.role === 'helper')!;
      expect(box!.data).toBe('nameserver 10.0.2.3\n');
      expect(released!.released).toBe('1');
      expect(helper.target).toBe(String(box!.pid));
      // 放行以后才跑 obscura
      expect(list.findIndex((entry) => entry.role === 'obscura')).toBeGreaterThan(
        list.findIndex((entry) => entry.role === 'helper'),
      );
      expect(await gone([box!.pid, helper.pid])).toBe(true);
    },
  );

  // 沙箱死了，5 号也就关上了，可能先看到它关上：这时拿去起接网络的程序的 pid 已经没了
  it.each([
    ['没读 5 号', 'die-unread'],
    ['读完 5 号', 'die-read'],
  ])(
    '沙箱报了 child-pid 以后，%s就退出：算网络没接上，不等到时限，不留下进程',
    async (_name, mode) => {
      const { sandbox, log } = networkSandbox(mode, 'hang');
      const result = await runProcess(sandbox([]), {
        signal: signal(),
        // 等到时限的话，这条用例先超时
        timeoutMs: 60_000,
        maxOutputBytes: 1000,
      });
      expect(result).toEqual({ kind: 'network-failed' });
      expect(running(log)).toEqual([]);
    },
  );

  it('接网络的程序没准备好就退出：不放行，算不可用，不再换等法', async () => {
    const { sandbox, log } = networkSandbox('ok', 'fail');
    expect(await createRenderer({ sandbox }).render(url, signal())).toMatchObject({
      ok: false,
      failure: 'unavailable',
    });
    const list = entries(log);
    expect(list.filter((entry) => entry.role === 'helper')).toHaveLength(1);
    expect(list.some((entry) => entry.role === 'obscura')).toBe(false);
  });

  it('接网络的程序起不来：算不可用', async () => {
    const log = newLog();
    const sandbox: Sandbox = (args) => ({
      file: process.execPath,
      args: [fake, 'sandbox', 'ok', log, ...args],
      network: { data: 'x', helper: () => ({ file: join(dir, 'no-such-helper'), args: [] }) },
    });
    expect(await createRenderer({ sandbox }).render(url, signal())).toMatchObject({
      ok: false,
      failure: 'unavailable',
    });
  });

  it('到时限还没接好网络：两个都杀掉，算不可用', async () => {
    const { sandbox, log } = networkSandbox('ok', 'hang');
    fakeTimeouts();
    const rendering = createRenderer({ sandbox, timeoutMs: 1000 }).render(url, signal());
    await expireAt(log, 'helper', 1000);
    expect(await rendering).toMatchObject({ ok: false, failure: 'unavailable' });
    const helper = entries(log).find((entry) => entry.role === 'helper')!;
    // 接网络的程序拿到的那个 pid 就是沙箱
    expect(await gone([helper.pid, Number(helper.target)])).toBe(true);
  });

  it('沙箱没报 child-pid 就退出：照 obscura 出错处理，不起接网络的程序', async () => {
    const { sandbox, log } = networkSandbox('die-early', 'ok');
    expect(await createRenderer({ sandbox }).render(url, signal())).toMatchObject({
      ok: false,
      failure: 'error',
    });
    expect(entries(log).filter((entry) => entry.role === 'helper')).toHaveLength(0);
  });

  it.each([
    ['到了时限', 'timeout'],
    ['中止', 'aborted'],
  ])('运行中%s：沙箱（连同它起的子进程）和接网络的程序都杀掉', async (_name, how) => {
    const { sandbox, log } = networkSandbox('hang-family', 'ok');
    const controller = new AbortController();
    if (how === 'timeout') fakeTimeouts();
    const rendering = createRenderer({ sandbox, timeoutMs: how === 'timeout' ? 1500 : 25_000 })
      .render(url, controller.signal)
      .then(
        (outcome) => outcome,
        (error: unknown) => error,
      );
    // 孙进程起来以后才算运行中
    if (how === 'timeout') await expireAt(log, 'grandchild', 1500);
    else {
      await recorded(log, 'grandchild');
      controller.abort();
    }
    const result = await rendering;
    if (how === 'timeout') expect(result).toMatchObject({ ok: false, failure: 'timeout' });
    else expect(result).toMatchObject({ kind: 'aborted' });
    const pids = entries(log).map((entry) => entry.pid);
    // 沙箱、obscura（同一个进程）、孙进程、接网络的程序
    expect(new Set(entries(log).map((entry) => entry.role))).toEqual(
      new Set(['sandbox', 'obscura', 'grandchild', 'helper']),
    );
    expect(await gone(pids)).toBe(true);
  });
});

describe('启动时查程序', () => {
  /** PATH 的一个目录，里面放这些能执行的文件 */
  function pathWith(...names: string[]): string {
    const bin = mkdtempSync(join(dir, 'bin-'));
    for (const name of names) {
      writeFileSync(join(bin, name), '#!/bin/sh\nexit 0\n');
      chmodSync(join(bin, name), 0o755);
    }
    return bin;
  }
  const all = () => pathWith('obscura', 'bwrap', 'slirp4netns');

  /** helperMode 给了时照约定接网络（接网络的程序是假的） */
  const check = (path: string, mode: string, versionTimeoutMs?: number, helperMode?: string) => {
    const seen: Programs[] = [];
    const { sandbox, log, helperStarts } = helperMode
      ? networkSandbox(mode, helperMode)
      : { ...fakeSandbox(mode), helperStarts: [] };
    return {
      seen,
      log,
      helperStarts,
      result: checkRenderer({
        path,
        signal: signal(),
        // 照 x86_64 查（别的架构上跑这些测试也一样）
        arch: 'x64',
        sandbox: (programs) => {
          seen.push(programs);
          return sandbox;
        },
        ...(versionTimeoutMs !== undefined ? { versionTimeoutMs } : {}),
      }),
    };
  };

  /**
   * 照约定接网络地查一次，走到 role 那一步（日志里有了它那一行）才到时限：时限管着整条路，照真的时间走的话，
   * 机器忙时前面几步就先到了
   */
  const checkTimingOutAt = async (role: Entry['role'], mode: string, helperMode: string) => {
    fakeTimeouts();
    const { result, log, helperStarts } = check(all(), mode, 300, helperMode);
    await expireAt(log, role, 300);
    return { result, log, helperStarts };
  };

  it('都找到、整条路跑通、--version 的第一行是 obscura 加版本：可用，带版本那一行；运行 obscura 用的是解开链接以后的路径', async () => {
    const real = pathWith('obscura-real');
    const bin = pathWith('bwrap', 'slirp4netns');
    symlinkSync(join(real, 'obscura-real'), join(bin, 'obscura'));
    const { result, seen, log } = check(`${pathWith()}:${bin}`, 'version-ok', undefined, 'ok');
    expect(await result).toMatchObject({ ok: true, version: 'obscura 0.2.8' });
    expect(seen).toEqual([
      {
        obscura: join(real, 'obscura-real'),
        bwrap: join(bin, 'bwrap'),
        slirp4netns: join(bin, 'slirp4netns'),
      },
    ]);
    const list = entries(log);
    expect(list.find((entry) => entry.role === 'obscura')!.args).toEqual(['--version']);
    expect(list.some((entry) => entry.role === 'helper')).toBe(true);
    expect(await gone(list.map((entry) => entry.pid))).toBe(true);
  });

  it('不能执行的文件、相对路径的目录不算', async () => {
    const bin = pathWith('bwrap');
    writeFileSync(join(bin, 'obscura'), 'not executable');
    expect(findProgram('obscura', bin)).toBeUndefined();
    expect(findProgram('bwrap', `relative/dir::${bin}`)).toBe(join(bin, 'bwrap'));
  });

  it.each([
    ['没准备好就退出', 'fail', false],
    ['到时限还没准备好', 'hang', true],
  ])('接网络的程序%s：无法用 slirp4netns 为沙箱联网', async (_name, helperMode, timesOut) => {
    const { result, log } = timesOut
      ? await checkTimingOutAt('helper', 'version-ok', helperMode)
      : check(all(), 'version-ok', undefined, helperMode);
    expect(await result).toEqual({ ok: false, reason: 'cannot-network' });
    const list = entries(log);
    expect(list.some((entry) => entry.role === 'obscura')).toBe(false);
    const helper = list.find((entry) => entry.role === 'helper')!;
    expect(await gone([helper.pid, Number(helper.target)])).toBe(true);
  });

  it('沙箱报了 child-pid、一直不关上 5 号：到时限也是无法联网；没有起过接网络的程序，沙箱杀掉', async () => {
    const { result, log, helperStarts } = await checkTimingOutAt('sandbox', 'never-close', 'ok');
    expect(await result).toEqual({ ok: false, reason: 'cannot-network' });
    expect(helperStarts).toEqual([]);
    expect(running(log)).toEqual([]);
  });

  it.each([
    ['输出不对', 'version-bad', false],
    ['超时', 'version-hang', true],
  ])('网络接上了、--version %s：无法在 bwrap 中运行 obscura', async (_name, mode, timesOut) => {
    const { result, log } = timesOut
      ? await checkTimingOutAt('obscura', mode, 'ok')
      : check(all(), mode, undefined, 'ok');
    expect(await result).toEqual({ ok: false, reason: 'cannot-run' });
    expect(await gone(entries(log).map((entry) => entry.pid))).toBe(true);
  });

  it.each([
    ['没报 child-pid 就退出', 'die-early', false],
    ['一直没报 child-pid，到了时限', 'never-report', true],
  ])(
    '沙箱起不来（%s）：无法在 bwrap 中运行 obscura，没有起过接网络的程序',
    async (_name, mode, timesOut) => {
      const { result, log, helperStarts } = timesOut
        ? await checkTimingOutAt('sandbox', mode, 'ok')
        : check(all(), mode, undefined, 'ok');
      expect(await result).toEqual({ ok: false, reason: 'cannot-run' });
      expect(helperStarts).toEqual([]);
      expect(running(log)).toEqual([]);
    },
  );
});

describe('插件安装时查一次浏览器渲染（ADR-0030）', () => {
  const run = async (path: string, mode: string, helperMode = 'ok') => {
    const { sandbox } = networkSandbox(mode, helperMode);
    const { renderer, ...result } = await checkRendering({
      path,
      arch: 'x64',
      sandbox: () => sandbox,
    });
    return { result, ready: renderer ? [renderer] : [] };
  };
  const bin = (...names: string[]) => {
    const path = mkdtempSync(join(dir, 'bin-'));
    for (const name of names) {
      writeFileSync(join(path, name), '#!/bin/sh\nexit 0\n');
      chmodSync(join(path, name), 0o755);
    }
    return path;
  };

  it('能用：交出渲染器，状态是版本那一行，没有提示', async () => {
    const { result, ready } = await run(bin('obscura', 'bwrap', 'slirp4netns'), 'version-ok');
    expect(result).toEqual({ status: 'obscura 0.2.8' });
    expect(ready).toHaveLength(1);
  });

  it.each([
    [[], 'version-ok', 'ok', '未找到 obscura'],
    [['obscura'], 'version-ok', 'ok', '未找到 bwrap'],
    [['obscura', 'bwrap'], 'version-ok', 'ok', '未找到 slirp4netns'],
    [['obscura', 'bwrap', 'slirp4netns'], 'version-ok', 'fail', '无法用 slirp4netns 为沙箱联网'],
    [['obscura', 'bwrap', 'slirp4netns'], 'version-fail', 'ok', '无法在 bwrap 中运行 obscura'],
  ])(
    '不能用（PATH 里有 %j）：状态是原因，提示一句，不交出渲染器',
    async (names, mode, helperMode, text) => {
      const { result, ready } = await run(bin(...names), mode, helperMode);
      expect(result).toEqual({ status: text, notice: `抓取网页的浏览器渲染不可用：${text}` });
      expect(ready).toHaveLength(0);
    },
  );

  it('别的架构：状态是「沙箱仅支持 x86_64 和 ARM64」，提示一句，不交出渲染器', async () => {
    const { renderer, ...result } = await checkRendering({
      path: bin('obscura', 'bwrap', 'slirp4netns'),
      arch: 'ppc64',
      sandbox: () => networkSandbox('version-ok', 'ok').sandbox,
    });
    expect(result).toEqual({
      status: '沙箱仅支持 x86_64 和 ARM64',
      notice: '抓取网页的浏览器渲染不可用：沙箱仅支持 x86_64 和 ARM64',
    });
    expect(renderer).toBeUndefined();
  });
});

describe('seccomp 规则经 6 号文件描述符交给进程', () => {
  it('给了规则时进程从 6 号读到的就是那些字节（没接网络、接网络时都一样）；没给时没有 6 号', async () => {
    const program = seccompProgram('x64');
    const read6 =
      "let out='none';try{out=require('fs').readFileSync(6).toString('hex')}catch(e){out=e.code}process.stdout.write(out)";
    const result = await runProcess(
      { file: process.execPath, args: ['-e', read6], seccomp: program },
      { signal: signal(), timeoutMs: 5000, maxOutputBytes: 1 << 16 },
    );
    expect(result).toMatchObject({ kind: 'exited', code: 0 });
    expect(result.kind === 'exited' && result.stdout.toString()).toBe(program.toString('hex'));

    const without = await runProcess(
      { file: process.execPath, args: ['-e', read6] },
      { signal: signal(), timeoutMs: 5000, maxOutputBytes: 1 << 16 },
    );
    expect(without.kind === 'exited' && without.stdout.toString()).toBe('EBADF');
  });
});

describe('bwrap 和 slirp4netns 的参数', () => {
  const programs = {
    bwrap: '/usr/bin/bwrap',
    obscura: '/usr/lib/obscura/obscura',
    slirp4netns: '/usr/bin/slirp4netns',
  };
  const seccomp = seccompProgram('x64');
  const launch = (overrides: Partial<Programs> = {}, timeZone?: string) =>
    bwrapSandbox({
      ...programs,
      ...overrides,
      seccomp,
      ...(timeZone ? { timeZone: () => timeZone } : {}),
    })(['--version']);

  it('系统目录只读，自己的 /tmp、空的 /home，命名空间都不共享（网络也是），跟着父进程死，新会话，清空环境变量后只设 PATH、HOME、TZ', () => {
    const { file, args: list } = launch({}, 'Asia/Singapore');
    expect(file).toBe('/usr/bin/bwrap');
    const text = list.join(' ');
    expect(text).toContain('--ro-bind /usr /usr');
    expect(text).toContain('--tmpfs /tmp --tmpfs /home');
    expect(text).toContain('--unshare-all --unshare-user --uid 0 --gid 0');
    expect(list).not.toContain('--share-net');
    expect(text).toContain('--info-fd 3 --block-fd 4');
    expect(text).toContain('--die-with-parent --new-session --seccomp 6 --clearenv');
    expect(text).toContain('--setenv PATH /usr/bin --setenv HOME /tmp --setenv TZ Asia/Singapore');
    // resolv.conf 不用主机的，用 5 号文件描述符给的那份
    expect(text).toContain('--ro-bind-data 5 /etc/resolv.conf');
    expect(list.filter((arg) => arg === '/etc/resolv.conf')).toHaveLength(1);
    // /etc 不整个挂上，家目录、仓库不挂
    expect(list).not.toContain('/etc');
    expect(list.some((arg) => arg.startsWith('/home/'))).toBe(false);
    expect(list.slice(-3)).toEqual(['--', '/usr/lib/obscura/obscura', '--version']);
  });

  it('TZ 每次启动时现取（ADR-0034：核心服务的时区运行中会变）：同一个沙箱先后两次启动，各用当时的时区', () => {
    let zone: string | undefined = 'Asia/Singapore';
    const sandbox = bwrapSandbox({ ...programs, seccomp, timeZone: () => zone });
    const tzOf = (args: readonly string[]) => args[args.indexOf('TZ') + 1];
    expect(tzOf(sandbox(['--version']).args)).toBe('Asia/Singapore');
    zone = 'America/New_York';
    const second = sandbox(['--version']).args;
    expect(tzOf(second)).toBe('America/New_York');
    expect(second.filter((arg) => arg === 'TZ')).toHaveLength(1);
    expect(second.slice(-3)).toEqual(['--', '/usr/lib/obscura/obscura', '--version']);
    zone = undefined;
    expect(sandbox(['--version']).args).not.toContain('TZ');
  });

  it('seccomp 规则交给进程（6 号），bwrap 在运行 obscura 之前装上', () => {
    const run = launch();
    expect(run.seccomp).toEqual(seccomp);
    expect(run.args.join(' ')).toContain('--seccomp 6');
    expect(run.args.indexOf('--seccomp')).toBeLessThan(run.args.indexOf('--'));
  });

  it('沙箱的 /etc/resolv.conf 只有 slirp4netns 的域名解析转发；slirp4netns 主机回环不通、自己也关进沙箱、限制系统调用，接进沙箱的用户命名空间', () => {
    const { network } = launch();
    expect(network!.data).toBe('nameserver 10.0.2.3\n');
    const helper = network!.helper(4321);
    expect(helper.file).toBe('/usr/bin/slirp4netns');
    expect(helper.args).toEqual([
      '--configure',
      '--mtu=65520',
      '--disable-host-loopback',
      '--enable-sandbox',
      '--enable-seccomp',
      '--userns-path',
      '/proc/4321/ns/user',
      '--ready-fd',
      '3',
      '--exit-fd',
      '4',
      '4321',
      'tap0',
    ]);
  });

  it('obscura 不在 /usr 下时只把它这一个文件只读挂进去（在 /tmp、/home 的 tmpfs 之后，不被盖掉）；没有时区时不设 TZ', () => {
    const { args: list } = launch({ obscura: '/home/me/bin/obscura' });
    const text = list.join(' ');
    expect(text).toContain('--ro-bind /home/me/bin/obscura /home/me/bin/obscura');
    expect(text.indexOf('--ro-bind /home/me/bin/obscura')).toBeGreaterThan(
      text.indexOf('--tmpfs /home'),
    );
    expect(list).not.toContain('TZ');
  });
});
