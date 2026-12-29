import { describe, expect, it } from 'vitest';
import { contextNoticePlain, type ContextNotice } from './context-notice.js';

/** 定稿里的那一次压缩 */
const compacted: ContextNotice = {
  kind: 'compact',
  messages: 48,
  summaryTokens: 1200,
  context: { before: 182_000, after: 9400 },
  threshold: 300_000,
  elapsedMs: 23_400,
};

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
});
