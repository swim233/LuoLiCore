import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { bwrapSandbox, findProgram, runProcess, type Launch } from './render.js';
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

// 直接发系统调用（照本机的号）：clone 带和不带 CLONE_NEWUSER、unshare(0)、clone3；另挡的几类提权入口（参数是能成的
// 那种：不装规则时 io_uring_setup、userfaultfd（只管用户态的）、keyctl 在本机能成）；再建一个线程
const syscalls = `
import ctypes, os, threading
libc = ctypes.CDLL(None, use_errno=True)
clone, unshare, clone3 = {'x86_64': (56, 272, 435), 'aarch64': (220, 97, 435)}[os.uname().machine]
def call(nr, *args):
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
extra = {'x86_64': dict(io_uring_setup=425, userfaultfd=323, bpf=321, perf_event_open=298, keyctl=250,
                        add_key=248, request_key=249),
         'aarch64': dict(io_uring_setup=425, userfaultfd=282, bpf=280, perf_event_open=241, keyctl=219,
                         add_key=217, request_key=218)}[os.uname().machine]
def result(nr, *args):
    r, e = call(nr, *args)
    return 'ok' if r >= 0 else 'errno=%d' % e
buf = lambda data: ctypes.addressof(ctypes.create_string_buffer(data))
params = ctypes.create_string_buffer(120)
attr = ctypes.create_string_buffer(128)
ctypes.memmove(attr, (ctypes.c_uint32 * 2)(1, 128), 8)
print('io_uring_setup', result(extra['io_uring_setup'], 1, ctypes.addressof(params)))
print('userfaultfd', result(extra['userfaultfd'], 1))
print('bpf', result(extra['bpf'], 0, 0, 0))
print('perf_event_open', result(extra['perf_event_open'], ctypes.addressof(attr), 0, -1, -1, 0))
print('keyctl', result(extra['keyctl'], 0, -3, 0))
print('add_key', result(extra['add_key'], buf(b'user'), buf(b'k'), buf(b'v'), 1, -3))
print('request_key', result(extra['request_key'], buf(b'user'), buf(b'nope'), 0, 0))
t = threading.Thread(target=lambda: print('thread', 'ok'))
t.start()
t.join()
`;

const script = `
unshare -U true 2>/dev/null; echo "unshare-user $?"
unshare --mount true 2>/dev/null; echo "unshare-mount $?"
sh -c 'echo child ok'
${python ? `python3 - <<'PY'\n${syscalls}\nPY` : ''}
`;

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
  const text = result.kind === 'exited' ? result.stdout.toString('utf8') : '';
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

describe.skipIf(!ready)('真的沙箱里装上 seccomp 规则', () => {
  it('再建用户命名空间失败（unshare -U、clone 带 CLONE_NEWUSER），别的命名空间也建不了；另挡的几类提权入口都是 EPERM；子进程、线程照常', async () => {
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
      for (const name of [
        'io_uring_setup',
        'userfaultfd',
        'bpf',
        'perf_event_open',
        'keyctl',
        'add_key',
        'request_key',
      ]) {
        expect([name, lines.get(name)]).toEqual([name, 'errno=1']);
      }
    }
  });

  it('对照：不装规则时沙箱里能再建用户命名空间（挡住的是规则）', async () => {
    const lines = await runInSandbox(false);

    expect(lines.get('unshare-user')).toBe('0');
    if (python) {
      expect(lines.get('clone-newuser')).toBe('ok');
      // 另挡的几样里，不装规则时本来就能成的（别的机器上 io_uring 可能被系统设置关掉，只看这两样）
      expect(lines.get('userfaultfd')).toBe('ok');
      expect(lines.get('keyctl')).toBe('ok');
    }
  });
});
