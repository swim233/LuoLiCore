import { endianness } from 'node:os';

// 浏览器渲染的沙箱的 seccomp 规则（ADR-0034）：挡住沙箱里再建用户命名空间（另挡几类常见的提权入口，见第 3 条）。
// bwrap 挡用户命名空间的选项（--disable-userns）和 slirp4netns 接网络的方式冲突，用不上；近几年常见的内核提权多从
// 「建一个自己说了算的用户命名空间」进（攻破 obscura 的 V8 再接一个内核漏洞，就是主机的 root）。照 flatpak 的做法手写一段 classic BPF，经 bwrap 的 --seccomp
// 装上：只管沙箱里的进程，bwrap 自己建命名空间、slirp4netns 接进来不受影响。不用 libseccomp，不加依赖。
//
// 规则（按先后）：
// 1. 架构不是本机的（x86_64 上用 int 0x80 走 i386 的、ARM64 上走 AArch32 的）：杀掉进程。x86_64 上系统调用号带
//    x32 位（0x40000000）的同样杀掉（-1 除外，照 libseccomp）。obscura 只用本机的 ABI，走别的 ABI 的只能是攻进来
//    的代码：杀掉比回 EPERM 让它接着试别的路更稳；libseccomp 对外来架构默认也是杀掉
// 2. unshare：一律回 EPERM（沙箱里用不着；别的命名空间没有能力也建不了，挡住全部最简单）
// 3. 另几类常见的提权入口（用户定的，照 Docker 默认规则）：io_uring 的三个、userfaultfd、bpf、perf_event_open、
//    内核密钥环的三个（keyctl、add_key、request_key）：一律回 EPERM。obscura 用不着，内核漏洞常从这几处进
// 4. clone3：一律回 ENOSYS（参数在内存里，BPF 看不到 flags；glibc 拿到 ENOSYS 会退回 clone）
// 5. clone：flags（第一个参数的低 32 位）带 CLONE_NEWUSER 时回 EPERM，别的照常（建线程、fork 要用）
// 6. 其余放行

/** 有规则的架构（Node 的 process.arch 的叫法） */
export type SeccompArch = 'x64' | 'arm64';

/** 各架构的常量（照内核头文件：linux/audit.h、asm/unistd_64.h、asm-generic/unistd.h） */
export const seccompArches = {
  x64: {
    /** AUDIT_ARCH_X86_64 = EM_X86_64 (62) | __AUDIT_ARCH_64BIT | __AUDIT_ARCH_LE */
    audit: 0xc000003e,
    nr: { clone: 56, unshare: 272, clone3: 435 },
    /** 另挡的几样（第 3 条），照 asm/unistd_64.h */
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
    /** x32 ABI 的系统调用号带的位（__X32_SYSCALL_BIT） */
    x32Bit: 0x40000000,
  },
  arm64: {
    /** AUDIT_ARCH_AARCH64 = EM_AARCH64 (183) | __AUDIT_ARCH_64BIT | __AUDIT_ARCH_LE */
    audit: 0xc00000b7,
    nr: { clone: 220, unshare: 97, clone3: 435 },
    /** 照 asm-generic/unistd.h */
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
    x32Bit: undefined,
  },
} as const;

export const CLONE_NEWUSER = 0x10000000;
export const EPERM = 1;
export const ENOSYS = 38;
export const SECCOMP_RET_ALLOW = 0x7fff0000;
export const SECCOMP_RET_ERRNO = 0x00050000;
export const SECCOMP_RET_KILL_PROCESS = 0x80000000;

/**
 * 本机有没有规则：x86_64、ARM64，并且是小端（大端的 ARM64 审计架构号不同，参数的低 32 位也不在同一处；没人这样跑）。
 * 没有时 undefined：这时不渲染
 */
export function seccompArchOf(
  arch: string = process.arch,
  byteOrder: string = endianness(),
): SeccompArch | undefined {
  if (byteOrder !== 'LE') return undefined;
  return arch === 'x64' || arch === 'arm64' ? arch : undefined;
}

// classic BPF 的指令（linux/bpf_common.h）
const BPF_LD_W_ABS = 0x20; // BPF_LD | BPF_W | BPF_ABS：A = seccomp_data 里 k 处的 32 位
const BPF_JEQ_K = 0x15; // BPF_JMP | BPF_JEQ | BPF_K：A == k
const BPF_JGE_K = 0x35; // BPF_JMP | BPF_JGE | BPF_K：A >= k（无符号）
const BPF_JSET_K = 0x45; // BPF_JMP | BPF_JSET | BPF_K：A & k 不为 0
const BPF_RET_K = 0x06; // BPF_RET | BPF_K：返回 k

// struct seccomp_data 里各项的位置（小端）：nr、arch、instruction_pointer、args[6]
const offsetNr = 0;
const offsetArch = 4;
/** args[0] 的低 32 位 */
const offsetArg0Low = 16;

type Target = string | undefined;
type Step =
  | { label: string }
  | { code: number; k: number; then?: Target; else?: Target }
  | { code: number; k: number };

const load = (offset: number): Step => ({ code: BPF_LD_W_ABS, k: offset });
/** 条件成立跳到 then、不成立跳到 else；没给的是下一条 */
const jump = (code: number, k: number, targets: { then?: string; else?: string }): Step => ({
  code,
  k,
  then: targets.then,
  else: targets.else,
});
const ret = (k: number): Step => ({ code: BPF_RET_K, k });

/**
 * 一个架构的规则，编成 bwrap --seccomp 要的样子：一串 struct sock_filter（每条 8 字节：u16 code、u8 jt、u8 jf、
 * u32 k，本机字节序，这里只有小端）
 */
export function seccompProgram(arch: SeccompArch): Buffer {
  const { audit, nr, blocked, x32Bit } = seccompArches[arch];
  const steps: Step[] = [
    load(offsetArch),
    jump(BPF_JEQ_K, audit, { else: 'kill' }),
    load(offsetNr),
    ...(x32Bit !== undefined ? [jump(BPF_JGE_K, x32Bit, { then: 'high' })] : []),
    jump(BPF_JEQ_K, nr.unshare, { then: 'eperm' }),
    ...Object.values(blocked).map((number) => jump(BPF_JEQ_K, number, { then: 'eperm' })),
    jump(BPF_JEQ_K, nr.clone3, { then: 'enosys' }),
    jump(BPF_JEQ_K, nr.clone, { else: 'allow' }),
    load(offsetArg0Low),
    jump(BPF_JSET_K, CLONE_NEWUSER, { then: 'eperm', else: 'allow' }),
    // 号不小于 x32 位的：-1（0xffffffff）照常（内核回 ENOSYS），别的是 x32 ABI，杀掉。BPF 只能往前跳，放在这里
    ...(x32Bit !== undefined
      ? [{ label: 'high' }, jump(BPF_JEQ_K, 0xffffffff, { then: 'allow', else: 'kill' })]
      : []),
    { label: 'allow' },
    ret(SECCOMP_RET_ALLOW),
    { label: 'eperm' },
    ret(SECCOMP_RET_ERRNO | EPERM),
    { label: 'enosys' },
    ret(SECCOMP_RET_ERRNO | ENOSYS),
    { label: 'kill' },
    ret(SECCOMP_RET_KILL_PROCESS),
  ];
  return assemble(steps);
}

/** 本机的规则；没有规则的架构时 undefined */
export function seccompProgramFor(
  arch: string = process.arch,
  byteOrder: string = endianness(),
): Buffer | undefined {
  const known = seccompArchOf(arch, byteOrder);
  return known && seccompProgram(known);
}

/** 标签换成相对的跳转（只能往前跳、最多 255 条），编成字节 */
function assemble(steps: readonly Step[]): Buffer {
  const labels = new Map<string, number>();
  const instructions: Array<Exclude<Step, { label: string }>> = [];
  for (const step of steps) {
    if ('label' in step) labels.set(step.label, instructions.length);
    else instructions.push(step);
  }
  const buffer = Buffer.alloc(instructions.length * 8);
  instructions.forEach((instruction, pc) => {
    const offset = (target: Target): number => {
      if (target === undefined) return 0;
      const at = labels.get(target);
      if (at === undefined) throw new Error(`seccomp 规则里没有标签 ${target}`);
      const distance = at - (pc + 1);
      if (distance < 0 || distance > 255) throw new Error(`seccomp 规则的跳转超出范围：${target}`);
      return distance;
    };
    const targets = instruction as { then?: Target; else?: Target };
    buffer.writeUInt16LE(instruction.code, pc * 8);
    buffer.writeUInt8(offset(targets.then), pc * 8 + 2);
    buffer.writeUInt8(offset(targets.else), pc * 8 + 3);
    buffer.writeUInt32LE(instruction.k >>> 0, pc * 8 + 4);
  });
  return buffer;
}
