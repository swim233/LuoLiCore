import { describe, expect, it } from 'vitest';
import {
  contextBar,
  contextLines,
  contextNoticePlain,
  contextNoticeRich,
  noticeDetail,
  type ContextNotice,
} from './context-notice.js';

/** 定稿里的那一次压缩 */
const compacted: ContextNotice = {
  kind: 'compact',
  messages: 48,
  summaryTokens: 1200,
  context: { before: 182_000, after: 9400 },
  threshold: 300_000,
  elapsedMs: 23_400,
};

const cleared: ContextNotice = {
  kind: 'clear',
  messages: 48,
  context: { before: 182_000, after: 9400 },
  threshold: 300_000,
};

describe('条子', () => {
  it('8 格：用了的是 ━，剩下的是 ─；0 是 0 格', () => {
    expect(contextBar(0, 300_000)).toBe('────────');
    expect(contextBar(150_000, 300_000)).toBe('━━━━────');
    expect(contextBar(300_000, 300_000)).toBe('━━━━━━━━');
  });

  it('很小的（四舍五入是 0 格）至少 1 格；超过阈值的画满', () => {
    expect(contextBar(1, 300_000)).toBe('━───────');
    expect(contextBar(9400, 300_000)).toBe('━───────');
    expect(contextBar(400_000, 300_000)).toBe('━━━━━━━━');
    expect(contextBar(3_000_000, 300_000)).toBe('━━━━━━━━');
  });

  it('四舍五入：正好半格进位，差一点不进', () => {
    // 8000 的阈值里一格是 1000：2500 是 2.5 格，2499 是 2.499 格
    expect(contextBar(2500, 8000)).toBe('━━━─────');
    expect(contextBar(2499, 8000)).toBe('━━──────');
    expect(contextBar(182_000, 300_000)).toBe('━━━━━───');
  });
});

describe('两行条子', () => {
  it('标签、条子、数字之间各一个半角空格；数字照用量尾部的写法', () => {
    expect(contextLines(compacted)).toEqual(['压缩前 ━━━━━─── 182k', '压缩后 ━─────── 9.4k']);
    expect(contextLines(cleared)).toEqual(['清空前 ━━━━━─── 182k', '清空后 ━─────── 9.4k']);
    expect(
      contextLines({ ...cleared, context: { before: 999, after: 0 }, threshold: 1000 }),
    ).toEqual(['清空前 ━━━━━━━━ 999', '清空后 ──────── 0']);
  });

  it('拿不到前后的数、没有阈值时没有', () => {
    expect(contextLines({ ...compacted, context: undefined })).toBeUndefined();
    expect(contextLines({ ...cleared, threshold: undefined })).toBeUndefined();
  });
});

describe('下标那一行', () => {
  it('压缩：条数 → 摘要的 token · 阈值 · 用时', () => {
    expect(noticeDetail(compacted)).toBe('48 条消息 → 摘要 1.2k · 阈值 300k · 23.4s');
    expect(noticeDetail({ ...compacted, elapsedMs: 65_000 })).toBe(
      '48 条消息 → 摘要 1.2k · 阈值 300k · 1m05s',
    );
  });

  it('压缩：没有摘要的 token 时是「压缩 n 条消息」；没有阈值时不写阈值', () => {
    expect(noticeDetail({ ...compacted, summaryTokens: undefined })).toBe(
      '压缩 48 条消息 · 阈值 300k · 23.4s',
    );
    expect(noticeDetail({ ...compacted, threshold: undefined })).toBe(
      '48 条消息 → 摘要 1.2k · 23.4s',
    );
  });

  it('压缩时整理了记忆（ADR-0026）：摘要后面、阈值前面加「记忆 +新增 *更新 -删除」，是 0 的省掉；三项都是 0、没有时不写', () => {
    const memory = (added: number, updated: number, deleted: number) => ({
      ...compacted,
      memory: { added, updated, deleted },
    });
    expect(noticeDetail(memory(3, 1, 1))).toBe(
      '48 条消息 → 摘要 1.2k · 记忆 +3 *1 -1 · 阈值 300k · 23.4s',
    );
    expect(noticeDetail(memory(2, 0, 0))).toBe(
      '48 条消息 → 摘要 1.2k · 记忆 +2 · 阈值 300k · 23.4s',
    );
    expect(noticeDetail(memory(0, 4, 0))).toBe(
      '48 条消息 → 摘要 1.2k · 记忆 *4 · 阈值 300k · 23.4s',
    );
    expect(noticeDetail(memory(1, 0, 2))).toBe(
      '48 条消息 → 摘要 1.2k · 记忆 +1 -2 · 阈值 300k · 23.4s',
    );
    expect(noticeDetail(memory(0, 0, 0))).toBe('48 条消息 → 摘要 1.2k · 阈值 300k · 23.4s');
    expect(noticeDetail(compacted)).toBe('48 条消息 → 摘要 1.2k · 阈值 300k · 23.4s');
    // 没有摘要的 token 时接在「压缩 n 条消息」后面；没有阈值时接在用时前面
    expect(noticeDetail({ ...memory(3, 1, 1), summaryTokens: undefined })).toBe(
      '压缩 48 条消息 · 记忆 +3 *1 -1 · 阈值 300k · 23.4s',
    );
    expect(noticeDetail({ ...memory(3, 1, 1), threshold: undefined })).toBe(
      '48 条消息 → 摘要 1.2k · 记忆 +3 *1 -1 · 23.4s',
    );
  });

  it('清空：移出 n 条消息 · 不保留摘要；n 是 0 时是「移出之前的摘要」', () => {
    expect(noticeDetail(cleared)).toBe('移出 48 条消息 · 不保留摘要');
    expect(noticeDetail({ ...cleared, messages: 0, context: undefined })).toBe('移出之前的摘要');
  });
});

describe('富文本消息', () => {
  it('压缩：加粗的三级标题、两段行内代码中间空一行、分隔线、下标', () => {
    expect(contextNoticeRich(compacted)).toEqual({
      blocks: [
        { type: 'heading', size: 3, text: { type: 'bold', text: '上下文已压缩' } },
        {
          type: 'paragraph',
          text: [
            { type: 'code', text: '压缩前 ━━━━━─── 182k' },
            '\n\n',
            { type: 'code', text: '压缩后 ━─────── 9.4k' },
          ],
        },
        { type: 'divider' },
        {
          type: 'paragraph',
          text: { type: 'subscript', text: '48 条消息 → 摘要 1.2k · 阈值 300k · 23.4s' },
        },
      ],
    });
  });

  it('清空：标题「上下文已清空」，两行是清空前、清空后', () => {
    expect(contextNoticeRich(cleared).blocks).toEqual([
      { type: 'heading', size: 3, text: { type: 'bold', text: '上下文已清空' } },
      {
        type: 'paragraph',
        text: [
          { type: 'code', text: '清空前 ━━━━━─── 182k' },
          '\n\n',
          { type: 'code', text: '清空后 ━─────── 9.4k' },
        ],
      },
      { type: 'divider' },
      { type: 'paragraph', text: { type: 'subscript', text: '移出 48 条消息 · 不保留摘要' } },
    ]);
  });

  it('拿不到数：只有标题、分隔线、下标', () => {
    expect(contextNoticeRich({ ...compacted, context: undefined }).blocks).toEqual([
      { type: 'heading', size: 3, text: { type: 'bold', text: '上下文已压缩' } },
      { type: 'divider' },
      {
        type: 'paragraph',
        text: { type: 'subscript', text: '48 条消息 → 摘要 1.2k · 阈值 300k · 23.4s' },
      },
    ]);
  });
});

describe('普通消息', () => {
  /** 每个 entity 盖住的字 */
  const marked = ({ text, entities }: ReturnType<typeof contextNoticePlain>) =>
    entities.map((entity) => [
      entity.type,
      text.slice(entity.offset, entity.offset + entity.length),
    ]);

  it('标题加粗、两行条子各自是行内代码、下标那一行斜体，各部分之间空一行', () => {
    const plain = contextNoticePlain(compacted);
    expect(plain.text).toBe(
      '上下文已压缩\n\n压缩前 ━━━━━─── 182k\n\n压缩后 ━─────── 9.4k\n\n' +
        '48 条消息 → 摘要 1.2k · 阈值 300k · 23.4s',
    );
    expect(marked(plain)).toEqual([
      ['bold', '上下文已压缩'],
      ['code', '压缩前 ━━━━━─── 182k'],
      ['code', '压缩后 ━─────── 9.4k'],
      ['italic', '48 条消息 → 摘要 1.2k · 阈值 300k · 23.4s'],
    ]);
  });

  it('整理了记忆：下标里同样有「记忆 …」那一项', () => {
    const plain = contextNoticePlain({
      ...compacted,
      memory: { added: 3, updated: 1, deleted: 1 },
    });
    expect(plain.text.split('\n\n').at(-1)).toBe(
      '48 条消息 → 摘要 1.2k · 记忆 +3 *1 -1 · 阈值 300k · 23.4s',
    );
  });

  it('拿不到数：没有中间两行', () => {
    const plain = contextNoticePlain({ ...cleared, messages: 0, context: undefined });
    expect(plain.text).toBe('上下文已清空\n\n移出之前的摘要');
    expect(marked(plain)).toEqual([
      ['bold', '上下文已清空'],
      ['italic', '移出之前的摘要'],
    ]);
  });
});
