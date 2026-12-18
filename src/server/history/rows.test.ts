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

  it('Telegram 已经写成占位的视频、语音照原文收；「图片无法读取」的标记不影响文字', () => {
    const video = stored('user', [text('[视频]\n看这个')], {
      unreadableFiles: ['luoli-file:x'],
    });
    expect(rowOf('c1', video)?.text).toBe('[视频]\n看这个');
    const unreadable = stored('user', [image('luoli-file:x'), text('这张')], {
      unreadableFiles: ['luoli-file:x'],
    });
    expect(rowOf('c1', unreadable)?.text).toBe('[图片]\n这张');
  });

  it('事件：记下类型，插件事件连同插件名；没有发言人', () => {
    const task = stored('user', [text('提醒小明交周报')], {
      event: { type: 'task', taskId: 3, ref: 'a1b2c3' },
    });
    expect(rowOf('c1', task)).toEqual({
      ...base,
      kind: 'event',
      event: { type: 'task' },
      text: '提醒小明交周报',
    });
    const missed = stored('user', [text('x')], { event: { type: 'task-missed', taskId: 3 } });
    expect(rowOf('c1', missed)?.event).toEqual({ type: 'task-missed' });
    const monitor = stored('user', [text('新的预警')], { event: { type: 'monitor', taskId: 4 } });
    expect(rowOf('c1', monitor)?.event).toEqual({ type: 'monitor' });
    const failed = stored('user', [text('连续失败')], {
      event: { type: 'monitor-failed', taskId: 4 },
    });
    expect(rowOf('c1', failed)?.event).toEqual({ type: 'monitor-failed' });
    const plugin = stored('user', [text('来自插件 echo：你好')], {
      event: { type: 'plugin', plugin: 'echo' },
    });
    expect(rowOf('c1', plugin)).toEqual({
      ...base,
      kind: 'event',
      event: { type: 'plugin', plugin: 'echo' },
      text: '来自插件 echo：你好',
    });
  });

  it('回复和转发：被回复者的名称、uid，是她自己时记下；转发的来源的名称；被回复消息的摘录不收', () => {
    const reply = stored('user', [text('去哪座')], {
      author: { id: '1', name: '小红' },
      replyTo: { name: '小明', uid: '42', text: '周六去爬山吗' },
    });
    expect(rowOf('c1', reply)).toEqual({
      ...base,
      kind: 'user',
      author: { name: '小红', uid: '1' },
      replyTo: { name: '小明', uid: '42' },
      text: '去哪座',
    });
    const toHer = stored('user', [text('谢谢')], {
      author: { id: '1', name: '小红' },
      replyTo: { name: '洛璃', assistant: true, text: '不客气' },
    });
    expect(rowOf('c1', toHer)?.replyTo).toEqual({ name: '洛璃', assistant: true });
    const forward = stored('user', [text('新赛季今晚开启')], {
      author: { id: '2', name: '阿杰' },
      forward: { name: '游戏资讯', type: 'channel', createdAt: at },
    });
    expect(rowOf('c1', forward)?.forwardFrom).toBe('游戏资讯');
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

  it('只有工具调用的回复、空的消息、只有空白的消息、system 消息不进表', () => {
    const tool = {
      type: 'tool-fetch',
      toolCallId: 't1',
      state: 'output-available',
      input: {},
      output: 'x',
    } as unknown as Part;
    expect(rowOf('c1', stored('assistant', [tool]))).toBeUndefined();
    expect(
      rowOf('c1', stored('assistant', [{ type: 'reasoning', text: '想' }, text('  ')])),
    ).toBeUndefined();
    expect(rowOf('c1', stored('user', []))).toBeUndefined();
    expect(rowOf('c1', stored('user', [text(' \n　')]))).toBeUndefined();
    expect(rowOf('c1', stored('system', [text('规则')]))).toBeUndefined();
  });

  it('时间取消息自带的时间，换成毫秒（和 ISO 的写法无关）；读不出来时没有', () => {
    const offset = { ...stored('user', [text('a')]), createdAt: '2026-12-03T21:02:00+08:00' };
    expect(rowOf('c1', offset)?.at).toBe(Date.parse(at));
    const broken = { ...stored('user', [text('a')]), createdAt: 'not a time' };
    expect(rowOf('c1', broken)).not.toHaveProperty('at');
  });
});
