import type { ChatLabels } from './labels';
import type { ChatEnded, ChatPart } from './types';

/* 一条消息从上到下分成几段（纯函数）：连着的思考和工具调用收成一段「过程」，连着的图片收成一段，文字、文件、用的项目自己画的各是一段。
   次序不变：先说一句、再调用工具、再接着说，就是文字、过程、文字三段。
   没有字的文字块、想完了却没有内容的思考不算，也不把两边断开。at 是这一段第一个块的序号：后面再来新的块，前面几段的 at 不变，当 key 用 */

type Part<K extends ChatPart['kind']> = Extract<ChatPart, { kind: K }>;
export type StepPart = Part<'think'> | Part<'tool'>;
export interface At<P> {
  p: P;
  at: number;
}
export type Segment =
  | { kind: 'steps'; at: number; items: At<StepPart>[] }
  | { kind: 'text'; at: number; items: At<Part<'text'>>[] }
  | { kind: 'images'; at: number; items: At<Part<'image'>>[] }
  | { kind: 'files'; at: number; p: Part<'files'> }
  | { kind: 'node'; at: number; p: Part<'node'> };

const blank = (p: ChatPart) =>
  (p.kind === 'text' && !p.text) || (p.kind === 'think' && !p.streaming && !p.text.trim());

export function segmentsOf(parts: readonly ChatPart[]): Segment[] {
  const out: Segment[] = [];
  const add = (kind: 'steps' | 'text' | 'images', item: At<ChatPart>) => {
    const last = out.at(-1);
    if (last?.kind === kind) (last.items as At<ChatPart>[]).push(item);
    else out.push({ kind, at: item.at, items: [item] } as Segment);
  };
  parts.forEach((p, at) => {
    if (blank(p)) return;
    if (p.kind === 'think' || p.kind === 'tool') add('steps', { p, at });
    else if (p.kind === 'text') add('text', { p, at });
    else if (p.kind === 'image') add('images', { p, at });
    else out.push({ kind: p.kind, at, p } as Segment);
  });
  return out;
}

/** 收起来的那一行写什么。live：消息还在往下出，而且这是最后一段：写正在做的那一步（做完了、下一步还没来时也留着它，不来回换） */
export function stepsLine(
  steps: readonly StepPart[],
  { live, ended, L }: { live: boolean; ended: ChatEnded; L: ChatLabels },
): { text: string; running: boolean } {
  const last = steps.at(-1);
  if (live && last)
    return {
      text:
        last.kind === 'think' ? L.thinking : [last.name, last.label].filter(Boolean).join(' · '),
      running: true,
    };
  const thinks = steps.filter((p) => p.kind === 'think');
  const cut = ended && thinks.some((p) => p.streaming);
  const whole = thinks.filter((p) => !p.streaming);
  const sec = whole.reduce((n, p) => n + (p.sec ?? 0), 0);
  const tools = new Map<string, number>();
  for (const p of steps) if (p.kind === 'tool') tools.set(p.name, (tools.get(p.name) ?? 0) + 1);
  const words = [
    sec ? L.thought(sec) : whole.length ? L.thoughtPlain : '',
    ...[...tools].map(([name, n]) => (n > 1 ? L.toolTimes(name, n) : name)),
    cut ? (ended === 'fail' ? L.thinkBroken : L.thinkAborted) : '',
  ];
  return { text: words.filter(Boolean).join(' · '), running: false };
}

/** 出错的有几步。没执行的（超出次数上限）不算 */
export const stepsFailed = (steps: readonly StepPart[]) =>
  steps.filter((p) => p.kind === 'tool' && p.state === 'error' && !p.skipped).length;

/** 这一段是不是还在往下走 */
export const stepsLive = (steps: readonly StepPart[], streaming: boolean, ended: ChatEnded) => {
  const last = steps.at(-1);
  if (ended || !last) return false;
  return streaming || (last.kind === 'think' ? last.streaming : last.state === 'running');
};
