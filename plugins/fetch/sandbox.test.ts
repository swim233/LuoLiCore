import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { bwrapSandbox, checkRenderer, findProgram, runProcess, type Launch } from './render.js';
import { seccompProgramFor } from './seccomp.js';

// 真的沙箱（ADR-0034）：本机有 bwrap、slirp4netns 并且是有规则的架构时，在照渲染的样子建的沙箱里（obscura 换成
// /usr/bin/sh）装上 seccomp 规则，看再建用户命名空间、另几类提权入口挡住了，普通的命令和子进程、线程照常。不访问外网。
// 缺了哪样就跳过

const path = process.env.PATH ?? '';
const bwrap = findProgram('bwrap', path);
const slirp4netns = findProgram('slirp4netns', path);
const seccomp = seccompProgramFor();
const ready = bwrap !== undefined && slirp4netns !== undefined && seccomp !== undefined;
const python = existsSync('/usr/bin/python3');
const x86 = process.arch === 'x64';

// 外来的系统调用入口（只在 x86_64 上有）：x32 的号（0x40000000 | 39，x32 的 getpid）、i386 的 int 0x80（mmap 一段
// mov eax,20; int 0x80; ret，20 是 i386 的 getpid）。各在子进程里发：规则把发的进程整个杀掉（SIGSYS，31），不连累别的
const foreign = `
import ctypes, mmap, os
libc = ctypes.CDLL(None, use_errno=True)
def x32():
    return libc.syscall(ctypes.c_long(0x40000000 | 39))
def int80():
    code = bytes([0xb8, 20, 0, 0, 0, 0xcd, 0x80, 0xc3])
    m = mmap.mmap(-1, 4096, prot=mmap.PROT_READ | mmap.PROT_WRITE | mmap.PROT_EXEC)
    m.write(code)
    return ctypes.CFUNCTYPE(ctypes.c_int)(ctypes.addressof(ctypes.c_char.from_buffer(m)))()
def in_child(name, fn):
    pid = os.fork()
    if pid == 0:
        try:
            print(name, 'ok' if fn() == os.getpid() else 'other', flush=True)
        finally:
            os._exit(0)
    _, status = os.waitpid(pid, 0)
    if os.WIFSIGNALED(status):
        print(name, 'killed=%d' % os.WTERMSIG(status), flush=True)
in_child('x32', x32)
in_child('int80', int80)
`;

// 直接发系统调用（照本机的号）：clone 带和不带 CLONE_NEWUSER、unshare(0)、clone3；另挡的几类提权入口（参数是能成的
// 那种：不装规则时 io_uring_setup、userfaultfd（只管用户态的）、keyctl、add_key 在本机能成；io_uring_enter、
// io_uring_register 传 fd -1，不装规则时是 EBADF、EINVAL 这类，和 EPERM 分得开）；再建一个线程。传给内核的缓冲区
// 留在 keep 里，免得只拿了地址、对象先被回收
const syscalls = `
import ctypes, os, threading
libc = ctypes.CDLL(None, use_errno=True)
clone, unshare, clone3 = {'x86_64': (56, 272, 435), 'aarch64': (220, 97, 435)}[os.uname().machine]
def call(nr, *args):
    ctypes.set_errno(0)
    r = libc.syscall(ctypes.c_long(nr), *[ctypes.c_long(a) for a in args])
    return r, ctypes.get_errno()
def fork_with(flags):
    r, e = call(clone, flags, 0, 0, 0, 0)
    if r == 0:
        os._exit(0)
    if r > 0:
        os.waitpid(r, 0)
        return 'ok'
    return 'errno=%d' % e
print('clone-newuser', fork_with(0x10000000 | 17))
print('clone-plain', fork_with(17))
r, e = call(unshare, 0)
print('unshare0', 'ok' if r == 0 else 'errno=%d' % e)
r, e = call(clone3, 0, 0)
print('clone3', 'errno=%d' % e)
extra = {'x86_64': dict(io_uring_setup=425, io_uring_enter=426, io_uring_register=427, userfaultfd=323,
                        bpf=321, perf_event_open=298, keyctl=250, add_key=248, request_key=249),
         'aarch64': dict(io_uring_setup=425, io_uring_enter=426, io_uring_register=427, userfaultfd=282,
                         bpf=280, perf_event_open=241, keyctl=219, add_key=217, request_key=218)}[os.uname().machine]
def result(nr, *args):
    r, e = call(nr, *args)
    return 'ok' if r >= 0 else 'errno=%d' % e
keep = []
def buf(data):
    b = ctypes.create_string_buffer(data)
    keep.append(b)
    return ctypes.addressof(b)
params = ctypes.create_string_buffer(120)
attr = ctypes.create_string_buffer(128)
ctypes.memmove(attr, (ctypes.c_uint32 * 2)(1, 128), 8)
print('io_uring_setup', result(extra['io_uring_setup'], 1, ctypes.addressof(params)))
print('io_uring_enter', result(extra['io_uring_enter'], -1, 0, 0, 0, 0, 0))
print('io_uring_register', result(extra['io_uring_register'], -1, 0, 0, 0))
print('userfaultfd', result(extra['userfaultfd'], 1))
print('bpf', result(extra['bpf'], 0, 0, 0))
print('perf_event_open', result(extra['perf_event_open'], ctypes.addressof(attr), 0, -1, -1, 0))
print('keyctl', result(extra['keyctl'], 0, -3, 0))
print('add_key', result(extra['add_key'], buf(b'user'), buf(b'luoli-test'), buf(b'v'), 1, -3))
print('request_key', result(extra['request_key'], buf(b'user'), buf(b'luoli-none'), 0, 0))
t = threading.Thread(target=lambda: print('thread', 'ok'))
t.start()
t.join()
`;

const script = `
unshare -U true 2>/dev/null; echo "unshare-user $?"
unshare --mount true 2>/dev/null; echo "unshare-mount $?"
sh -c 'echo child ok'
${python ? `python3 - <<'PY'\n${syscalls}\nPY` : ''}
${python && x86 ? `python3 - <<'PY'\n${foreign}\nPY` : ''}
`;

/** 「名字 结果」一行一项 */
function linesOf(text: string): Map<string, string> {
  return new Map(
    text
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const [name = '', ...rest] = line.split(' ');
        return [name, rest.join(' ')] as const;
      }),
  );
}

// 先在本机（沙箱外、没有规则）探一下：能不能建用户命名空间（Ubuntu 24.04 这类机器默认不许普通用户建，沙箱里也就
// 建不了，对照没有意义：跳过），x32 的号、int 0x80 能不能用（内核没开这两种兼容时发了也不成，规则杀不杀看不出来）
const userns =
  ready && spawnSync('unshare', ['-U', 'true'], { stdio: 'ignore', timeout: 5000 }).status === 0;
const foreignOnHost =
  ready && python && x86
    ? linesOf(
        spawnSync('python3', ['-'], { input: foreign, encoding: 'utf8', timeout: 5000 }).stdout ??
          '',
      )
    : new Map<string, string>();
const foreignWorks = ['x32', 'int80'].filter((name) => foreignOnHost.get(name) === 'ok');

/** 在沙箱里跑那一段；withFilter 为假时去掉规则（对照：确认挡住的是规则，不是别的） */
async function runInSandbox(withFilter: boolean): Promise<Map<string, string>> {
  const launch: Launch = bwrapSandbox({
    bwrap: bwrap!,
    slirp4netns: slirp4netns!,
    obscura: '/usr/bin/sh',
    seccomp: seccomp!,
  })(['-c', script]);
  if (!withFilter) {
    const at = launch.args.indexOf('--seccomp');
    launch.args.splice(at, 2);
    delete launch.seccomp;
  }
  const result = await runProcess(launch, {
    signal: new AbortController().signal,
    timeoutMs: 10_000,
    maxOutputBytes: 1 << 16,
  });
  expect(result).toMatchObject({ kind: 'exited', code: 0 });
  return linesOf(result.kind === 'exited' ? result.stdout.toString('utf8') : '');
}

/** 另挡的几类提权入口 */
const extraCalls = [
  'io_uring_setup',
  'io_uring_enter',
  'io_uring_register',
  'userfaultfd',
  'bpf',
  'perf_event_open',
  'keyctl',
  'add_key',
  'request_key',
];

describe.skipIf(!ready)('真的沙箱里装上 seccomp 规则', () => {
  it('再建用户命名空间失败（unshare -U、clone 带 CLONE_NEWUSER），别的命名空间也建不了；另挡的几类提权入口都是 EPERM；外来的系统调用入口把进程杀掉；子进程、线程照常', async () => {
    const lines = await runInSandbox(true);

    expect(lines.get('unshare-user')).not.toBe('0');
    expect(lines.get('unshare-mount')).not.toBe('0');
    expect(lines.get('child')).toBe('ok');
    if (python) {
      expect(lines.get('clone-newuser')).toBe('errno=1');
      expect(lines.get('unshare0')).toBe('errno=1');
      expect(lines.get('clone3')).toBe('errno=38');
      expect(lines.get('clone-plain')).toBe('ok');
      expect(lines.get('thread')).toBe('ok');
      for (const name of extraCalls) {
        expect([name, lines.get(name)]).toEqual([name, 'errno=1']);
      }
      for (const name of foreignWorks) {
        expect([name, lines.get(name)]).toEqual([name, 'killed=31']);
      }
    }
  });

  it.skipIf(!userns)(
    '对照：不装规则时沙箱里能再建用户命名空间，另挡的那几样不是 EPERM，外来的入口能用（挡住的是规则）',
    async () => {
      const lines = await runInSandbox(false);

      expect(lines.get('unshare-user')).toBe('0');
      if (python) {
        expect(lines.get('clone-newuser')).toBe('ok');
        // 另挡的几样里，不装规则时本机能成的（别的机器上 io_uring、bpf、perf 可能被系统设置关掉，只看这几样）
        expect(lines.get('userfaultfd')).toBe('ok');
        expect(lines.get('keyctl')).toBe('ok');
        expect(lines.get('add_key')).toBe('ok');
        // fd -1 时内核自己回的错（EBADF、EINVAL，看内核的版本），不是规则回的 EPERM
        expect(lines.get('io_uring_enter')).toMatch(/^errno=(?!1$)\d+$/);
        expect(lines.get('io_uring_register')).toMatch(/^errno=(?!1$)\d+$/);
        for (const name of foreignWorks) expect([name, lines.get(name)]).toEqual([name, 'ok']);
      }
    },
  );
});

describe.skipIf(!ready)('真的沙箱里页面脚本的时区（ADR-0034）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'luoli-sandbox-tz-'));
  const originalTz = process.env.TZ;
  afterEach(() => {
    if (originalTz === undefined) delete process.env.TZ;
    else process.env.TZ = originalTz;
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('沙箱里的 TZ 是核心服务此刻的时区：查的时候是当时的，改了进程的时区以后再启动用新的', async () => {
    // 假的 obscura：--version 的那一行带上沙箱里的 TZ
    writeFileSync(join(dir, 'obscura'), '#!/bin/sh\necho "obscura $TZ"\n');
    chmodSync(join(dir, 'obscura'), 0o755);
    process.env.TZ = 'Asia/Tokyo';
    const check = await checkRenderer({
      path: `${dir}:${path}`,
      signal: AbortSignal.timeout(10_000),
    });
    expect(check).toMatchObject({ ok: true, version: 'obscura Asia/Tokyo' });
    if (!check.ok) return;

    process.env.TZ = 'America/New_York';
    const result = await runProcess(check.sandbox(['--version']), {
      signal: AbortSignal.timeout(10_000),
      timeoutMs: 10_000,
      maxOutputBytes: 1 << 16,
    });
    expect(result).toMatchObject({ kind: 'exited', code: 0 });
    expect(result.kind === 'exited' && result.stdout.toString('utf8')).toBe(
      'obscura America/New_York\n',
    );
  });
});
