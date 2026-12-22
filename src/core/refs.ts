import { randomBytes } from 'node:crypto';

/**
 * 编号（ADR-0019）：任务和记忆给模型、给人看的编号，6 位小写十六进制，随机生成后存进库里。
 * 库里存的不带 `#`，给模型、给人看时前面加 `#`（`#a3f9c2`）
 */

/** 一个随机的编号：6 位小写十六进制，不带 `#` */
export function newRef(): string {
  return randomBytes(3).toString('hex');
}

/** 编号写成给人看的样子：前面加 `#` */
export function formatRef(ref: string): string {
  return `#${ref}`;
}

/**
 * 把别人填的字认成编号：前后空白不算，带不带一个 `#`、大写小写都认，认出来的是 6 位小写；
 * 认不出时为 undefined
 */
export function parseRef(text: string): string | undefined {
  const match = /^#?([0-9a-f]{6})$/i.exec(text.trim());
  return match ? match[1]!.toLowerCase() : undefined;
}

/** 生成编号时最多试几次：每次撞上已用的就重新生成 */
const refAttempts = 20;

/**
 * 用 generate 生成一个 taken 说没用过的编号；连着撞上 refAttempts 次时抛错。存储和核心服务的 workers.db 用，
 * generate 在测试里可以换成可控的
 */
export function pickRef(generate: () => string, taken: (ref: string) => boolean): string {
  for (let attempt = 0; attempt < refAttempts; attempt++) {
    const ref = generate();
    if (!taken(ref)) return ref;
  }
  throw new Error(`生成编号失败：连续 ${refAttempts} 次与已有的编号重复`);
}
