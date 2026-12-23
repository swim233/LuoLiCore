import type { ToolSkipped } from '../types.js';

// 她自己查的次数（见 arrange.ts）：哪些工具算、最多几次、没有执行时代替结果的两句话，和从存着的结果里认出它们。
// 单独一份：摘要、历史、「此刻」、对话的流都要认，不该为它去引整个 worker

/** 她自己查的工具：在线搜索、抓取网页（插件注册的，照名字认） */
export const lookups: ReadonlySet<string> = new Set(['web_search', 'fetch']);

/** 一次回复里她自己合计最多查几次 */
export const lookupsPerReply = 3;

/**
 * 已经查满了，代替结果交给她的（用户审过的字，.grill/worker/final.md）。这两句进历史，被拦下的调用就靠它们认：改字时
 * 旧的说法也要继续认得
 */
export const lookupsSpent = (limit: number) =>
  `本次回复自行搜索、读取网页已达 ${limit} 次上限，此次未执行。仍需查询的部分请用 run_worker 分派，并在工作说明中写明已查到的内容。`;

/** 还没有查满、这一步一起发出的会超出，整步都不执行（用户审过的字，.handoff/worker/step-10/spec.md） */
export const lookupsOver = (limit: number) =>
  `本次回复最多自行搜索、读取网页 ${limit} 次，这一步会超出上限，均未执行。请用 run_worker 分派，并在工作说明中写明已查到的内容。`;

/**
 * 这次调用是不是被拦下、没有执行：结果整个就是上面某一句才算，网页里恰好写着它的不算。次数从句子里取，以后改了上限，以前的
 * 记录写的仍是当时的数
 */
export function skippedLookup(tool: string, output: unknown): ToolSkipped | undefined {
  if (!lookups.has(tool) || typeof output !== 'string') return undefined;
  const limit = Number(/\d+/.exec(output)?.[0]);
  return [lookupsSpent, lookupsOver].some((text) => output === text(limit)) ? { limit } : undefined;
}
