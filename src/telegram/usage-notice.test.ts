import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ContextUsage } from '../core/index.js';
import {
  clockOf,
  emptyUsage,
  usageBar,
  usageDetail,
  usageNoticePlain,
  usageNoticeRich,
  usageRows,
  usageTitle,
} from './usage-notice.js';

// 时间按进程的时区：测试里定成东八区
let originalTz: string | undefined;
beforeAll(() => {
  originalTz = process.env.TZ;
  process.env.TZ = 'Asia/Shanghai';
});
afterAll(() => {
  if (originalTz === undefined) delete process.env.TZ;
  else process.env.TZ = originalTz;
});

/** 定稿里的那一次：96.4k / 150k，七部分都有 */
const usage: Extract<ContextUsage, { kind: 'estimated' }> = {
  kind: 'estimated',
  parts: {
    persona: 6800,
    builtin: 3200,
    summary: 1300,
    tools: 18_000,
    memory: 1100,
    dialogue: 52_000,
    toolCalls: 14_000,
  },
  total: 96_400,
  threshold: 150_000,
  memories: 14,
  messages: 236,
  toolCalls: 41,
  repliedAt: '2026-12-08T06:02:00.000Z',
  newMessages: 37,
  lastMessageAt: '2026-12-08T06:40:00.000Z',
  idleMs: 4 * 3600_000,
};

const noReply: ContextUsage = {
  kind: 'no-reply',
  memories: 14,
  newMessages: 3,
  lastMessageAt: '2026-12-08T06:40:00.000Z',
  idleMs: 4 * 3600_000,
};

describe('标题和条子', () => {
  it('标题「上下文 总数 / 阈值」，数字照用量尾部的写法；没有阈值时只写总数；没有回复时只有「上下文」', () => {
    expect(usageTitle(usage)).toBe('上下文 96.4k / 150k');
    expect(usageTitle({ ...usage, threshold: undefined })).toBe('上下文 96.4k');
    expect(usageTitle({ ...usage, total: 820, threshold: 300_000 })).toBe('上下文 820 / 300k');
    expect(usageTitle(noReply)).toBe('上下文');
  });

  it('条子 8 格（满格是阈值）加四舍五入的百分比；超过阈值时画满、百分比超过 100', () => {
    expect(usageBar(usage)).toBe('━━━━━─── 64%');
    expect(usageBar({ ...usage, total: 180_000 })).toBe('━━━━━━━━ 120%');
    expect(usageBar({ ...usage, total: 750 })).toBe('━─────── 1%');
  });

  it('没有阈值、没有回复时没有条子', () => {
    expect(usageBar({ ...usage, threshold: undefined })).toBeUndefined();
    expect(usageBar(noReply)).toBeUndefined();
  });
});

describe('表里的各行', () => {
  it('照固定的次序：名称、token、占比（这一部分 ÷ 总数，四舍五入）；记忆、对话、工具调用带条数、次数', () => {
    expect(usageRows(usage)).toEqual([
      { label: '人设', tokens: '6.8k', share: '7%' },
      { label: '内置说明', tokens: '3.2k', share: '3%' },
      { label: '会话摘要', tokens: '1.3k', share: '1%' },
      { label: '工具定义', tokens: '18k', share: '19%' },
      { label: '记忆 14 条', tokens: '1.1k', share: '1%' },
      { label: '对话 236 条', tokens: '52k', share: '54%' },
      { label: '工具调用 41 次', tokens: '14k', share: '15%' },
    ]);
  });

  it('没有的部分不出那一行', () => {
    const rows = usageRows({
      ...usage,
      parts: { persona: 6800, builtin: 3200, tools: 18_000, dialogue: 52_000 },
      total: 80_000,
      memories: undefined,
      toolCalls: 0,
    });
    expect(rows.map((row) => row.label)).toEqual(['人设', '内置说明', '工具定义', '对话 236 条']);
  });

  it('没有回复时没有', () => {
    expect(usageRows(noReply)).toEqual([]);
  });
});

describe('下标', () => {
  it('估算的：上次回复、新增消息、预计摘要时间（最后一条消息的时间加空闲切段的时长），只写钟点', () => {
    expect(usageDetail(usage)).toBe('上次回复 14:02 · 37 条新增消息 · 预计摘要时间 18:40');
  });

  it('不在今天也只写钟点', () => {
    expect(usageDetail({ ...usage, lastMessageAt: '2026-12-08T14:30:00.000Z' })).toBe(
      '上次回复 14:02 · 37 条新增消息 · 预计摘要时间 02:30',
    );
    expect(clockOf('2026-11-30T23:05:00.000Z')).toBe('07:05');
  });

  it('新增消息 0 条时省掉那一项；没有最后一条消息时省掉预计摘要时间', () => {
    expect(usageDetail({ ...usage, newMessages: 0 })).toBe('上次回复 14:02 · 预计摘要时间 18:40');
    expect(usageDetail({ ...usage, newMessages: 0, lastMessageAt: undefined })).toBe(
      '上次回复 14:02',
    );
  });

  it('没有回复的：记忆、新增消息、预计摘要时间；记忆 0 条或开关关着时省掉记忆', () => {
    expect(usageDetail(noReply)).toBe('记忆 14 条 · 3 条新增消息 · 预计摘要时间 18:40');
    expect(usageDetail({ ...noReply, memories: 0 })).toBe('3 条新增消息 · 预计摘要时间 18:40');
    expect(usageDetail({ ...noReply, memories: undefined })).toBe(
      '3 条新增消息 · 预计摘要时间 18:40',
    );
  });

  it('一项都没有时没有下标', () => {
    expect(usageDetail(emptyUsage)).toBeUndefined();
    expect(
      usageDetail({ kind: 'no-reply', memories: 0, newMessages: 0, idleMs: 4 * 3600_000 }),
    ).toBeUndefined();
  });
});

describe('富文本消息', () => {
  it('加粗的三级标题、条子（行内代码）、有边框的表（表头是表头格，第一列靠左、后两列靠右、竖直居中）、分隔线、下标', () => {
    const { blocks } = usageNoticeRich(usage);
    expect(blocks.map((block) => block.type)).toEqual([
      'heading',
      'paragraph',
      'table',
      'divider',
      'paragraph',
    ]);
    expect(blocks[0]).toEqual({
      type: 'heading',
      size: 3,
      text: { type: 'bold', text: '上下文 96.4k / 150k' },
    });
    expect(blocks[1]).toEqual({ type: 'paragraph', text: { type: 'code', text: '━━━━━─── 64%' } });
    const table = blocks[2] as Extract<(typeof blocks)[number], { type: 'table' }>;
    expect(table.is_bordered).toBe(true);
    expect(table.cells).toHaveLength(8);
    expect(table.cells[0]).toEqual([
      { text: '部分', align: 'left', valign: 'middle', is_header: true },
      { text: 'token', align: 'right', valign: 'middle', is_header: true },
      { text: '占比', align: 'right', valign: 'middle', is_header: true },
    ]);
    expect(table.cells[1]).toEqual([
      { text: '人设', align: 'left', valign: 'middle' },
      { text: '6.8k', align: 'right', valign: 'middle' },
      { text: '7%', align: 'right', valign: 'middle' },
    ]);
    expect(table.cells.slice(1).map((row) => row[0]!.text)).toEqual([
      '人设',
      '内置说明',
      '会话摘要',
      '工具定义',
      '记忆 14 条',
      '对话 236 条',
      '工具调用 41 次',
    ]);
    expect(blocks[4]).toEqual({
      type: 'paragraph',
      text: { type: 'subscript', text: '上次回复 14:02 · 37 条新增消息 · 预计摘要时间 18:40' },
    });
  });

  it('没有阈值时没有条子', () => {
    const { blocks } = usageNoticeRich({ ...usage, threshold: undefined });
    expect(blocks.map((block) => block.type)).toEqual(['heading', 'table', 'divider', 'paragraph']);
  });

  it('没有回复的：标题「上下文」、一段正文、分隔线、下标', () => {
    expect(usageNoticeRich(noReply).blocks).toEqual([
      { type: 'heading', size: 3, text: { type: 'bold', text: '上下文' } },
      { type: 'paragraph', text: '本段尚无回复，下一次回复后可查看用量。' },
      { type: 'divider' },
      {
        type: 'paragraph',
        text: { type: 'subscript', text: '记忆 14 条 · 3 条新增消息 · 预计摘要时间 18:40' },
      },
    ]);
  });

  it('下标一项都没有时没有分隔线和下标（这个聊天还没有会话时的那一种）', () => {
    expect(usageNoticeRich(emptyUsage).blocks).toEqual([
      { type: 'heading', size: 3, text: { type: 'bold', text: '上下文' } },
      { type: 'paragraph', text: '本段尚无回复，下一次回复后可查看用量。' },
    ]);
  });
});

describe('普通消息', () => {
  it('标题（加粗）、条子（行内代码）、一项一行、下标（斜体），各部分之间空一行，用 entities 标格式', () => {
    const { text, entities } = usageNoticePlain(usage);
    const title = '上下文 96.4k / 150k';
    const bar = '━━━━━─── 64%';
    const lines = [
      '人设 6.8k（7%）',
      '内置说明 3.2k（3%）',
      '会话摘要 1.3k（1%）',
      '工具定义 18k（19%）',
      '记忆 14 条 1.1k（1%）',
      '对话 236 条 52k（54%）',
      '工具调用 41 次 14k（15%）',
    ].join('\n');
    const detail = '上次回复 14:02 · 37 条新增消息 · 预计摘要时间 18:40';
    expect(text).toBe([title, bar, lines, detail].join('\n\n'));
    expect(entities).toEqual([
      { type: 'bold', offset: 0, length: title.length },
      { type: 'code', offset: title.length + 2, length: bar.length },
      { type: 'italic', offset: text.length - detail.length, length: detail.length },
    ]);
  });

  it('没有回复的：标题、正文、下标；一项都没有时只有标题和正文', () => {
    const detail = '记忆 14 条 · 3 条新增消息 · 预计摘要时间 18:40';
    expect(usageNoticePlain(noReply)).toEqual({
      text: `上下文\n\n本段尚无回复，下一次回复后可查看用量。\n\n${detail}`,
      entities: [
        { type: 'bold', offset: 0, length: 3 },
        { type: 'italic', offset: 26, length: detail.length },
      ],
    });
    expect(usageNoticePlain(emptyUsage)).toEqual({
      text: '上下文\n\n本段尚无回复，下一次回复后可查看用量。',
      entities: [{ type: 'bold', offset: 0, length: 3 }],
    });
  });
});
