import { describe, expect, it } from 'vitest';
import {
  CLONE_NEWUSER,
  ENOSYS,
  EPERM,
  SECCOMP_RET_ALLOW,
  SECCOMP_RET_ERRNO,
  SECCOMP_RET_KILL_PROCESS,
  seccompArchOf,
  seccompProgram,
  seccompProgramFor,
  type SeccompArch,
} from './seccomp.js';

// 浏览器渲染的沙箱的 seccomp 规则（ADR-0034）：用测试里的 classic BPF 解释器跑编好的规则，喂各种 (架构, 号, 参数)，
// 看放行、EPERM、ENOSYS、杀掉。常量照内核头文件另写一份，不从被测的模块里取

const AUDIT_ARCH_X86_64 = 0xc000003e;
const AUDIT_ARCH_I386 = 0x40000003;
const AUDIT_ARCH_AARCH64 = 0xc00000b7;
const AUDIT_ARCH_ARM = 0x40000028;
const X32 = 0x40000000;
const SIGCHLD = 17;
// 建线程时 glibc 给 clone 的 flags（CLONE_VM | CLONE_FS | CLONE_FILES | CLONE_SIGHAND | CLONE_THREAD |
// CLONE_SYSVSEM | CLONE_SETTLS | CLONE_PARENT_SETTID | CLONE_CHILD_CLEARTID）
const threadFlags = 0x3d0f00;
const CLONE_NEWNS = 0x00020000;
const CLONE_NEWNET = 0x40000000;
const CLONE_NEWPID = 0x20000000;

/** 照 linux/seccomp.h 的 struct seccomp_data（小端）排好的 64 字节 */
function seccompData(arch: number, nr: number, args: bigint[] = []): Buffer {
  const data = Buffer.alloc(64);
  data.writeInt32LE(nr, 0);
  data.writeUInt32LE(arch, 4);
  data.writeBigUInt64LE(0x401000n, 8);
  args.forEach((arg, i) => data.writeBigUInt64LE(BigInt.asUintN(64, arg), 16 + i * 8));
  return data;
}

/**
 * 一个只认 seccomp 允许的那几种指令的 classic BPF 解释器（照内核的 seccomp_check_filter 和 bpf 的语义）：
 * 读 seccomp_data 里对齐的 32 位、常数比较的跳转（只往前）、返回常数；跑出界、不认识的指令都抛错
 */
function run(program: Buffer, data: Buffer): number {
  expect(program.length % 8).toBe(0);
  const count = program.length / 8;
  expect(count).toBeGreaterThan(0);
  expect(count).toBeLessThanOrEqual(4096);
  let a = 0;
  for (let pc = 0; pc < count;) {
    const code = program.readUInt16LE(pc * 8);
    const jt = program.readUInt8(pc * 8 + 2);
    const jf = program.readUInt8(pc * 8 + 3);
    const k = program.readUInt32LE(pc * 8 + 4);
    const next = (offset: number) => {
      const target = pc + 1 + offset;
      if (target >= count) throw new Error(`第 ${pc} 条跳出了程序`);
      return target;
    };
    switch (code) {
      case 0x20: // ld [k]
        if (k % 4 !== 0 || k + 4 > 64) throw new Error(`第 ${pc} 条读的位置不对：${k}`);
        a = data.readUInt32LE(k);
        pc = next(0);
        break;
      case 0x15: // jeq #k
        pc = next(a === k ? jt : jf);
        break;
      case 0x35: // jge #k（无符号）
        pc = next(a >= k ? jt : jf);
        break;
      case 0x45: // jset #k
        pc = next((a & k) >>> 0 !== 0 ? jt : jf);
        break;
      case 0x06: // ret #k
        return k;
      default:
        throw new Error(`第 ${pc} 条是不认识的指令 0x${code.toString(16)}`);
    }
  }
  throw new Error('程序没有返回就结束了');
}

const allow = SECCOMP_RET_ALLOW;
const eperm = (SECCOMP_RET_ERRNO | EPERM) >>> 0;
const enosys = (SECCOMP_RET_ERRNO | ENOSYS) >>> 0;
const kill = SECCOMP_RET_KILL_PROCESS;

describe('内核认的常量', () => {
  it('返回值、errno 照内核头文件', () => {
    expect(allow).toBe(0x7fff0000);
    expect(eperm).toBe(0x00050001);
    expect(enosys).toBe(0x00050026);
    expect(kill).toBe(0x80000000);
    expect(CLONE_NEWUSER).toBe(0x10000000);
  });
});

describe.each<{
  arch: SeccompArch;
  audit: number;
  nr: { clone: number; unshare: number; clone3: number; read: number; mount: number };
  /** 另挡的几样：io_uring 三个、userfaultfd、bpf、perf_event_open、keyctl、add_key、request_key */
  blocked: Record<string, number>;
  foreign: number[];
}>([
  {
    arch: 'x64',
    audit: AUDIT_ARCH_X86_64,
    // asm/unistd_64.h
    nr: { clone: 56, unshare: 272, clone3: 435, read: 0, mount: 165 },
    blocked: {
      io_uring_setup: 425,
      io_uring_enter: 426,
      io_uring_register: 427,
      userfaultfd: 323,
      bpf: 321,
      perf_event_open: 298,
      keyctl: 250,
      add_key: 248,
      request_key: 249,
    },
    foreign: [AUDIT_ARCH_I386, AUDIT_ARCH_AARCH64, AUDIT_ARCH_ARM, 0],
  },
  {
    arch: 'arm64',
    audit: AUDIT_ARCH_AARCH64,
    // asm-generic/unistd.h
    nr: { clone: 220, unshare: 97, clone3: 435, read: 63, mount: 40 },
    blocked: {
      io_uring_setup: 425,
      io_uring_enter: 426,
      io_uring_register: 427,
      userfaultfd: 282,
      bpf: 280,
      perf_event_open: 241,
      keyctl: 219,
      add_key: 217,
      request_key: 218,
    },
    foreign: [AUDIT_ARCH_ARM, AUDIT_ARCH_X86_64, AUDIT_ARCH_I386, 0],
  },
])('$arch 的规则', ({ arch, audit, nr, blocked, foreign }) => {
  const program = seccompProgram(arch);
  const call = (number: number, args: bigint[] = [], on = audit) =>
    run(program, seccompData(on, number, args));

  it('unshare：任何 flags 都回 EPERM（0、CLONE_NEWUSER、只建挂载命名空间、全部）', () => {
    for (const flags of [0n, BigInt(CLONE_NEWUSER), BigInt(CLONE_NEWNS), 0xffffffffn, -1n]) {
      expect(call(nr.unshare, [flags])).toBe(eperm);
    }
  });

  it('clone：flags 带 CLONE_NEWUSER 时 EPERM，不带时放行（fork、建线程、别的命名空间）', () => {
    expect(call(nr.clone, [BigInt(SIGCHLD)])).toBe(allow);
    expect(call(nr.clone, [BigInt(threadFlags)])).toBe(allow);
    expect(call(nr.clone, [BigInt(CLONE_NEWNS | CLONE_NEWNET | CLONE_NEWPID | SIGCHLD)])).toBe(
      allow,
    );
    expect(call(nr.clone, [BigInt(CLONE_NEWUSER | SIGCHLD)])).toBe(eperm);
    expect(call(nr.clone, [BigInt(CLONE_NEWUSER | threadFlags)])).toBe(eperm);
    expect(call(nr.clone, [0xffffffffn])).toBe(eperm);
    // 只看低 32 位：高 32 位里有同一个位不算
    expect(call(nr.clone, [BigInt(CLONE_NEWUSER) << 32n])).toBe(allow);
    expect(call(nr.clone, [(BigInt(CLONE_NEWUSER) << 32n) | BigInt(CLONE_NEWUSER)])).toBe(eperm);
    // 别的参数里有这个位不算
    expect(call(nr.clone, [BigInt(SIGCHLD), BigInt(CLONE_NEWUSER), BigInt(CLONE_NEWUSER)])).toBe(
      allow,
    );
  });

  it('另几类提权入口（照 Docker 默认规则）：io_uring、userfaultfd、bpf、perf_event_open、密钥环，任何参数都回 EPERM', () => {
    for (const [name, number] of Object.entries(blocked)) {
      for (const args of [[], [0n], [1n, 2n, 3n], [-1n, -1n, -1n, -1n, -1n, -1n]]) {
        expect([name, call(number, args)]).toEqual([name, eperm]);
      }
    }
    // 挨着的号不受影响（clone、unshare、clone3 和另挡的那几样除外）
    const special = new Set([nr.clone, nr.unshare, nr.clone3, ...Object.values(blocked)]);
    const neighbours = Object.values(blocked)
      .flatMap((number) => [number - 1, number + 1])
      .filter((number) => !special.has(number));
    expect(neighbours.length).toBeGreaterThan(5);
    for (const number of neighbours) expect([number, call(number)]).toEqual([number, allow]);
  });

  it('clone3：一律 ENOSYS（参数在内存里看不到；glibc 会退回 clone）', () => {
    expect(call(nr.clone3, [0x1000n, 88n])).toBe(enosys);
    expect(call(nr.clone3, [])).toBe(enosys);
  });

  it('别的系统调用放行（read、mount 等；没有能力的 mount 由内核自己拒）', () => {
    for (const number of [nr.read, nr.mount, 1, 2, 3, 60, 231, 400, 434, 436, 500]) {
      if ([nr.clone, nr.unshare, nr.clone3, ...Object.values(blocked)].includes(number)) continue;
      expect([number, call(number, [BigInt(CLONE_NEWUSER)])]).toEqual([number, allow]);
    }
  });

  it('架构不是本机的：一律杀掉，连放行的号也是（i386、AArch32、另一种 64 位、0）', () => {
    for (const other of foreign) {
      for (const number of [nr.read, nr.unshare, nr.clone, 0, 11, 120, 310]) {
        expect(call(number, [0n], other)).toBe(kill);
      }
    }
  });

  if (arch === 'x64') {
    it('x86_64 上带 x32 位的号（x32 ABI）：杀掉，不当成 unshare、clone 放过去；-1 照常', () => {
      for (const number of [X32 | nr.unshare, X32 | nr.clone, X32 | nr.read, X32, 0x7fffffff]) {
        expect(call(number, [BigInt(CLONE_NEWUSER)])).toBe(kill);
      }
      // 负的号（高位都是 1）也大于 x32 位
      expect(call(-2)).toBe(kill);
      expect(call(-1)).toBe(allow);
    });
  } else {
    it('ARM64 没有 x32：带 0x40000000 位的号照「别的系统调用」放行', () => {
      expect(call(X32 | nr.unshare)).toBe(allow);
      expect(call(-1)).toBe(allow);
    });
  }
});

describe('按本机选规则', () => {
  it('x86_64、ARM64（小端）有规则；别的架构、大端没有', () => {
    expect(seccompArchOf('x64', 'LE')).toBe('x64');
    expect(seccompArchOf('arm64', 'LE')).toBe('arm64');
    for (const arch of ['ia32', 'arm', 'riscv64', 'ppc64', 's390x', 'loong64', 'mips64el']) {
      expect(seccompArchOf(arch, 'LE')).toBeUndefined();
      expect(seccompProgramFor(arch, 'LE')).toBeUndefined();
    }
    expect(seccompArchOf('arm64', 'BE')).toBeUndefined();
    expect(seccompProgramFor('x64', 'LE')).toEqual(seccompProgram('x64'));
    expect(seccompProgram('x64')).not.toEqual(seccompProgram('arm64'));
  });
});
