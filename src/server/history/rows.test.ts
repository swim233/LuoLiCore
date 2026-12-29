import { describe, expect, it } from 'vitest';
import type { Message, MessageMetadata, StoredMessage } from '../../core/index.js';
import { rowOf } from './rows.js';

type Part = Message['parts'][number];

const at = '2026-12-03T13:02:00.000Z';

function stored(
  role: Message['role'],
  parts: Part[],
  metadata: Partial<MessageMetadata> = {},
  seq = 7,
): StoredMessage {
  return {
    seq,
    createdAt: metadata.createdAt ?? at,
    message: { id: `m${seq}`, role, parts, metadata: { createdAt: at, ...metadata } },
  };
}

const text = (value: string): Part => ({ type: 'text', text: value });
const image = (url: string, mediaType = 'image/jpeg'): Part => ({ type: 'file', url, mediaType });
const base = { conversationId: 'c1', messageId: 'm7', seq: 7, at: Date.parse(at) };

describe('检索表的一行', () => {
  it('别人的消息：只有文字；发言人当时的显示名和 uid（没有 uid 时只有名字）', () => {
    const author = { id: '42', name: '小明', username: '@ming' };
    expect(rowOf('c1', stored('user', [text('周六去爬山吗')], { author }))).toEqual({
      ...base,
      kind: 'user',
      author: { name: '小明', uid: '42' },
      text: '周六去爬山吗',
    });
    const cli = rowOf('c1', stored('user', [text('hi')], { author: { name: 'alice' } }));
    expect(cli?.author).toEqual({ name: 'alice' });
  });

  it('图片写「[图片]」，贴纸写「[贴纸 😂]」、没有 emoji 时「[贴纸]」；各段按先后用换行连起来', () => {
    const onlyImage = stored('user', [image('luoli-file:a')]);
    expect(rowOf('c1', onlyImage)?.text).toBe('[图片]');

    const album = stored('user', [
      image('luoli-file:a'),
      image('luoli-file:b'),
      text('新赛季今晚 22:00 开启'),
    ]);
    expect(rowOf('c1', album)?.text).toBe('[图片]\n[图片]\n新赛季今晚 22:00 开启');

    const stickers = stored(
      'user',
      [image('luoli-file:s1', 'image/webp'), image('luoli-file:s2', 'image/webp')],
      {
        stickers: [{ url: 'luoli-file:s1', emoji: '😂' }, { url: 'luoli-file:s2' }],
      },
    );
    expect(rowOf('c1', stickers)?.text).toBe('[贴纸 😂]\n[贴纸]');
  });

  it('她的回复：只收文字段，夹着的思考、工具调用和结果、工具结果里的图片都不收', () => {
    const tool = {
      type: 'tool-fetch',
      toolCallId: 't1',
      state: 'output-available',
      input: { url: 'https://example.com' },
      output: '工具的结果',
    } as unknown as Part;
    const reply = stored(
      'assistant',
      [
        { type: 'reasoning', text: '想一想' },
        text('先查一下。'),
        tool,
        { type: 'file', url: 'luoli-file:t', mediaType: 'image/png' },
        text('查到了：周六晴。'),
      ],
      { aborted: true },
    );
    expect(rowOf('c1', reply)).toEqual({
      ...base,
      kind: 'assistant',
      text: '先查一下。\n查到了：周六晴。',
    });
  });
});
