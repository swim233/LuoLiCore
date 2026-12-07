import { formatCount, formatDuration, type MessageEntity } from './footer.js';
import type { InputRichBlock, InputRichMessage } from './rich.js';

/*
 * `/compact`、`/clear` 成功时的提示：画出上下文压缩前后（清空前后）的大小。数由核心算好（见核心的
 * CompactOutcome、ClearOutcome），这里只管画。样子是用户在真的 Telegram 上看过定下的：
 *
 *   上下文已压缩                                  ← 三级标题，加粗
 *   压缩前 ━━━━━─── 182k                          ← 行内代码
 *   压缩后 ━─────── 9.4k                          ← 行内代码
 *   ──────                                        ← 分隔线
 *   48 条消息 → 摘要 1.2k · 记忆 +3 *1 -1 · 阈值 300k · 23.4s  ← 下标
 *
 * 普通消息是同样的内容，用 entities 标格式（加粗、行内代码、斜体），各部分之间空一行
 */

/** 条子有几格 */
const barCells = 8;

/** 一次压缩或清空成功的结果：画提示要用的数（拿不到的没有） */
export type ContextNotice =
  | {
      kind: 'compact';
      /** 并进这次摘要的消息条数 */
      messages: number;
      /** 摘要的 token（摘要请求的输出）；服务端没报时没有 */
      summaryTokens?: number;
      /** 压缩前、压缩后的 token；拿不到时没有 */
      context?: { before: number; after: number };
      /** 满格：自动压缩的阈值；取不到时没有 */
      threshold?: number;
      /**
       * 写摘要之前那次整理记忆（ADR-0026）新增、更新、删除了几条；整理没做、没有成功结束时没有
       */
      memory?: { added: number; updated: number; deleted: number };
      /** 从开始执行这条指令到核心给出结果的毫秒数 */
      elapsedMs: number;
    }
  | {
      kind: 'clear';
      /** 被清掉的消息条数；只有摘要、没有消息的那一段被改写时是 0 */
      messages: number;
      /** 清空前、清空后的 token；拿不到时没有 */
      context?: { before: number; after: number };
      threshold?: number;
    };

/**
 * 条子用了几格：四舍五入（token 数 ÷ 阈值 × 8）；大于 0 的至少 1 格，超过阈值的画满 8 格，0 是 0 格。
 * 阈值不大于 0 时（不该发生）大于 0 的画满
 */
export function filledCells(tokens: number, threshold: number): number {
  if (!(tokens > 0)) return 0;
  if (!(threshold > 0)) return barCells;
  return Math.min(barCells, Math.max(1, Math.round((tokens * barCells) / threshold)));
}

/** 8 格的条子：用了的是 ━（U+2501），剩下的是 ─（U+2500） */
export function contextBar(tokens: number, threshold: number): string {
  const filled = filledCells(tokens, threshold);
  return '━'.repeat(filled) + '─'.repeat(barCells - filled);
}

/** 标题：上下文已压缩、上下文已清空 */
export function noticeTitle(notice: ContextNotice): string {
  return notice.kind === 'compact' ? '上下文已压缩' : '上下文已清空';
}

/**
 * 两行条子：「压缩前 ━━━━━─── 182k」「压缩后 ━─────── 9.4k」（清空是「清空前」「清空后」），标签、条子、
 * 数字之间各一个半角空格，数字的写法同用量尾部（formatCount）。拿不到前后的数、或没有阈值时为 undefined
 */
export function contextLines(notice: ContextNotice): [string, string] | undefined {
  const { context, threshold } = notice;
  if (!context || threshold === undefined) return undefined;
  const verb = notice.kind === 'compact' ? '压缩' : '清空';
  const line = (label: string, tokens: number) =>
    `${label} ${contextBar(tokens, threshold)} ${formatCount(tokens)}`;
  return [line(`${verb}前`, context.before), line(`${verb}后`, context.after)];
}

/**
 * 整理记忆改了几条（ADR-0026）：「记忆 +3 *1 -1」，新增 +n、更新 *n、删除 -n，用一个空格隔开，是 0 的省掉；
 * 三项都是 0、没有时为 undefined（下标里不写这一项）
 */
export function memoryDetail(
  memory: { added: number; updated: number; deleted: number } | undefined,
): string | undefined {
  if (!memory) return undefined;
  const parts = [
    memory.added > 0 ? `+${memory.added}` : undefined,
    memory.updated > 0 ? `*${memory.updated}` : undefined,
    memory.deleted > 0 ? `-${memory.deleted}` : undefined,
  ].filter((part) => part !== undefined);
  return parts.length > 0 ? `记忆 ${parts.join(' ')}` : undefined;
}

/**
 * 下标那一行。
 * - 压缩：「48 条消息 → 摘要 1.2k · 记忆 +3 *1 -1 · 阈值 300k · 23.4s」；没有摘要的 token 时第一项是「压缩
 *   48 条消息」；整理记忆没有改动时不写记忆那一项（见 memoryDetail）；没有阈值时不写阈值那一项。用时的写法同
 *   用量尾部（formatDuration）。
 * - 清空：「移出 48 条消息 · 不保留摘要」；一条消息都没有（只有摘要的那一段被改写）时是「移出之前的摘要」
 */
export function noticeDetail(notice: ContextNotice): string {
  if (notice.kind === 'clear') {
    return notice.messages > 0 ? `移出 ${notice.messages} 条消息 · 不保留摘要` : '移出之前的摘要';
  }
  const items = [
    notice.summaryTokens === undefined
      ? `压缩 ${notice.messages} 条消息`
      : `${notice.messages} 条消息 → 摘要 ${formatCount(notice.summaryTokens)}`,
  ];
  const memory = memoryDetail(notice.memory);
  if (memory !== undefined) items.push(memory);
  if (notice.threshold !== undefined) items.push(`阈值 ${formatCount(notice.threshold)}`);
  items.push(formatDuration(notice.elapsedMs));
  return items.join(' · ');
}

/**
 * 富文本消息：加粗的三级标题；一个段落装两行条子（两段行内代码，中间空一行）；分隔线；下标的一行。
 * 拿不到前后的数时没有条子那一段
 */
export function contextNoticeRich(notice: ContextNotice): InputRichMessage {
  const lines = contextLines(notice);
  const blocks: InputRichBlock[] = [
    { type: 'heading', size: 3, text: { type: 'bold', text: noticeTitle(notice) } },
  ];
  if (lines) {
    blocks.push({
      type: 'paragraph',
      text: [{ type: 'code', text: lines[0] }, '\n\n', { type: 'code', text: lines[1] }],
    });
  }
  blocks.push(
    { type: 'divider' },
    { type: 'paragraph', text: { type: 'subscript', text: noticeDetail(notice) } },
  );
  return { blocks };
}

/**
 * 普通消息：标题（加粗）、两行条子（各自是行内代码）、下标那一行（斜体），各部分之间空一行，用 entities
 * 标格式（不用 parse_mode）。拿不到前后的数时没有条子的两行
 */
export function contextNoticePlain(notice: ContextNotice): {
  text: string;
  entities: MessageEntity[];
} {
  const parts: Array<{ text: string; type: MessageEntity['type'] }> = [
    { text: noticeTitle(notice), type: 'bold' },
    ...(contextLines(notice) ?? []).map((text) => ({ text, type: 'code' as const })),
    { text: noticeDetail(notice), type: 'italic' },
  ];
  let text = '';
  const entities: MessageEntity[] = [];
  for (const part of parts) {
    if (text) text += '\n\n';
    entities.push({ type: part.type, offset: text.length, length: part.text.length });
    text += part.text;
  }
  return { text, entities };
}
