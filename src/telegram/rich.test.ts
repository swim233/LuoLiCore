import { describe, expect, it } from 'vitest';
import { richMessage, withoutRichFooter, type InputRichBlock } from './rich.js';

describe('一条富文本消息', () => {
  const blocks: InputRichBlock[] = [
    { type: 'heading', text: '标题', size: 2 },
    { type: 'paragraph', text: ['答案是 ', { type: 'bold', text: '4' }] },
  ];

  it('没有尾部：就是这些块', () => {
    expect(richMessage(blocks)).toEqual({ blocks });
  });

  it('带尾部：块的最后加分隔线和下标包着尾部的段落', () => {
    const footer = '输入 5k · 输出 135 · 3.2s';

    expect(richMessage(blocks, footer)).toEqual({
      blocks: [
        ...blocks,
        { type: 'divider' },
        { type: 'paragraph', text: { type: 'subscript', text: footer } },
      ],
    });
  });
});

describe('收回来的富文本消息去掉尾部（被回复的是 bot 自己的消息时）', () => {
  const blocks: InputRichBlock[] = [
    { type: 'paragraph', text: '今晚有雨，记得带伞' },
    { type: 'divider' },
    { type: 'paragraph', text: '正文里自己的分隔线不算' },
  ];
  const footer = '输入 5k · 缓存 4.1k · 输出 135 · 3.2s';

  it('照 richMessage 挂上的尾部：去掉末尾的分隔线和下标段落，别的块原样', () => {
    expect(withoutRichFooter(richMessage(blocks, footer).blocks)).toEqual(blocks);
    // 尾部单独成一条：什么都不剩
    expect(withoutRichFooter(richMessage([], footer).blocks)).toEqual([]);
  });

  it('收回来时下标包成了数组：也认', () => {
    expect(
      withoutRichFooter([
        ...blocks,
        { type: 'divider' },
        { type: 'paragraph', text: [{ type: 'subscript', text: footer }] },
      ]),
    ).toEqual(blocks);
  });

  it('认不出尾部的样子：原样（没有尾部、最后一段不只是下标、前面不是分隔线、不是对象）', () => {
    expect(withoutRichFooter(richMessage(blocks).blocks)).toEqual(blocks);
    for (const tail of [
      [
        { type: 'divider' },
        { type: 'paragraph', text: ['用量 ', { type: 'subscript', text: footer }] },
      ],
      [{ type: 'divider' }, { type: 'paragraph', text: footer }],
      [
        { type: 'paragraph', text: '别的' },
        { type: 'paragraph', text: { type: 'subscript', text: footer } },
      ],
      [{ type: 'divider' }, { type: 'paragraph', text: { type: 'subscript', text: 42 } }],
      [{ type: 'divider' }, 'paragraph'],
      [null, null],
    ]) {
      expect(withoutRichFooter([...blocks, ...tail]), JSON.stringify(tail)).toEqual([
        ...blocks,
        ...tail,
      ]);
    }
    expect(withoutRichFooter([])).toEqual([]);
  });
});
