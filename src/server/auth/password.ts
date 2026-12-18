import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto';

// 登录的密码（ADR-0034）：只存 scrypt 的哈希。存成带参数的一串，以后改参数时旧的照样能验

/** 密码至少多少个字符（按码点数）；不要求字符种类 */
export const minPasswordChars = 12;

/** 够不够长：按码点数，不去首尾空白 */
export function passwordLongEnough(password: string): boolean {
  return [...password].length >= minPasswordChars;
}

/** scrypt 的参数：N 是 2 的幂 */
export type ScryptParams = { N: number; r: number; p: number };

/**
 * 新设的密码用的参数：N = 2^16、r = 8 要 64 MiB 内存，在开发机上验一次约 100 毫秒（云服务器上慢一些，仍在
 * 200 毫秒上下）。核心服务里一次只验一个（见 service.ts）
 */
export const defaultScryptParams: ScryptParams = { N: 2 ** 16, r: 8, p: 1 };

const saltBytes = 16;
const keyBytes = 32;

/**
 * 存的格式：`scrypt$N=65536,r=8,p=1$盐$哈希`，盐和哈希是 base64url（不带 =）。验的时候照这一串里的参数算，
 * 所以改了 defaultScryptParams 以后旧的照样能验
 */
export async function hashPassword(
  password: string,
  params: ScryptParams = defaultScryptParams,
): Promise<string> {
  const salt = randomBytes(saltBytes);
  const key = await derive(password, salt, keyBytes, params);
  return `scrypt$N=${params.N},r=${params.r},p=${params.p}$${salt.toString('base64url')}$${key.toString('base64url')}`;
}

/** 密码对不对。存的那一串认不出来（格式不对、参数超出范围）时为 false，不抛错 */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parsed = parseStored(stored);
  if (!parsed) return false;
  const key = await derive(password, parsed.salt, parsed.key.length, parsed.params);
  return timingSafeEqual(key, parsed.key);
}

/** 存的那一串里的参数、盐、哈希；认不出来时 undefined。参数有上限：库被改坏了也不至于把内存吃光 */
function parseStored(
  stored: string,
): { params: ScryptParams; salt: Buffer; key: Buffer } | undefined {
  const match = /^scrypt\$N=(\d+),r=(\d+),p=(\d+)\$([\w-]+)\$([\w-]+)$/.exec(stored);
  if (!match) return undefined;
  const [N, r, p] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const powerOfTwo = N >= 2 && (N & (N - 1)) === 0;
  if (!powerOfTwo || N > 2 ** 20 || r < 1 || r > 32 || p < 1 || p > 16) return undefined;
  if (128 * N * r > 512 * 1024 * 1024) return undefined;
  const salt = Buffer.from(match[4]!, 'base64url');
  const key = Buffer.from(match[5]!, 'base64url');
  if (salt.length < 8 || key.length < 16 || key.length > 64) return undefined;
  return { params: { N, r, p }, salt, key };
}

function derive(
  password: string,
  salt: Buffer,
  length: number,
  { N, r, p }: ScryptParams,
): Promise<Buffer> {
  // Node 默认的内存上限（32 MiB）正好挡住 N = 2^15、r = 8：照参数给足
  const options: ScryptOptions = { N, r, p, maxmem: 256 * N * r };
  return new Promise((resolve, reject) => {
    scrypt(password.normalize('NFC'), salt, length, options, (error, key) =>
      error ? reject(error) : resolve(key),
    );
  });
}
