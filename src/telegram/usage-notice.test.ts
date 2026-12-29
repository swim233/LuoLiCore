import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ContextUsage } from '../core/index.js';
import { usageNoticePlain, usageNoticeRich } from './usage-notice.js';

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
});
