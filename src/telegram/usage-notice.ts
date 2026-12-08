import type { ContextParts, ContextUsage } from '../core/index.js';
import { contextBar } from './context-notice.js';
import { formatCount, type MessageEntity } from './footer.js';
import type { InputRichBlock, InputRichMessage, RichBlockTableCell } from './rich.js';

/*
 * `/usage` 的回复（ADR-0026）：画出现在上下文的大小和七部分各占多少。数由核心算好（见核心的 ContextUsage），
 * 这里只管画。样子是用户在真的 Telegram 上看过定下的：
 *
 *   上下文 96.4k / 150k                               ← 三级标题，加粗
 *   ━━━━━─── 64%                                      ← 行内代码，8 格（满格是压缩阈值）
 *   ┌──────────────┬───────┬─────┐                    ← 有边框的表，表头是表头格
 *   │ 部分         │ token │ 占比│
 *   │ 人设         │  6.8k │  7% │ …
 *   └──────────────┴───────┴─────┘
 *   ──────                                            ← 分隔线
 *   上次回复 14:02 · 37 条新增消息 · 预计摘要时间 18:40  ← 下标
 *
 * 当前段还没有回复时：标题「上下文」，正文一句，下标「记忆 14 条 · 3 条新增消息 · 预计摘要时间 18:40」。
 * 普通消息是同样的内容，表格换成一项一行「人设 6.8k（7%）」，用 entities 标格式，各部分之间空一行
 */

/** 当前段还没有回复时的正文 */
const noReplyText = '本段尚无回复，下一次回复后可查看用量。';

/** 表头 */
const header = ['部分', 'token', '占比'] as const;

/** 表里各行的次序，和每一行的名称（记忆、对话、工具调用带着条数、次数） */
const rows: ReadonlyArray<{
  part: keyof ContextParts;
  label: (usage: Extract<ContextUsage, { kind: 'estimated' }>) => string;
}> = [
  { part: 'persona', label: () => '人设' },
  { part: 'builtin', label: () => '内置说明' },
  { part: 'summary', label: () => '会话摘要' },
  { part: 'tools', label: () => '工具定义' },
  { part: 'memory', label: (usage) => `记忆 ${usage.memories ?? 0} 条` },
  { part: 'dialogue', label: (usage) => `对话 ${usage.messages} 条` },
  { part: 'toolCalls', label: (usage) => `工具调用 ${usage.toolCalls} 次` },
];

/** 一行：名称、token（formatCount 的写法）、占比（这一部分 ÷ 总数，四舍五入的百分数） */
export type UsageRow = { label: string; tokens: string; share: string };

/** 时刻只写钟点（HH:mm），按进程（核心服务）所在的时区；不在今天也不带日期 */
export function clockOf(iso: string): string {
  const date = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * 标题：「上下文 96.4k / 150k」；没有阈值时「上下文 96.4k」；当前段还没有回复时只有「上下文」
 */
export function usageTitle(usage: ContextUsage): string {
  if (usage.kind === 'no-reply') return '上下文';
  const total = formatCount(usage.total);
  return usage.threshold === undefined
    ? `上下文 ${total}`
    : `上下文 ${total} / ${formatCount(usage.threshold)}`;
}

/**
 * 条子那一行：「━━━━━─── 64%」，8 格的条子同 /compact 的提示（满格是阈值，超过时画满），百分比是总数 ÷ 阈值
 * 四舍五入（可以超过 100）。没有阈值、当前段还没有回复时为 undefined
 */
export function usageBar(usage: ContextUsage): string | undefined {
  if (usage.kind === 'no-reply' || usage.threshold === undefined) return undefined;
  const percent = usage.threshold > 0 ? Math.round((usage.total * 100) / usage.threshold) : 0;
  return `${contextBar(usage.total, usage.threshold)} ${percent}%`;
}

/** 表里的各行，照固定的次序；没有的部分不出那一行。当前段还没有回复时没有 */
export function usageRows(usage: ContextUsage): UsageRow[] {
  if (usage.kind === 'no-reply') return [];
  return rows.flatMap(({ part, label }) => {
    const tokens = usage.parts[part];
    if (tokens === undefined) return [];
    const share = usage.total > 0 ? Math.round((tokens * 100) / usage.total) : 0;
    return [{ label: label(usage), tokens: formatCount(tokens), share: `${share}%` }];
  });
}

/**
 * 下标那一行，几项用「 · 」隔开；一项都没有时为 undefined（连分隔线都不要）。
 * - 估算的：「上次回复 14:02」「37 条新增消息」「预计摘要时间 18:40」；
 * - 当前段还没有回复时：「记忆 14 条」「3 条新增消息」「预计摘要时间 18:40」。
 * 新增消息 0 条、记忆 0 条（或开关关着）时省掉那一项；当前段没有消息时省掉「预计摘要时间」（最后一条消息的
 * 时间加空闲切段的时长）
 */
export function usageDetail(usage: ContextUsage): string | undefined {
  const items: string[] = [];
  if (usage.kind === 'estimated') items.push(`上次回复 ${clockOf(usage.repliedAt)}`);
  else if (usage.memories) items.push(`记忆 ${usage.memories} 条`);
  if (usage.newMessages > 0) items.push(`${usage.newMessages} 条新增消息`);
  if (usage.lastMessageAt !== undefined) {
    const at = Date.parse(usage.lastMessageAt);
    if (!Number.isNaN(at)) {
      items.push(`预计摘要时间 ${clockOf(new Date(at + usage.idleMs).toISOString())}`);
    }
  }
  return items.length > 0 ? items.join(' · ') : undefined;
}

/** 表格的一格：第一列靠左，后两列靠右，竖直居中 */
function cell(text: string, column: number, isHeader = false): RichBlockTableCell {
  return {
    text,
    align: column === 0 ? 'left' : 'right',
    valign: 'middle',
    ...(isHeader ? { is_header: true as const } : {}),
  };
}

/**
 * 富文本消息：加粗的三级标题；估算的再有条子（一段行内代码）和有边框的表（表头三格是表头格，各行见
 * usageRows）；还没有回复时是一段正文。最后是分隔线和下标（下标一项都没有时这两样都没有）
 */
export function usageNoticeRich(usage: ContextUsage): InputRichMessage {
  const blocks: InputRichBlock[] = [
    { type: 'heading', size: 3, text: { type: 'bold', text: usageTitle(usage) } },
  ];
  if (usage.kind === 'no-reply') {
    blocks.push({ type: 'paragraph', text: noReplyText });
  } else {
    const bar = usageBar(usage);
    if (bar !== undefined) blocks.push({ type: 'paragraph', text: { type: 'code', text: bar } });
    blocks.push({
      type: 'table',
      is_bordered: true,
      cells: [
        header.map((text, column) => cell(text, column, true)),
        ...usageRows(usage).map(({ label, tokens, share }) =>
          [label, tokens, share].map((text, column) => cell(text, column)),
        ),
      ],
    });
  }
  const detail = usageDetail(usage);
  if (detail !== undefined) {
    blocks.push(
      { type: 'divider' },
      { type: 'paragraph', text: { type: 'subscript', text: detail } },
    );
  }
  return { blocks };
}

/**
 * 普通消息：标题（加粗）、条子那一行（行内代码）、各部分一项一行「人设 6.8k（7%）」（不加格式）、下标（斜体）；
 * 还没有回复时是标题、正文、下标。各部分之间空一行，用 entities 标格式（不用 parse_mode）
 */
export function usageNoticePlain(usage: ContextUsage): {
  text: string;
  entities: MessageEntity[];
} {
  const bar = usageBar(usage);
  const lines = usageRows(usage).map(
    ({ label, tokens, share }) => `${label} ${tokens}（${share}）`,
  );
  const detail = usageDetail(usage);
  const parts: Array<{ text: string; type?: MessageEntity['type'] }> = [
    { text: usageTitle(usage), type: 'bold' },
    ...(usage.kind === 'no-reply' ? [{ text: noReplyText }] : []),
    ...(bar === undefined ? [] : [{ text: bar, type: 'code' as const }]),
    ...(lines.length > 0 ? [{ text: lines.join('\n') }] : []),
    ...(detail === undefined ? [] : [{ text: detail, type: 'italic' as const }]),
  ];
  let text = '';
  const entities: MessageEntity[] = [];
  for (const part of parts) {
    if (text) text += '\n\n';
    if (part.type)
      entities.push({ type: part.type, offset: text.length, length: part.text.length });
    text += part.text;
  }
  return { text, entities };
}

/** 这个聊天还没有会话时回的那一种：没有回复、各项都是 0（只有标题和正文） */
export const emptyUsage: ContextUsage = { kind: 'no-reply', newMessages: 0, idleMs: 0 };
