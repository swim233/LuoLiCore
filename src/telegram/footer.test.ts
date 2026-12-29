import { describe, expect, it } from 'vitest';
import { plainWithFooter, usageFooter, withoutPlainFooter } from './footer.js';

describe('尾部的文字', () => {
  it('五项都有：输入、缓存、输出、推理、用时，顺序固定，用「 · 」隔开', () => {
    expect(
      usageFooter({ input: 4976, cacheRead: 4096, output: 135, total: 5111, reasoning: 102 }, 3200),
    ).toBe('输入 5k · 缓存 4.1k · 输出 135 · 推理 102 · 3.2s');
  });

  it('数字：不到 1000 原样；1000 以上写成 k，一位小数（是 0 不写）；到了 1000k 改写成 M', () => {
    const count = (n: number) => usageFooter({ input: n }, 0).split(' · ')[0];

    expect([999, 1000, 4096, 4976, 128400, 999949, 999950, 1250000].map((n) => count(n))).toEqual([
      '输入 999',
      '输入 1k',
      '输入 4.1k',
      '输入 5k',
      '输入 128.4k',
      '输入 999.9k',
      '输入 1M',
      '输入 1.3M',
    ]);
    // 恰好在一半上的进位
    expect([1050, 1150, 2350, 1049].map((n) => count(n))).toEqual([
      '输入 1.1k',
      '输入 1.2k',
      '输入 2.4k',
      '输入 1k',
    ]);
  });
});

describe('普通消息带上尾部', () => {
  it('正文、一个空行、尾部；尾部标成斜体，offset、length 按 UTF-16 码元算（含中文、emoji）', () => {
    const text = '好的 👍🏽 **不解析** <b>\n第二行 𝒳';
    const footer = '输入 5k · 输出 135 · 3.2s';

    const plain = plainWithFooter(text, footer);

    expect(plain.text).toBe(`${text}\n\n${footer}`);
    const [entity] = plain.entities;
    expect(plain.entities).toHaveLength(1);
    expect(entity?.type).toBe('italic');
    // 正文 26 个码元（👍、🏽、𝒳 各 2 个）加空行的 2 个；按码点数会是 25
    expect(entity?.offset).toBe(28);
    expect(entity?.length).toBe(footer.length);
    expect(plain.text.slice(entity!.offset, entity!.offset + entity!.length)).toBe(footer);
    expect(entity!.offset + entity!.length).toBe(plain.text.length);
  });
});

describe('收回来的普通消息去掉尾部（被回复的是 bot 自己的消息时）', () => {
  const footer = usageFooter({ input: 4976, cacheRead: 4096, output: 135 }, 3200);
  const strip = ({ text, entities }: { text: string; entities: unknown }) =>
    withoutPlainFooter(text, entities);

  it('收回来时 entities 里还有别的标记（Telegram 自己认出的网址等）：照样认出尾部', () => {
    const { text, entities } = plainWithFooter('看 https://example.com', footer);
    expect(strip({ text, entities: [{ type: 'url', offset: 2, length: 19 }, ...entities] })).toBe(
      '看 https://example.com',
    );
  });

  it('认不出尾部的样子：原样（没有 entities、斜体不在末尾、前面不是空行、不是斜体、长得不对）', () => {
    const text = '今晚有雨\n\n记得带伞';
    for (const entities of [
      undefined,
      'italic',
      [],
      [{ type: 'italic', offset: 0, length: 2 }],
      [{ type: 'italic', offset: 8, length: 2 }],
      [{ type: 'bold', offset: 6, length: 4 }],
      [{ type: 'italic', offset: '6', length: 4 }],
      [{ type: 'italic', offset: 10, length: 0 }],
      [null],
    ]) {
      expect(withoutPlainFooter(text, entities), JSON.stringify(entities)).toBe(text);
    }
  });
});
