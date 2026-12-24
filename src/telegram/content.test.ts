import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TelegramChat, TelegramUser } from '@chat-adapter/telegram';
import {
  editedText,
  editedWithoutImages,
  maxImageDocumentBytes,
  maxMotionBytes,
  toAppendInput,
  type ImageRef,
  type MotionFailure,
} from './content.js';
import type { NewFile } from '../core/index.js';
import { imageBytes, tagOf } from './fake-api.js';
import { plainWithFooter, usageFooter } from './footer.js';
import { markdownBlocks } from './markdown.js';
import type { TelegramRaw } from './message.js';
import { duration } from './placeholder.js';
import type { RichBlock } from './rich-received.js';
import { richMessage } from './rich.js';

const group: TelegramChat = { id: -1001, type: 'supergroup', title: '读书会' };
const alice: TelegramUser = { id: 11, is_bot: false, first_name: 'Alice', last_name: 'Liddell' };

function message(fields: Partial<TelegramRaw>): TelegramRaw {
  return { message_id: 7, date: 1793340120, chat: group, from: alice, ...fields };
}

/** text 里 part 那几个字底下藏着 url */
const link = (text: string, part: string, url: string) => ({
  type: 'text_link',
  offset: text.indexOf(part),
  length: part.length,
  url,
});

const photo = (id: string, width: number, height: number) => ({
  file_id: id,
  width,
  height,
  file_size: width * height,
});

/**
 * 假下载：内容是 types 里这个 file_id 的类型（默认 jpeg）的图片，带着 file_id；
 * failing 里的下载失败；delays 里的要等这么久（毫秒）。active.max 是最多同时有几个在下载；
 * timedOut 是报告失败时标了过了时限的 file_id。limitMs 是下载的时限，不给时用默认的
 */
function downloader({
  failing = [],
  types = {},
  delays = {},
  limitMs,
}: {
  failing?: string[];
  types?: Record<string, string | Uint8Array>;
  delays?: Record<string, number>;
  limitMs?: number;
} = {}) {
  const downloads: string[] = [];
  const failures: ImageRef[] = [];
  const timedOut: string[] = [];
  const rejected: Array<{ image: ImageRef; bytes: number }> = [];
  const motionFailures: MotionFailure[] = [];
  const active = { now: 0, max: 0 };
  return {
    downloads,
    failures,
    timedOut,
    rejected,
    motionFailures,
    active,
    options: {
      ...(limitMs !== undefined ? { downloadLimitMs: limitMs } : {}),
      download: async (fileId: string) => {
        downloads.push(fileId);
        active.now += 1;
        active.max = Math.max(active.max, active.now);
        try {
          const delay = delays[fileId];
          if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
          if (failing.includes(fileId)) throw new Error('下载失败');
        } finally {
          active.now -= 1;
        }
        const type = types[fileId] ?? 'image/jpeg';
        return typeof type === 'string' ? imageBytes(type, fileId) : type;
      },
      onDownloadFailed: (image: ImageRef, failure: { timedOut: boolean }) => {
        failures.push(image);
        if (failure.timedOut) timedOut.push(image.fileId);
      },
      onImageRejected: (image: ImageRef, bytes: number) => rejected.push({ image, bytes }),
      onMotionFailed: (failure: MotionFailure) => motionFailures.push(failure),
    },
  };
}

async function convert(
  raws: TelegramRaw | TelegramRaw[],
  options?: Parameters<typeof downloader>[0],
) {
  const input = await toAppendInput([raws].flat(), downloader(options).options);
  return (
    input && {
      text: input.text,
      files: input.files?.map((file) => ({ mediaType: file.mediaType, fileId: tagOf(file.data) })),
    }
  );
}

// 用了假时钟的测试（下载的时限）出错、超时时也换回真时钟，不影响后面的
afterEach(() => {
  vi.useRealTimers();
});

describe('Telegram 消息转成核心的输入', () => {
  it('文字消息：发言人 id 与显示名、Telegram 的发送时间、消息 id', async () => {
    const { options } = downloader();
    expect(
      await toAppendInput([message({ text: '你好', date: 1793404920, message_id: 42 })], options),
    ).toEqual({
      author: { id: '11', name: 'Alice Liddell' },
      text: '你好',
      files: [],
      createdAt: '2026-10-31T00:02:00.000Z',
      platformMessageId: '42',
    });
  });

  it('照片：取长边不超过 1280 的最大一档，作为 image/jpeg 附件；说明文字作为正文', async () => {
    const sizes = [
      photo('s', 90, 51),
      photo('m', 320, 180),
      photo('x', 1280, 720),
      photo('y', 2560, 1440),
      photo('l', 800, 450),
    ];
    expect(await convert(message({ photo: sizes, caption: '看这张' }))).toEqual({
      text: '看这张',
      files: [{ mediaType: 'image/jpeg', fileId: 'x' }],
    });
    const chosen = async (photos: ReturnType<typeof photo>[]) =>
      (await convert(message({ photo: photos })))?.files?.map((file) => file.fileId);
    // 竖图按长边算
    expect(await chosen([photo('a', 720, 1280), photo('b', 1080, 1920)])).toEqual(['a']);
    // 都超过时取最小的一档
    expect(await chosen([photo('b', 1600, 1600), photo('a', 1300, 900)])).toEqual(['a']);
  });

  it('动态、视频贴纸：下载静态的缩略图作为图片，标明是贴纸、带着 emoji；类型按下载到的内容认（webp、jpg）', async () => {
    const { options, motionFailures } = downloader({
      types: { small: 'image/webp', tgs: 'application/x-tgsticker', webm: 'video/webm' },
    });
    const animated = await toAppendInput(
      [
        message({
          sticker: {
            file_id: 'tgs',
            emoji: '😀',
            is_animated: true,
            thumbnail: { file_id: 'small', width: 128, height: 128, file_size: 5000 },
          },
        }),
      ],
      options,
    );
    expect(animated).toMatchObject({ text: '', files: [{ sticker: { emoji: '😀' } }] });
    expect(animated!.files[0]!.mediaType).toBe('image/webp');
    const video = await toAppendInput(
      [message({ sticker: { file_id: 'webm', is_video: true, thumbnail: { file_id: 'jpg' } } })],
      options,
    );
    expect(video).toMatchObject({ text: '', files: [{ mediaType: 'image/jpeg', sticker: {} }] });
    expect(video!.files[0]!.sticker).not.toHaveProperty('emoji');
    // 原文件一起交给核心
    const motionOf = (input: typeof video) => {
      const motion = input!.files[0]!.sticker!.motion!;
      return [motion.mediaType, tagOf(motion.data)];
    };
    expect(motionOf(animated)).toEqual(['application/x-tgsticker', 'tgs']);
    expect(motionOf(video)).toEqual(['video/webm', 'webm']);
    expect(motionFailures).toEqual([]);
  });

  it('贴纸的原文件和缩略图同时下载，时限同图片；下载失败、超时、超过 1 MB、内容不对时不带原文件，报告原因，缩略图照收', async () => {
    const big = new Uint8Array(maxMotionBytes + 1);
    big.set(imageBytes('application/x-tgsticker', 'big'));
    const limit = new Uint8Array(maxMotionBytes);
    limit.set(imageBytes('application/x-tgsticker', 'limit'));
    const loader = downloader({
      failing: ['broken'],
      delays: { stuck: 2000, slow: 60, small: 60 },
      types: {
        small: 'image/webp',
        slow: 'application/x-tgsticker',
        big,
        limit,
        webm: 'video/webm',
      },
      limitMs: 200,
    });
    const receive = async (file_id: string, file_size?: number) => {
      const sticker = {
        file_id,
        file_size,
        emoji: '😀',
        is_animated: true,
        thumbnail: { file_id: 'small' },
      };
      const input = await toAppendInput([message({ sticker })], loader.options);
      expect(input).toMatchObject({ text: '', files: [{ mediaType: 'image/webp' }] });
      const { motion, ...rest } = input!.files[0]!.sticker!;
      expect(rest).toEqual({ emoji: '😀' });
      return motion !== undefined;
    };
    expect(await receive('slow', 9)).toBe(true);
    expect(loader.active.max).toBe(2);
    expect(await receive('limit', maxMotionBytes)).toBe(true);
    expect(loader.motionFailures).toEqual([]);

    // Telegram 说了大小的不用下载
    loader.downloads.length = 0;
    expect(await receive('declared-big', maxMotionBytes + 1)).toBe(false);
    expect(loader.downloads).toEqual(['small']);
    expect(await receive('big')).toBe(false);
    expect(await receive('broken', 9)).toBe(false);
    expect(await receive('stuck', 9)).toBe(false);
    // 说是动态贴纸，内容是 WebM
    expect(await receive('webm')).toBe(false);
    expect(loader.motionFailures).toEqual([
      { reason: 'too-large', size: maxMotionBytes + 1 },
      { reason: 'too-large', size: maxMotionBytes + 1 },
      { reason: 'download', size: 9 },
      { reason: 'timeout', size: 9 },
      { reason: 'mismatch', size: imageBytes('video/webm', 'webm').length },
    ]);
    // 图片的两种报告是缩略图的，这里都没有
    expect(loader.failures).toEqual([]);
    expect(loader.rejected).toEqual([]);
  });

  it('缩略图没拿到时不等原文件、不带它，也不报告它', async () => {
    const loader = downloader({ failing: ['broken'], delays: { stuck: 5000 } });
    const started = Date.now();
    const input = await toAppendInput(
      [
        message({
          sticker: { file_id: 'stuck', is_animated: true, thumbnail: { file_id: 'broken' } },
        }),
      ],
      loader.options,
    );
    expect(Date.now() - started).toBeLessThan(1000);
    expect(input).toMatchObject({ text: '[贴纸]', files: [] });
    expect(loader.failures.map((image) => image.fileId)).toEqual(['broken']);
    expect(loader.motionFailures).toEqual([]);
  });

  it('动态、视频贴纸的缩略图长得不对、下载失败、超时、不是图片：记「[贴纸 😀]」，失败照样报告', async () => {
    const loader = downloader({
      failing: ['broken'],
      delays: { stuck: 1000 },
      types: { text: new TextEncoder().encode('其实是一段文字') },
      limitMs: 20,
    });
    const textOf = async (thumbnail: unknown, emoji?: string) => {
      const input = await toAppendInput(
        [message({ sticker: { file_id: 'tgs', emoji, is_animated: true, thumbnail } })],
        loader.options,
      );
      expect(input?.files).toEqual([]);
      return input?.text;
    };
    // 没有能用的缩略图时，原文件也不下载
    for (const wrong of [null, 'small', [], {}, { file_id: 5 }, { file_id: '' }]) {
      expect(await textOf(wrong, '😀')).toBe('[贴纸 😀]');
    }
    expect(loader.downloads).toEqual([]);

    expect(await textOf({ file_id: 'broken' }, '😀')).toBe('[贴纸 😀]');
    expect(await textOf({ file_id: 'broken' })).toBe('[贴纸]');
    expect(await textOf({ file_id: 'stuck' }, '😀')).toBe('[贴纸 😀]');
    expect(await textOf({ file_id: 'text' }, '😀')).toBe('[贴纸 😀]');
    expect(loader.failures.map((image) => [image.kind, image.fileId])).toEqual([
      ['sticker', 'broken'],
      ['sticker', 'broken'],
      ['sticker', 'stuck'],
    ]);
    expect(loader.timedOut).toEqual(['stuck']);
    expect(loader.rejected.map(({ image }) => image.fileId)).toEqual(['text']);
  });

  it('静态贴纸的附件标明是贴纸，带着自带的 emoji（没有时不带）；照片、图片文件不标', async () => {
    const stickerOf = async (raw: TelegramRaw) =>
      (
        await toAppendInput(
          [raw],
          downloader({ types: { st: 'image/webp', doc: 'image/png' } }).options,
        )
      )?.files.map((file) => file.sticker);
    expect(await stickerOf(message({ sticker: { file_id: 'st', emoji: '😀' } }))).toEqual([
      { emoji: '😀' },
    ]);
    expect(await stickerOf(message({ sticker: { file_id: 'st' } }))).toEqual([{}]);
    expect(await stickerOf(message({ photo: [photo('p', 90, 51)] }))).toEqual([undefined]);
    expect(
      await stickerOf(message({ document: { file_id: 'doc', mime_type: 'image/png' } })),
    ).toEqual([undefined]);
  });

  it('图片文件：jpeg/png/webp/gif 且不超过 10 MB 的作为图片；其他文件记文件名', async () => {
    const document = (mime_type: string | undefined, file_size?: number, file_name?: string) =>
      message({ document: { file_id: 'doc', mime_type, file_size, file_name } });

    for (const mediaType of ['image/jpeg', 'image/png', 'image/webp', 'image/gif']) {
      expect(
        await convert(document(mediaType, maxImageDocumentBytes), { types: { doc: mediaType } }),
      ).toEqual({
        text: '',
        files: [{ mediaType, fileId: 'doc' }],
      });
    }
    expect(await convert(document('image/png', maxImageDocumentBytes + 1, '大图.png'))).toEqual({
      text: '[文件 大图.png]',
      files: [],
    });
    // 核心不支持的图片类型、原型链上的名字都按普通文件
    expect((await convert(document('image/bmp', 10, 'a.bmp')))?.text).toBe('[文件 a.bmp]');
    expect((await convert(document('constructor', 10, 'b')))?.text).toBe('[文件 b]');
    expect((await convert(document('application/pdf', 10, '报告.pdf')))?.text).toBe(
      '[文件 报告.pdf]',
    );
    // 文件存储也收视频、音频、文本等类型（ADR-0024）：收到的照旧只记文件名，不下载、不交给模型
    for (const [mediaType, name] of [
      ['video/mp4', 'a.mp4'],
      ['audio/mpeg', 'b.mp3'],
      ['text/plain', 'c.txt'],
      ['application/zip', 'd.zip'],
    ]) {
      const { options, downloads } = downloader();
      const input = await toAppendInput([document(mediaType, 10, name)], options);
      expect(input?.text).toBe(`[文件 ${name}]`);
      expect(input?.files).toEqual([]);
      expect(downloads, mediaType).toEqual([]);
    }
    expect((await convert(document(undefined)))?.text).toBe('[文件]');
  });

  it.each([
    [
      '动图（同时带着 document）',
      {
        animation: { file_id: 'a', duration: 3 },
        document: { file_id: 'a', mime_type: 'image/gif' },
      },
      '[GIF]',
    ],
    ['视频', { video: { file_id: 'v', duration: 65, width: 1, height: 1 } }, '[视频 1:05]'],
    ['视频消息', { video_note: { file_id: 'n', duration: 7 } }, '[视频消息 0:07]'],
    ['语音', { voice: { file_id: 'o', duration: 600 } }, '[语音 10:00]'],
    ['音频（标题）', { audio: { file_id: 'u', title: '晴天', file_name: 'x.mp3' } }, '[音频 晴天]'],
    ['音频（文件名）', { audio: { file_id: 'u', file_name: 'x.mp3' } }, '[音频 x.mp3]'],
    ['音频（都没有）', { audio: { file_id: 'u' } }, '[音频]'],
    ['位置', { location: { latitude: 1, longitude: 2 } }, '[位置]'],
    [
      '地点',
      { venue: { title: '图书馆', address: '某路', location: { latitude: 1, longitude: 2 } } },
      '[位置]',
    ],
    [
      '联系人',
      { contact: { first_name: '小', last_name: '明', phone_number: '123' } },
      '[联系人 小 明]',
    ],
    ['投票', { poll: { id: 'p', question: '周末去哪？' } }, '[投票 周末去哪？]'],
    ['骰子等其他类型', { dice: { emoji: '🎲', value: 3 } }, '[不支持的消息]'],
  ] as Array<[string, Partial<TelegramRaw>, string]>)(
    '%s 记成占位，不下载',
    async (_name, fields, text) => {
      const { options, downloads } = downloader();
      expect((await toAppendInput([message(fields)], options))?.text).toBe(text);
      expect(downloads).toEqual([]);
    },
  );

  it('占位与说明文字各占一行，占位在前', async () => {
    expect(
      await convert(message({ voice: { file_id: 'o', duration: 3 }, caption: '听听这个' })),
    ).toEqual({ text: '[语音 0:03]\n听听这个', files: [] });
  });

  it('藏在字底下的链接写成 [文字](网址)：offset 照 UTF-16 数（表情占两个）；字就是网址的只写字；字看不见的写「链接」；别的格式只有字', async () => {
    const text = '新图😀 来源 | 作者主页';
    const entities = [
      { type: 'bold', offset: 0, length: 2 },
      link(text, '来源', 'https://example.com/p/1?a=1&b=2'),
      link(text, '作者主页', 'https://example.com/u/7'),
    ];
    const written =
      '新图😀 [来源](https://example.com/p/1?a=1&b=2) | [作者主页](https://example.com/u/7)';
    expect(await convert(message({ text, entities }))).toEqual({ text: written, files: [] });
    expect(
      (
        await convert(
          message({ photo: [photo('p', 8, 8)], caption: text, caption_entities: entities }),
        )
      )?.text,
    ).toBe(written);

    const bare = 'https://example.com/x 看看';
    expect(
      (
        await convert(
          message({
            text: bare,
            entities: [
              { type: 'url', offset: 0, length: 21 },
              { type: 'text_link', offset: 0, length: 21, url: 'https://example.com/x' },
            ],
          }),
        )
      )?.text,
    ).toBe(bare);
    for (const [hidden, url] of [
      ['\u200b', 'https://example.com/cover.jpg'],
      [' ', 'https://example.com/a b'],
    ] as const) {
      expect(
        (
          await convert(
            message({ text: `${hidden}今天的新闻`, entities: [link(hidden, hidden, url)] }),
          )
        )?.text,
      ).toBe(`[链接](${url.includes(' ') ? `<${url}>` : url})今天的新闻`);
    }
  });

  it('长得不对的 entities：不是整数、越界、没有网址、和前面的重叠的跳过那一个，别的照写', async () => {
    const good = { type: 'text_link', offset: 2, length: 2, url: 'https://a.com' };
    const read = async (entities: unknown) =>
      (await convert(message({ text: '看看来源吧', entities } as Partial<TelegramRaw>)))?.text;
    expect(
      await read([
        { ...good, offset: 4, length: 2 },
        { ...good, offset: 3, length: 2 },
        good,
        { ...good, offset: 1.5 },
        { ...good, offset: '0' },
        { ...good, offset: -1 },
        { ...good, offset: 0, length: 0 },
        { ...good, offset: 0, length: undefined },
        { ...good, offset: 0, url: undefined },
        { ...good, offset: 0, url: '' },
        null,
        '不是对象',
      ]),
    ).toBe('看看[来源](https://a.com)吧');
    expect(await read('不是数组')).toBe('看看来源吧');
    // 说明文字不是字符串：当没有，图照常
    const photo = [{ file_id: 'p', file_unique_id: 'u', width: 10, height: 10 }];
    const nothing = await convert(message({ photo, caption: null } as never));
    expect(nothing).toEqual(await convert(message({ photo } as never)));
    expect(editedText(message({ text: null } as never))).toBe('[不支持的消息]');
  });

  it('消息底下带网址的按钮：接在正文后面，一排一行；没有网址的、长得不对的不写；没有正文的、富文本消息也一样', async () => {
    const reply_markup = {
      inline_keyboard: [
        [
          { text: '来源', url: 'https://example.com/p/1' },
          { text: '点赞', callback_data: 'like' },
          { text: '作者', url: 'https://example.com/my page' },
        ],
        [{ text: '点赞', callback_data: 'like' }],
        '不是数组',
        [null, { url: 'https://a.com' }, { text: '空的', url: '' }],
      ],
    };
    const lines =
      '[按钮 来源](https://example.com/p/1) [按钮 作者](<https://example.com/my page>)\n[按钮](https://a.com)';
    expect((await convert(message({ text: '新图', reply_markup })))?.text).toBe(`新图\n${lines}`);
    expect(
      (await convert(message({ voice: { file_id: 'v', duration: 3 }, reply_markup })))?.text,
    ).toBe(`[语音 0:03]\n${lines}`);
    const rich = { rich_message: { blocks: [{ type: 'paragraph', text: '正文' }] }, reply_markup };
    expect((await convert(message(rich as unknown as Partial<TelegramRaw>)))?.text).toBe(
      `正文\n${lines}`,
    );
    expect(editedText(message({ text: '改过的', reply_markup }))).toBe(`改过的\n${lines}`);
    for (const markup of [undefined, null, {}, { inline_keyboard: '不是数组' }]) {
      expect((await convert(message({ text: '新图', reply_markup: markup })))?.text).toBe('新图');
    }
  });

  it('服务消息（入群、改群名等）或没有发送者时不记录', async () => {
    expect(await convert(message({ new_chat_title: '新名' }))).toBeUndefined();
    expect(await convert(message({ new_chat_members: [alice] } as never))).toBeUndefined();
    expect(await convert(message({ pinned_message: message({}) } as never))).toBeUndefined();
    expect(await convert(message({ text: '匿名', from: undefined }))).toBeUndefined();
  });

  it('下载到的内容与声明的类型不符（伪造或损坏）：不作为图片；文件记「[文件 名字]」，照片、贴纸记「[图片无法读取]」', async () => {
    const text = new TextEncoder().encode('其实是一段文字');
    const { options, rejected } = downloader({
      types: {
        fake: text,
        'png-as-jpeg': imageBytes('image/png', 'x'),
        sticker: text,
        good: 'image/jpeg',
      },
    });
    const document = (file_id: string, mime_type: string, file_name?: string) =>
      message({ document: { file_id, mime_type, file_name }, caption: 'nori 这是什么' });

    const convertOne = (raw: TelegramRaw) => toAppendInput([raw], options);
    expect(await convertOne(document('fake', 'image/png', 'fake.png'))).toMatchObject({
      text: '[文件 fake.png]\nnori 这是什么',
      files: [],
    });
    expect((await convertOne(document('fake', 'image/gif')))?.text).toBe('[文件]\nnori 这是什么');
    expect(
      (await convertOne(message({ photo: [photo('png-as-jpeg', 8, 8)], caption: '看图' })))?.text,
    ).toBe('[图片无法读取]\n看图');
    expect(
      (await convertOne(message({ sticker: { file_id: 'sticker', emoji: '😀' } })))?.text,
    ).toBe('[图片无法读取]');
    // 相册里只换掉坏的那一张
    const album = await toAppendInput(
      [
        message({ message_id: 1, photo: [photo('good', 8, 8)], caption: '两张' }),
        document('fake', 'image/png', 'b.png'),
      ],
      options,
    );
    expect(album?.text).toBe('[文件 b.png]\n两张');
    expect(album?.files?.map((file) => tagOf(file.data))).toEqual(['good']);

    expect(rejected.map(({ image, bytes }) => [image.kind, bytes])).toEqual([
      ['document', text.length],
      ['document', text.length],
      ['photo', imageBytes('image/png', 'x').length],
      ['sticker', text.length],
      ['document', text.length],
    ]);
  });

  it('相册合成一条：附件按原顺序，说明文字取有说明的那一条，发言人、时间与消息 id 取第一条；每张图记下来自哪一条', async () => {
    const { options } = downloader({ types: { p2: 'image/png' } });
    const album = [
      message({ message_id: 31, date: 1793340120, photo: [photo('p1', 800, 600)] }),
      message({
        message_id: 32,
        date: 1793340121,
        document: { file_id: 'p2', mime_type: 'image/png' },
        caption: '旅行照片',
      }),
      message({ message_id: 33, date: 1793340122, video: { file_id: 'v', duration: 12 } as never }),
      message({ message_id: 34, date: 1793340122, photo: [photo('p3', 800, 600)] }),
    ];

    const input = await toAppendInput(album, options);

    expect(input).toMatchObject({
      author: { id: '11', name: 'Alice Liddell' },
      text: '[视频 0:12]\n旅行照片',
      createdAt: new Date(1793340120 * 1000).toISOString(),
      platformMessageId: '31',
    });
    expect(
      input?.files?.map((file) => [file.mediaType, tagOf(file.data), file.platformMessageId]),
    ).toEqual([
      ['image/jpeg', 'p1', '31'],
      ['image/png', 'p2', '32'],
      ['image/jpeg', 'p3', '34'],
    ]);
    // 不是相册的不记
    const single = await toAppendInput([message({ photo: [photo('p1', 800, 600)] })], options);
    expect(single?.files?.[0]).not.toHaveProperty('platformMessageId');
  });

  it('相册的几张图片同时下载：3 张同时在下载；附件、占位照原来的顺序（先下完的不排到前面）', async () => {
    const { options, active, failures } = downloader({
      delays: { slow: 300, failed: 300, fast: 300 },
      failing: ['failed'],
    });
    const album = [
      message({ message_id: 41, photo: [photo('slow', 800, 600)], caption: '三张' }),
      message({ message_id: 42, photo: [photo('failed', 800, 600)] }),
      message({ message_id: 43, photo: [photo('fast', 800, 600)] }),
    ];

    const input = await toAppendInput(album, options);

    expect(active.max).toBe(3);
    expect(input?.text).toBe('[图片下载失败]\n三张');
    expect(input?.files.map((file) => tagOf(file.data))).toEqual(['slow', 'fast']);
    expect(failures.map((image) => image.fileId)).toEqual(['failed']);

    // 先下完的不排到前面：第一张最慢
    const order = downloader({ delays: { a: 200, b: 50, c: 0 }, failing: ['b'] });
    const mixed = await toAppendInput(
      [
        message({ message_id: 51, photo: [photo('a', 8, 8)] }),
        message({ message_id: 52, photo: [photo('b', 8, 8)] }),
        message({ message_id: 53, photo: [photo('c', 8, 8)] }),
      ],
      order.options,
    );
    expect(mixed?.files.map((file) => tagOf(file.data))).toEqual(['a', 'c']);
    expect(mixed?.text).toBe('[图片下载失败]');
  });

  it('下载过了时限：照下载失败记「[图片下载失败]」，报告里标出是过了时限；几张图各算各的时限', async () => {
    // 时限 200 毫秒：stuck 要 2 秒（卡住），两张 slow 各要 150 毫秒（加起来超过时限，各自没超），broken 马上失败
    const { options, failures, timedOut } = downloader({
      limitMs: 200,
      delays: { stuck: 2000, slow1: 150, slow2: 150 },
      failing: ['broken'],
    });
    const album = [
      message({ message_id: 61, photo: [photo('stuck', 800, 600)], caption: '四张' }),
      message({ message_id: 62, photo: [photo('slow1', 800, 600)] }),
      message({ message_id: 63, photo: [photo('broken', 800, 600)] }),
      message({ message_id: 64, photo: [photo('slow2', 800, 600)] }),
    ];
    const started = Date.now();

    const input = await toAppendInput(album, options);

    // 不等卡住的那张下完
    expect(Date.now() - started).toBeLessThan(1000);
    expect(input?.text).toBe('[图片下载失败]\n[图片下载失败]\n四张');
    expect(input?.files.map((file) => tagOf(file.data))).toEqual(['slow1', 'slow2']);
    expect(failures.map((image) => image.fileId)).toEqual(['broken', 'stuck']);
    expect(timedOut).toEqual(['stuck']);
  });

  it('下载的时限默认是 30 秒', async () => {
    // 换回真时钟在 afterEach 里：这条等到超时也照样换回，不漏到下一条
    vi.useFakeTimers();
    const { options, timedOut } = downloader({ delays: { stuck: 60_000 } });
    const converting = toAppendInput([message({ photo: [photo('stuck', 8, 8)] })], options);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(timedOut).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect((await converting)?.text).toBe('[图片下载失败]');
    expect(timedOut).toEqual(['stuck']);
  });

  it('编辑后的正文：占位加新的文字或说明文字，不下载', () => {
    expect(editedText(message({ text: '改过的' }))).toBe('改过的');
    expect(
      editedText(message({ text: '看来源', entities: [link('看来源', '来源', 'https://a.com')] })),
    ).toBe('看[来源](https://a.com)');
    expect(editedText(message({ photo: [photo('p', 800, 600)], caption: '新说明' }))).toBe(
      '新说明',
    );
    expect(editedText(message({ voice: { file_id: 'o', duration: 3 }, caption: '新说明' }))).toBe(
      '[语音 0:03]\n新说明',
    );
    expect(editedText(message({ photo: [photo('p', 800, 600)] }))).toBe('');
  });

  it('编辑了动态贴纸：正文是空的（图不变），存下的那条没有图时是占位；照片、静态贴纸没有这样的占位', () => {
    const animated = message({
      sticker: { file_id: 'tgs', emoji: '😀', is_animated: true, thumbnail: { file_id: 't' } },
    });
    expect(editedText(animated)).toBe('');
    expect(editedWithoutImages(animated)).toBe('[贴纸 😀]');
    expect(editedWithoutImages(message({ photo: [photo('p', 8, 8)] }))).toBeUndefined();
    expect(
      editedWithoutImages(message({ sticker: { file_id: 'st', emoji: '😀' } })),
    ).toBeUndefined();
    // 编辑里没带缩略图的一样：存下的那条可能有图，占位不能进正文
    const plain = message({ sticker: { file_id: 'tgs', emoji: '😀', is_animated: true } });
    expect(editedText(plain)).toBe('');
    expect(editedWithoutImages(plain)).toBe('[贴纸 😀]');
  });

  it('时长写成 m:ss', () => {
    expect([duration(0), duration(9), duration(65), duration(3600), duration()]).toEqual([
      '0:00',
      '0:09',
      '1:05',
      '60:00',
      '0:00',
    ]);
  });
});

describe('富文本消息转成核心的输入', () => {
  /** 一条富文本消息（适配器的类型比文档旧，这里照文档写） */
  const rich = (...blocks: RichBlock[]) =>
    message({ rich_message: { blocks } as unknown as TelegramRaw['rich_message'] });
  const photoBlock = (id: string, caption?: string): RichBlock => ({
    type: 'photo',
    photo: [photo(`${id}-小`, 90, 60), photo(id, 1280, 853), photo(`${id}-大`, 2560, 1706)],
    ...(caption ? { caption: { text: caption } } : {}),
  });

  it('照片：下载长边不超过 1280 的那一档作为附件，顺序和文字里的占位一致；说明接在占位后面', async () => {
    expect(
      await convert(
        rich(
          { type: 'paragraph', text: '前' },
          photoBlock('p1', '第一张'),
          { type: 'blockquote', blocks: [photoBlock('p2')] },
          { type: 'collage', blocks: [photoBlock('p3'), photoBlock('p4', '最后')] },
        ),
      ),
    ).toEqual({
      text: '前\n\n[图片] 第一张\n\n> [图片]\n\n[图片]\n\n[图片] 最后',
      files: ['p1', 'p2', 'p3', 'p4'].map((fileId) => ({ mediaType: 'image/jpeg', fileId })),
    });
  });

  it('12 张照片：只下载前 10 张，后两张只有占位', async () => {
    const { options, downloads } = downloader();
    const ids = Array.from({ length: 12 }, (_, i) => `p${i + 1}`);
    const input = await toAppendInput([rich(...ids.map((id) => photoBlock(id, id)))], options);
    expect(downloads).toEqual(ids.slice(0, 10));
    expect(input?.files.map((file) => tagOf(file.data))).toEqual(ids.slice(0, 10));
    expect(input?.text).toBe(ids.map((id) => `[图片] ${id}`).join('\n\n'));
  });

  it('下载失败、不是图片的：那个位置是对应的占位，说明照样带着，报告种类与大小；别的照常；正文里本来就有的「[图片]」不被改', async () => {
    const { options, failures, rejected } = downloader({
      failing: ['bad'],
      types: { fake: new TextEncoder().encode('其实是文字') },
    });
    const input = await toAppendInput(
      [
        rich(
          { type: 'paragraph', text: '[图片]是正文里的字' },
          photoBlock('bad', '坏的'),
          photoBlock('good'),
          photoBlock('fake', '假的'),
          { type: 'paragraph', text: '[图片下载失败]也是字' },
        ),
      ],
      options,
    );
    expect(input?.text).toBe(
      [
        '[图片]是正文里的字',
        '[图片下载失败] 坏的',
        '[图片]',
        '[图片无法读取] 假的',
        '[图片下载失败]也是字',
      ].join('\n\n'),
    );
    expect(input?.files.map((file) => tagOf(file.data))).toEqual(['good']);
    expect(failures.map((image) => [image.kind, image.fileId, image.size])).toEqual([
      ['photo', 'bad', 1280 * 853],
    ]);
    expect(rejected.map(({ image, bytes }) => [image.kind, image.fileId, bytes])).toEqual([
      ['photo', 'fake', new TextEncoder().encode('其实是文字').length],
    ]);
  });

  it('几张照片同时下载：3 张同时在下载；附件、占位的顺序和文字里的一致', async () => {
    const { options, active } = downloader({
      delays: { p1: 300, bad: 300, p3: 300 },
      failing: ['bad'],
    });

    const input = await toAppendInput(
      [rich(photoBlock('p1', '一'), photoBlock('bad', '二'), photoBlock('p3', '三'))],
      options,
    );

    expect(active.max).toBe(3);
    expect(input?.text).toBe(['[图片] 一', '[图片下载失败] 二', '[图片] 三'].join('\n\n'));
    expect(input?.files.map((file) => tagOf(file.data))).toEqual(['p1', 'p3']);
  });

  it('没有字也没有照片（比如只有锚点）：「[不支持的消息]」', async () => {
    expect(await convert(rich({ type: 'anchor', name: 'a' }))).toEqual({
      text: '[不支持的消息]',
      files: [],
    });
    expect(await convert(rich({ type: 'paragraph', text: '  \n ' }))).toEqual({
      text: '[不支持的消息]',
      files: [],
    });
  });
});

describe('转发的来源、被回复的消息（ADR-0020）', () => {
  const bob: TelegramUser = { id: 22, is_bot: false, first_name: 'Bob', last_name: 'Lee' };
  const botUser: TelegramUser = { id: 999, is_bot: true, first_name: 'Nori' };
  const channel: TelegramChat = { id: -1009, type: 'channel', title: '某频道' };
  const otherGroup: TelegramChat = { id: -1002, type: 'supergroup', title: '别的群' };
  const date = 1793340000;
  const iso = new Date(date * 1000).toISOString();

  /** 记成核心的输入，bot 自己的 id 是 999 */
  async function input(raws: TelegramRaw | TelegramRaw[]) {
    return toAppendInput([raws].flat(), { ...downloader().options, bot: { id: '999' } });
  }
  const forwarded = (origin: unknown) =>
    message({ text: '转发的正文', forward_origin: origin } as Partial<TelegramRaw>);
  /** 被回复的消息（同一个聊天里） */
  const repliedTo = (fields: Partial<TelegramRaw>) =>
    ({ message_id: 3, date, chat: group, ...fields }) as TelegramRaw;

  describe('转发的来源', () => {
    it('四种来源：用户（显示名、uid）、隐藏身份的用户（没有 uid）、群（sender_chat 是频道时算频道）、频道；时间取来源的 date', async () => {
      expect((await input(forwarded({ type: 'user', date, sender_user: bob })))?.forward).toEqual({
        name: 'Bob Lee',
        type: 'user',
        uid: '22',
        createdAt: iso,
      });
      expect(
        (await input(forwarded({ type: 'hidden_user', date, sender_user_name: '神秘人' })))
          ?.forward,
      ).toEqual({ name: '神秘人', type: 'user', createdAt: iso });
      expect(
        (await input(forwarded({ type: 'chat', date, sender_chat: otherGroup })))?.forward,
      ).toEqual({ name: '别的群', type: 'group', createdAt: iso });
      expect(
        (
          await input(
            forwarded({ type: 'chat', date, sender_chat: channel, author_signature: '编辑' }),
          )
        )?.forward,
      ).toEqual({ name: '某频道', type: 'channel', createdAt: iso });
      expect(
        (await input(forwarded({ type: 'channel', date, chat: channel, message_id: 5 })))?.forward,
      ).toEqual({ name: '某频道', type: 'channel', createdAt: iso });
    });

    it('转发的是洛璃自己以前发的：照普通用户写（bot 的显示名、bot 的 id）', async () => {
      expect(
        (await input(forwarded({ type: 'user', date, sender_user: botUser })))?.forward,
      ).toEqual({ name: 'Nori', type: 'user', uid: '999', createdAt: iso });
    });

    it('认不出的种类、缺字段、名称是空的、不是对象：不带转发的来源，照普通消息记录', async () => {
      for (const origin of [
        { type: 'story', date, sender_user: bob },
        { type: 'user', date },
        { type: 'user', date, sender_user: { id: 22 } },
        { type: 'hidden_user', date, sender_user_name: 42 },
        { type: 'hidden_user', date, sender_user_name: '  ' },
        { type: 'chat', date, sender_chat: { id: -1, type: 'group' } },
        { type: 'channel', date, chat: '某频道' },
        { type: 'user', sender_user: bob },
        { type: 'user', date: '昨天', sender_user: bob },
        { type: 'user', date: Number.MAX_VALUE, sender_user: bob },
        '某频道',
        ['user'],
        null,
        42,
      ]) {
        const result = await input(forwarded(origin));
        expect(result, JSON.stringify(origin)).toMatchObject({
          text: '转发的正文',
          author: { id: '11', name: 'Alice Liddell' },
        });
        expect(result, JSON.stringify(origin)).not.toHaveProperty('forward');
      }
    });

    it('相册取第一条的来源', async () => {
      const origin = (name: string) => ({ type: 'hidden_user', date, sender_user_name: name });
      const result = await input([
        message({
          message_id: 31,
          photo: [photo('p1', 8, 8)],
          forward_origin: origin('第一条'),
        } as Partial<TelegramRaw>),
        message({
          message_id: 32,
          photo: [photo('p2', 8, 8)],
          forward_origin: origin('第二条'),
        } as Partial<TelegramRaw>),
      ]);
      expect(result?.forward).toEqual({ name: '第一条', type: 'user', createdAt: iso });
    });
  });

  describe('被回复的消息', () => {
    const replying = (replied: Partial<TelegramRaw>, fields: Partial<TelegramRaw> = {}) =>
      message({ text: '我的回复', reply_to_message: repliedTo(replied), ...fields });

    it('普通的文字：被回复者的显示名、用户 id，那条消息的时间和文字', async () => {
      expect((await input(replying({ from: bob, text: '明天几点开会？' })))?.replyTo).toEqual({
        name: 'Bob Lee',
        uid: '22',
        createdAt: iso,
        text: '明天几点开会？',
        platformMessageId: '3',
      });
    });

    it('对方引用了一段（quote）：内容是引用的那一段', async () => {
      expect(
        (
          await input(
            replying({ from: bob, text: '明天几点开会？在哪里？' }, {
              quote: { text: '在哪里？', position: 7 },
            } as Partial<TelegramRaw>),
          )
        )?.replyTo,
      ).toEqual({
        name: 'Bob Lee',
        uid: '22',
        createdAt: iso,
        text: '在哪里？',
        platformMessageId: '3',
      });
    });

    describe('藏着的链接、按钮：内容里只有字，另给字、网址和位置', () => {
      const text = '新图 来源 | 来源 | 作者主页';
      const url = 'https://example.com/p/1';
      const author = 'https://example.com/u/7';
      const entities = [
        { ...link(text, '来源', url), offset: text.lastIndexOf('来源') },
        link(text, '作者主页', author),
      ];
      const reply_markup = { inline_keyboard: [[{ text: '打开', url: 'https://a.com' }]] };
      const button = { text: '按钮 打开', url: 'https://a.com' };
      const content = async (replied: Partial<TelegramRaw>, quote?: unknown) => {
        const { text, links } =
          (await input(replying({ from: bob, ...replied }, quote ? { quote } : {})))?.replyTo ?? {};
        // 位置换成那一截字，好看
        return {
          text,
          links: links?.map(({ at, ...rest }) => ({ ...rest, part: at && text?.slice(...at) })),
        };
      };
      const linkOf = (text: string, url: string, part: string | undefined = text) => ({
        text,
        url,
        part,
      });

      it('正文的、说明文字的（前面有占位）、富文本消息的；按钮没有位置', async () => {
        const links = [linkOf('来源', url), linkOf('作者主页', author)];
        const found = await input(replying({ from: bob, text, entities }));
        expect(found?.replyTo?.links?.[0]?.at).toEqual([8, 10]);
        expect(await content({ text, entities, reply_markup })).toEqual({
          text,
          links: [...links, { ...button, part: undefined }],
        });
        expect(
          await content({
            photo: [photo('p', 8, 8)],
            caption: text,
            caption_entities: entities,
          }),
        ).toEqual({ text: `[图片]\n${text}`, links });
        const rich_message = {
          blocks: [
            { type: 'photo', photo: [photo('p', 8, 8)] },
            { type: 'paragraph', text: ['来源 ', { type: 'url', text: '来源', url }] },
            { type: 'buttons', buttons: [{ text: '打开', url: 'https://a.com' }] },
          ],
        } as unknown as TelegramRaw['rich_message'];
        expect(await content({ rich_message })).toEqual({
          text: '[图片]\n\n来源 来源\n\n[按钮 打开]',
          links: [linkOf('来源', url), { ...button, part: '[按钮 打开]' }],
        });
        expect((await content({ text: '没有链接' })).links).toBeUndefined();
      });

      it('对方引用了一段：只有字在引用里的那几个（从被回复的那条里取）；同样的字有几处时照 position；只引用了半截链接时是那半截', async () => {
        const quoted = (quote: string, position?: number) =>
          content({ text, entities, reply_markup }, { text: quote, position });
        expect(await quoted('来源', 8)).toEqual({ text: '来源', links: [linkOf('来源', url)] });
        // 前面那个「来源」只是字
        expect(await quoted('来源', 3)).toEqual({ text: '来源', links: undefined });
        expect(await quoted('来源 | 作者', 8)).toEqual({
          text: '来源 | 作者',
          links: [linkOf('来源', url), linkOf('作者', author)],
        });
        // 那条后来改过，引用的那一段找不到了：照字找
        expect(await quoted('旧图 作者主页')).toEqual({
          text: '旧图 作者主页',
          links: [linkOf('作者主页', author)],
        });
      });

      it('引用自己带着链接的（富文本）用它的；别的聊天里的也只有这样才有', async () => {
        const quote = {
          text: '',
          position: 0,
          rich_texts: [['看', { type: 'url', text: '这', url }]],
        };
        const links = [linkOf('这', url)];
        expect(await content({ text: '看这' }, quote)).toEqual({ text: '看这', links });
        const external = { external_reply: { origin: { type: 'user', date, sender_user: bob } } };
        expect((await input(message({ text: '查', ...external, quote })))?.replyTo).toMatchObject({
          text: '看这',
          links: [{ text: '这', url, at: [1, 2] }],
          external: true,
        });
      });
    });

    it('被回复的是图片、语音、富文本消息：照记录时会写成的文字（图片写「[图片]」），不下载', async () => {
      const { options, downloads } = downloader();
      const viaPhoto = await toAppendInput(
        [replying({ from: bob, photo: [photo('p', 800, 600)], caption: '风景' })],
        { ...options, bot: { id: '999' } },
      );
      expect(viaPhoto?.replyTo?.text).toBe('[图片]\n风景');
      expect(
        (await input(replying({ from: bob, voice: { file_id: 'v', duration: 12 } as never })))
          ?.replyTo?.text,
      ).toBe('[语音 0:12]');
      const rich = {
        rich_message: {
          blocks: [
            { type: 'paragraph', text: ['看看', { type: 'bold', text: '这个' }] },
            { type: 'photo', photo: [photo('rp', 800, 600)], caption: { text: '说明' } },
          ],
        },
      } as unknown as Partial<TelegramRaw>;
      expect((await input(replying({ from: bob, ...rich })))?.replyTo?.text).toBe(
        '看看**这个**\n\n[图片] 说明',
      );
      expect(downloads).toEqual([]);
    });

    it('现下载被回复的图（核心找不到那条时才调用）：别人的照片（长边不超过 1280 的那一档）、静态贴纸（带 emoji）有；调用时才下载，失败、不是图片时给空的', async () => {
      const loader = downloader({
        failing: ['broken'],
        types: { fake: new Uint8Array([1, 2]), laugh: 'image/webp', plain: 'image/webp' },
      });
      const withLoader = (raw: TelegramRaw) =>
        toAppendInput([raw], { ...loader.options, bot: { id: '999' } });
      const viaPhoto = await withLoader(
        replying({
          from: bob,
          photo: [photo('small', 90, 68), photo('big', 2560, 1920), photo('mid', 1280, 960)],
        }),
      );
      const viaSticker = await withLoader(
        replying({ from: bob, sticker: { file_id: 'laugh', emoji: '😂' } as never }),
      );
      const plainSticker = await withLoader(
        replying({ from: bob, sticker: { file_id: 'plain' } as never }),
      );
      expect(loader.downloads).toEqual([]);

      const photoFiles = await viaPhoto!.downloadReplied!();
      expect(photoFiles.map((file) => [file.mediaType, tagOf((file as NewFile).data)])).toEqual([
        ['image/jpeg', 'mid'],
      ]);
      expect(photoFiles[0]).not.toHaveProperty('sticker');
      const stickerFiles = await viaSticker!.downloadReplied!();
      expect(stickerFiles.map((file) => [file.mediaType, file.sticker])).toEqual([
        ['image/webp', { emoji: '😂' }],
      ]);
      expect((await plainSticker!.downloadReplied!())[0]?.sticker).toEqual({});
      expect(loader.downloads).toEqual(['mid', 'laugh', 'plain']);

      // 下载失败、下载到的不是图片：给空的，照收图片报告
      const failed = await withLoader(replying({ from: bob, photo: [photo('broken', 80, 60)] }));
      const fake = await withLoader(replying({ from: bob, photo: [photo('fake', 80, 60)] }));
      expect(await failed!.downloadReplied!()).toEqual([]);
      expect(await fake!.downloadReplied!()).toEqual([]);
      expect(loader.failures.map((image) => image.fileId)).toEqual(['broken']);
      expect(loader.rejected.map(({ image }) => image.fileId)).toEqual(['fake']);
    });

    it('被回复的动态、视频贴纸：内容写「[贴纸 😂]」（静态的照旧写「[图片]」）；带着缩略图时能现下载，失败、不是图片时给空的', async () => {
      const loader = downloader({
        failing: ['broken'],
        types: { small: 'image/webp', fake: new Uint8Array([1, 2]) },
      });
      const viaSticker = async (sticker: TelegramRaw['sticker']) =>
        (await toAppendInput([replying({ from: bob, sticker })], {
          ...loader.options,
          bot: { id: '999' },
        }))!;
      const animated = (file_id: string, emoji?: string) =>
        viaSticker({ file_id: 'tgs', emoji, is_animated: true, thumbnail: { file_id } });

      const found = await animated('small', '😂');
      expect(found.replyTo?.text).toBe('[贴纸 😂]');
      expect(loader.downloads).toEqual([]);
      const files = await found.downloadReplied!();
      expect(files.map((file) => [file.mediaType, file.sticker])).toEqual([
        ['image/webp', { emoji: '😂' }],
      ]);
      // 只取缩略图，不取贴纸的原文件
      expect(loader.downloads).toEqual(['small']);

      const video = await viaSticker({
        file_id: 'webm',
        is_video: true,
        thumbnail: { file_id: 'small' },
      });
      expect(video.replyTo?.text).toBe('[贴纸]');
      expect((await video.downloadReplied!())[0]?.sticker).toEqual({});

      for (const id of ['broken', 'fake']) {
        const failed = await animated(id, '😂');
        expect(failed.replyTo?.text).toBe('[贴纸 😂]');
        expect(await failed.downloadReplied!()).toEqual([]);
      }
      const still = await viaSticker({ file_id: 'small', emoji: '😂' });
      expect(still.replyTo?.text).toBe('[图片]');
    });

    it('现下载被回复的图：洛璃自己的、外部回复、文字、语音、没有缩略图的动态贴纸、图片文件、富文本消息没有', async () => {
      const without = [
        replying({ from: botUser, photo: [photo('own', 80, 60)] }),
        replying({ from: bob, text: '文字' }),
        replying({ from: bob, voice: { file_id: 'v', duration: 3 } as never }),
        replying({
          from: bob,
          sticker: { file_id: 'anim', emoji: '😀', is_animated: true } as never,
        }),
        replying({ from: bob, document: { file_id: 'd', mime_type: 'image/png' } as never }),
        replying({
          from: bob,
          rich_message: { blocks: [{ type: 'photo', photo: [photo('rp', 800, 600)] }] },
        } as unknown as Partial<TelegramRaw>),
        message({
          text: '别处的',
          external_reply: {
            origin: { type: 'user', date, sender_user: bob },
            chat: otherGroup,
            photo: [photo('ext', 80, 60)],
          },
        } as Partial<TelegramRaw>),
      ];
      for (const raw of without) {
        const result = await input(raw);
        expect(result?.replyTo).toBeDefined();
        expect(result).not.toHaveProperty('downloadReplied');
      }
    });

    it('被回复的是洛璃自己的消息：标成助手自己的（名字、id 照样记下）', async () => {
      expect((await input(replying({ from: botUser, text: '今晚有雨' })))?.replyTo).toEqual({
        name: 'Nori',
        uid: '999',
        assistant: true,
        createdAt: iso,
        text: '今晚有雨',
        platformMessageId: '3',
      });
    });

    it('被回复的是洛璃发的文件（照片、视频、文件、音频、动图；ADR-0024）：照收到的消息的写法，说明文字接在后面，不下载', async () => {
      const { options, downloads } = downloader();
      const textOf = async (fields: Partial<TelegramRaw>) => {
        const replyTo = (
          await toAppendInput([replying({ from: botUser, ...fields })], {
            ...options,
            bot: { id: '999' },
          })
        )?.replyTo;
        expect(replyTo?.assistant).toBe(true);
        return replyTo?.text;
      };
      const file = { file_id: 'f', file_unique_id: 'u' };
      expect(await textOf({ photo: [photo('p', 1280, 960)], caption: '看看这些' })).toBe(
        '[图片]\n看看这些',
      );
      expect(
        await textOf({
          video: {
            ...file,
            width: 640,
            height: 360,
            duration: 13,
            file_name: 'clip.mp4',
            mime_type: 'video/mp4',
          },
          caption: '一段视频',
        } as Partial<TelegramRaw>),
      ).toBe('[视频 0:13]\n一段视频');
      expect(
        await textOf({
          document: { ...file, file_name: '报告.pdf', mime_type: 'application/pdf' },
        } as Partial<TelegramRaw>),
      ).toBe('[文件 报告.pdf]');
      expect(
        await textOf({
          audio: { ...file, duration: 200, file_name: 'song.mp3', mime_type: 'audio/mpeg' },
        } as Partial<TelegramRaw>),
      ).toBe('[音频 song.mp3]');
      // 动图：Telegram 同时给 animation 和 document
      expect(
        await textOf({
          animation: { ...file, width: 10, height: 20, duration: 1, file_name: 'fun.gif.mp4' },
          document: { ...file, file_name: 'fun.gif.mp4', mime_type: 'video/mp4' },
        } as Partial<TelegramRaw>),
      ).toBe('[GIF]');
      expect(downloads).toEqual([]);
    });

    it('被回复的消息带 sender_chat：名称取它的标题，uid 取它的 chat id（不管有没有发送者）；都没有时不带', async () => {
      expect(
        (await input(replying({ sender_chat: channel, text: '频道的帖子' })))?.replyTo,
      ).toEqual({
        name: '某频道',
        uid: '-1009',
        createdAt: iso,
        text: '频道的帖子',
        platformMessageId: '3',
      });
      // 频道自动转进讨论群的帖子：发送者是 Telegram 给的假用户，不用它
      const telegram: TelegramUser = { id: 777000, is_bot: false, first_name: 'Telegram' };
      expect(
        (await input(replying({ from: telegram, sender_chat: channel, text: '频道的帖子' })))
          ?.replyTo,
      ).toEqual({
        name: '某频道',
        uid: '-1009',
        createdAt: iso,
        text: '频道的帖子',
        platformMessageId: '3',
      });
      // 匿名管理员：sender_chat 是这个群自己
      const anonymous: TelegramUser = {
        id: 1087968824,
        is_bot: true,
        first_name: 'Group',
        username: 'GroupAnonymousBot',
      };
      expect(
        (await input(replying({ from: anonymous, sender_chat: group, text: '群公告' })))?.replyTo,
      ).toEqual({
        name: '读书会',
        uid: '-1001',
        createdAt: iso,
        text: '群公告',
        platformMessageId: '3',
      });
      // 标题读不出来：照发送者写
      expect(
        (
          await input(
            replying({ from: bob, sender_chat: { ...channel, title: ' ' }, text: '那条' }),
          )
        )?.replyTo,
      ).toEqual({
        name: 'Bob Lee',
        uid: '22',
        createdAt: iso,
        text: '那条',
        platformMessageId: '3',
      });
      const nobody = await input(replying({ text: '谁发的' }));
      expect(nobody).toMatchObject({ text: '我的回复' });
      expect(nobody).not.toHaveProperty('replyTo');
    });

    it('被回复的是服务消息、长得不对的：没有内容，被回复者照样带', async () => {
      expect(
        (await input(replying({ from: bob, new_chat_members: [bob] } as Partial<TelegramRaw>)))
          ?.replyTo,
      ).toEqual({ name: 'Bob Lee', uid: '22', createdAt: iso, platformMessageId: '3' });
      expect(
        (await input(replying({ from: bob, photo: [null] as never, date: 'x' as never })))?.replyTo,
      ).toEqual({ name: 'Bob Lee', uid: '22', platformMessageId: '3' });
    });

    it('话题群里「回复」话题第一条的不带；话题里真的回复某条消息的带', async () => {
      const topic = { is_topic_message: true, message_thread_id: 100 };
      const start = await input(
        message({
          text: '话题里说话',
          ...topic,
          reply_to_message: repliedTo({ message_id: 100, from: bob, text: '话题' }),
        }),
      );
      expect(start).not.toHaveProperty('replyTo');
      const real = await input(
        message({
          text: '回复那条',
          ...topic,
          reply_to_message: repliedTo({ message_id: 105, from: bob, text: '那条' }),
        }),
      );
      expect(real?.replyTo).toEqual({
        name: 'Bob Lee',
        uid: '22',
        createdAt: iso,
        text: '那条',
        platformMessageId: '105',
      });
    });

    it('别的聊天里的消息（external_reply）：被回复者照来源的四种写；内容只有引用的一段；标明在别的聊天里', async () => {
      const external = (origin: unknown, quote?: string) =>
        input(
          message({
            text: '回复别处的',
            external_reply: { origin, chat: channel, message_id: 8 },
            ...(quote ? { quote: { text: quote, position: 0 } } : {}),
          } as Partial<TelegramRaw>),
        );
      expect(
        (await external({ type: 'channel', date, chat: channel, message_id: 8 }, '引用的一段'))
          ?.replyTo,
      ).toEqual({ name: '某频道', createdAt: iso, text: '引用的一段', external: true });
      expect((await external({ type: 'user', date, sender_user: bob }))?.replyTo).toEqual({
        name: 'Bob Lee',
        uid: '22',
        createdAt: iso,
        external: true,
      });
      expect(
        (await external({ type: 'hidden_user', date, sender_user_name: '神秘人' }))?.replyTo,
      ).toEqual({ name: '神秘人', createdAt: iso, external: true });
      expect((await external({ type: 'chat', date, sender_chat: otherGroup }))?.replyTo).toEqual({
        name: '别的群',
        createdAt: iso,
        external: true,
      });
      // 来源是 bot 自己
      expect(
        (await external({ type: 'user', date, sender_user: botUser }, '洛璃说的'))?.replyTo,
      ).toEqual({
        name: 'Nori',
        uid: '999',
        assistant: true,
        createdAt: iso,
        text: '洛璃说的',
        external: true,
      });
      // 来源认不出：不带
      const unknown = await external({ type: 'story', date });
      expect(unknown).toMatchObject({ text: '回复别处的' });
      expect(unknown).not.toHaveProperty('replyTo');
    });

    it('bot 的 id 还没拿到时：回复它的消息不标成助手自己的', async () => {
      const result = await toAppendInput([replying({ from: botUser, text: '今晚有雨' })], {
        ...downloader().options,
        bot: {},
      });
      expect(result?.replyTo).toEqual({
        name: 'Nori',
        uid: '999',
        createdAt: iso,
        text: '今晚有雨',
        platformMessageId: '3',
      });
    });

    it('相册取第一条带着回复信息的', async () => {
      const result = await input([
        message({ message_id: 31, photo: [photo('p1', 8, 8)] }),
        message({
          message_id: 32,
          photo: [photo('p2', 8, 8)],
          reply_to_message: repliedTo({ from: bob, text: '第一个回复' }),
        }),
        message({
          message_id: 33,
          photo: [photo('p3', 8, 8)],
          reply_to_message: repliedTo({ from: alice, text: '第二个回复' }),
        }),
      ]);
      expect(result?.replyTo).toEqual({
        name: 'Bob Lee',
        uid: '22',
        createdAt: iso,
        text: '第一个回复',
        platformMessageId: '3',
      });
    });
  });

  describe('被回复的是洛璃带着用量尾部的消息：去掉尾部再取文字', () => {
    const footer = usageFooter({ input: 4976, cacheRead: 4096, output: 135 }, 3200);
    const reply = (replied: Partial<TelegramRaw>, fields: Partial<TelegramRaw> = {}) =>
      input(message({ text: '那明天呢', reply_to_message: repliedTo(replied), ...fields }));
    /** 洛璃发出的富文本消息（照发出去时的块，再从 Telegram 收回来） */
    const richFrom = (text: string, withFooter?: string) =>
      ({
        rich_message: richMessage(
          markdownBlocks(text).map((part) => part.block),
          withFooter,
        ),
      }) as unknown as Partial<TelegramRaw>;

    it('普通消息：去掉斜体的那一行连同前面的空行；尾部单独成一条时没有内容', async () => {
      expect(
        (await reply({ from: botUser, ...plainWithFooter('今晚有雨，记得带伞', footer) }))?.replyTo,
      ).toEqual({
        name: 'Nori',
        uid: '999',
        assistant: true,
        createdAt: iso,
        text: '今晚有雨，记得带伞',
        platformMessageId: '3',
      });
      expect((await reply({ from: botUser, ...plainWithFooter('', footer) }))?.replyTo).toEqual({
        name: 'Nori',
        uid: '999',
        assistant: true,
        createdAt: iso,
        platformMessageId: '3',
      });
    });

    it('富文本消息：去掉末尾的分隔线和下标段落；尾部单独成一条时没有内容', async () => {
      expect(
        (await reply({ from: botUser, ...richFrom('今晚有雨，**记得带伞**', footer) }))?.replyTo
          ?.text,
      ).toBe('今晚有雨，**记得带伞**');
      // 正文自己有分隔线：只去掉尾部的
      expect(
        (await reply({ from: botUser, ...richFrom('上面\n\n---\n\n下面', footer) }))?.replyTo?.text,
      ).toBe('上面\n\n---\n\n下面');
      const linked = await reply({
        from: botUser,
        ...richFrom('新图 [来源](https://example.com/p/1)', footer),
      });
      expect(linked?.replyTo).toMatchObject({
        text: '新图 来源',
        links: [{ text: '来源', url: 'https://example.com/p/1', at: [3, 5] }],
      });
      expect(
        (
          await reply({
            from: botUser,
            rich_message: richMessage([], footer),
          } as unknown as Partial<TelegramRaw>)
        )?.replyTo,
      ).toEqual({
        name: 'Nori',
        uid: '999',
        assistant: true,
        createdAt: iso,
        platformMessageId: '3',
      });
    });

    it('别人的消息长得一样也不去', async () => {
      expect(
        (await reply({ from: bob, ...plainWithFooter('我的话', '我自己写的斜体') }))?.replyTo?.text,
      ).toBe('我的话\n\n我自己写的斜体');
    });

    it('对方选了一段引用：照旧用引用的那一段', async () => {
      expect(
        (
          await reply({ from: botUser, ...plainWithFooter('今晚有雨，记得带伞', footer) }, {
            quote: { text: '记得带伞', position: 5 },
          } as Partial<TelegramRaw>)
        )?.replyTo?.text,
      ).toBe('记得带伞');
    });
  });

  describe('引用的一段在富文本里（quote.text 是空的）', () => {
    const richQuote = {
      quote: {
        text: '',
        position: 0,
        rich_texts: [
          '今晚',
          { type: 'bold', text: '有雨' },
          ['记得', { type: 'italic', text: '带伞' }],
        ],
      },
    } as Partial<TelegramRaw>;

    it('读 rich_texts：各段之间换行（核心再压成空格），写法同富文本消息的正文', async () => {
      expect(
        (
          await input(
            message({
              text: '那明天呢',
              reply_to_message: repliedTo({ from: bob, text: '整条消息' }),
              ...richQuote,
            }),
          )
        )?.replyTo?.text,
      ).toBe('今晚\n**有雨**\n记得*带伞*');
      // 别的聊天里的也一样
      expect(
        (
          await input(
            message({
              text: '那明天呢',
              external_reply: { origin: { type: 'user', date, sender_user: bob } },
              ...richQuote,
            } as Partial<TelegramRaw>),
          )
        )?.replyTo?.text,
      ).toBe('今晚\n**有雨**\n记得*带伞*');
    });

    it('rich_texts 也读不出字：同一个聊天里退回取被回复消息开头的一段；别的聊天里没有内容', async () => {
      for (const quote of [
        { text: '', position: 0 },
        { text: '  ', position: 0, rich_texts: [] },
        { text: '', position: 0, rich_texts: '不是数组' },
        { text: '', position: 0, rich_texts: [{ type: 'anchor', name: 'a' }] },
      ]) {
        expect(
          (
            await input(
              message({
                text: '那明天呢',
                reply_to_message: repliedTo({ from: bob, text: '整条消息' }),
                quote,
              } as Partial<TelegramRaw>),
            )
          )?.replyTo?.text,
          JSON.stringify(quote),
        ).toBe('整条消息');
        expect(
          (
            await input(
              message({
                text: '那明天呢',
                external_reply: { origin: { type: 'user', date, sender_user: bob } },
                quote,
              } as Partial<TelegramRaw>),
            )
          )?.replyTo,
          JSON.stringify(quote),
        ).toEqual({ name: 'Bob Lee', uid: '22', createdAt: iso, external: true });
      }
    });

    it('套得太深的 rich_texts：当没有引用，退回开头的一段', async () => {
      let deep: unknown = '最里面';
      for (let i = 0; i < 100_000; i++) deep = [deep];
      expect(
        (
          await input(
            message({
              text: '那明天呢',
              reply_to_message: repliedTo({ from: bob, text: '整条消息' }),
              quote: { text: '', position: 0, rich_texts: [deep] },
            } as Partial<TelegramRaw>),
          )
        )?.replyTo?.text,
      ).toBe('整条消息');
    });
  });

  it('external_reply 的 chat 就是这个聊天（同一个群里别的话题）：不算别的聊天，不写 external；没有 chat 时照旧算', async () => {
    const origin = { type: 'user', date, sender_user: bob };
    const viaTopic = await input(
      message({
        text: '回复另一个话题里的',
        external_reply: { origin, chat: group, message_id: 8 },
      } as Partial<TelegramRaw>),
    );
    expect(viaTopic?.replyTo).toEqual({ name: 'Bob Lee', uid: '22', createdAt: iso });
    const noChat = await input(
      message({ text: '回复别处的', external_reply: { origin } } as Partial<TelegramRaw>),
    );
    expect(noChat?.replyTo).toEqual({ name: 'Bob Lee', uid: '22', createdAt: iso, external: true });
  });

  it('同一个聊天里被回复者的名称只有空白：取不到名称，不带回复信息', async () => {
    for (const replied of [
      { from: { ...bob, first_name: '  ', last_name: undefined } },
      { sender_chat: { ...channel, title: ' ' } },
    ]) {
      const result = await input(
        message({ text: '我的回复', reply_to_message: repliedTo({ ...replied, text: '那条' }) }),
      );
      expect(result, JSON.stringify(replied)).toMatchObject({ text: '我的回复' });
      expect(result, JSON.stringify(replied)).not.toHaveProperty('replyTo');
    }
  });
});

describe('代发的群和频道当发言人（sender_chat）', () => {
  const channel: TelegramChat = { id: -100200, type: 'channel', title: '洛璃频道' };
  // Telegram 给这几种消息的发送者都是假用户
  const anonymousAdmin: TelegramUser = {
    id: 1087968824,
    is_bot: true,
    first_name: 'Group',
    username: 'GroupAnonymousBot',
  };
  const telegram: TelegramUser = { id: 777000, is_bot: false, first_name: 'Telegram' };
  const authorOf = async (fields: Partial<TelegramRaw>) =>
    (await toAppendInput([message(fields)], downloader().options))?.author;

  it('匿名管理员的消息：发言人是这个群（标题、chat id）', async () => {
    expect(await authorOf({ from: anonymousAdmin, sender_chat: group, text: '群公告' })).toEqual({
      id: '-1001',
      name: '读书会',
    });
  });

  it('普通用户的消息照旧；sender_chat 的标题读不出来、不是对象、没有 id 时照发送者', async () => {
    expect(await authorOf({ text: '你好' })).toEqual({ id: '11', name: 'Alice Liddell' });
    for (const sender_chat of [
      { ...channel, title: '  ' },
      { id: -100200, type: 'channel' },
      { type: 'channel', title: '洛璃频道' },
      '洛璃频道',
      null,
    ]) {
      expect(
        await authorOf({ from: telegram, sender_chat, text: '帖子' } as Partial<TelegramRaw>),
        JSON.stringify(sender_chat),
      ).toEqual({ id: '777000', name: 'Telegram' });
    }
    // 没有发送者的照旧不记录
    expect(await authorOf({ from: undefined, sender_chat: channel, text: '帖子' })).toBeUndefined();
  });

  it('相册取第一条的发言人', async () => {
    const input = await toAppendInput(
      [
        message({
          message_id: 71,
          from: telegram,
          sender_chat: channel,
          photo: [photo('c1', 8, 8)],
          caption: '两张',
        }),
        message({ message_id: 72, photo: [photo('c2', 8, 8)] }),
      ],
      downloader().options,
    );
    expect(input?.author).toEqual({ id: '-100200', name: '洛璃频道' });
  });
});

describe('用户名（记成带 @ 的）', () => {
  const date = 1793340000;
  const iso = new Date(date * 1000).toISOString();
  const carol: TelegramUser = {
    id: 33,
    is_bot: false,
    first_name: 'Carol',
    username: 'carol_c',
  };
  const botUser: TelegramUser = { id: 999, is_bot: true, first_name: 'Nori', username: 'nori_bot' };
  const publicChannel: TelegramChat = {
    id: -100200,
    type: 'channel',
    title: '洛璃频道',
    username: 'luoli_channel',
  };
  const publicGroup: TelegramChat = { ...group, username: 'reading_club' };
  async function input(raws: TelegramRaw | TelegramRaw[]) {
    return toAppendInput([raws].flat(), { ...downloader().options, bot: { id: '999' } });
  }

  it('发言人：普通用户取 from.username；代发的群、频道取它们的（公开的才有）；没有的不带', async () => {
    expect((await input(message({ from: carol, text: '你好' })))?.author).toEqual({
      id: '33',
      name: 'Carol',
      username: '@carol_c',
    });
    expect((await input(message({ text: '你好' })))?.author).toEqual({
      id: '11',
      name: 'Alice Liddell',
    });
    const telegram: TelegramUser = {
      id: 777000,
      is_bot: false,
      first_name: 'Telegram',
      username: 'telegram',
    };
    expect(
      (await input(message({ from: telegram, sender_chat: publicChannel, text: '帖子' })))?.author,
    ).toEqual({ id: '-100200', name: '洛璃频道', username: '@luoli_channel' });
    // 私有的群（没有 username）：不带，也不拿假用户的
    expect(
      (await input(message({ from: telegram, sender_chat: group, text: '公告' })))?.author,
    ).toEqual({ id: '-1001', name: '读书会' });
    expect(
      (await input(message({ from: telegram, sender_chat: publicGroup, text: '公告' })))?.author,
    ).toEqual({ id: '-1001', name: '读书会', username: '@reading_club' });
  });

  it('读不出、不是字符串、只有空白的当作没有', async () => {
    for (const username of [42, null, '', '  ', { name: 'x' }]) {
      expect(
        (await input(message({ from: { ...carol, username } as never, text: '你好' })))?.author,
        JSON.stringify(username),
      ).toEqual({ id: '33', name: 'Carol' });
    }
  });

  it('转发的来源：用户取来源用户的；隐藏身份的没有；群、频道取那个群、频道的', async () => {
    const forwarded = (origin: unknown) =>
      input(message({ text: '转发的', forward_origin: origin } as Partial<TelegramRaw>));
    expect((await forwarded({ type: 'user', date, sender_user: carol }))?.forward).toEqual({
      name: 'Carol',
      type: 'user',
      uid: '33',
      username: '@carol_c',
      createdAt: iso,
    });
    expect(
      (await forwarded({ type: 'hidden_user', date, sender_user_name: '神秘人', username: 'x' }))
        ?.forward,
    ).toEqual({ name: '神秘人', type: 'user', createdAt: iso });
    expect((await forwarded({ type: 'chat', date, sender_chat: publicGroup }))?.forward).toEqual({
      name: '读书会',
      type: 'group',
      username: '@reading_club',
      createdAt: iso,
    });
    expect(
      (await forwarded({ type: 'channel', date, chat: publicChannel, message_id: 5 }))?.forward,
    ).toEqual({ name: '洛璃频道', type: 'channel', username: '@luoli_channel', createdAt: iso });
    // 没有用户名的来源：不带 username
    expect(
      (
        await forwarded({
          type: 'channel',
          date,
          chat: { ...publicChannel, username: undefined },
          message_id: 5,
        })
      )?.forward,
    ).toEqual({ name: '洛璃频道', type: 'channel', createdAt: iso });
  });

  it('被回复的人：同一个聊天里照发言人的规矩取；是 bot 自己的消息时不带；别的聊天里照来源的规矩取', async () => {
    const replying = (replied: Partial<TelegramRaw>) =>
      input(
        message({
          text: '回复',
          reply_to_message: { message_id: 3, date, chat: group, ...replied } as TelegramRaw,
        }),
      );
    expect((await replying({ from: carol, text: '那条' }))?.replyTo).toEqual({
      name: 'Carol',
      uid: '33',
      username: '@carol_c',
      createdAt: iso,
      text: '那条',
      platformMessageId: '3',
    });
    expect(
      (await replying({ from: { ...carol, id: 7 }, sender_chat: publicChannel, text: '帖子' }))
        ?.replyTo,
    ).toEqual({
      name: '洛璃频道',
      uid: '-100200',
      username: '@luoli_channel',
      createdAt: iso,
      text: '帖子',
      platformMessageId: '3',
    });
    expect((await replying({ from: botUser, text: '今晚有雨' }))?.replyTo).toEqual({
      name: 'Nori',
      uid: '999',
      assistant: true,
      createdAt: iso,
      text: '今晚有雨',
      platformMessageId: '3',
    });
    const external = await input(
      message({
        text: '回复',
        external_reply: {
          origin: { type: 'user', date, sender_user: carol },
          chat: { id: -1002, type: 'supergroup', title: '别的群' },
        },
        quote: { text: '引用的', position: 0 },
      } as Partial<TelegramRaw>),
    );
    expect(external?.replyTo).toEqual({
      name: 'Carol',
      uid: '33',
      username: '@carol_c',
      createdAt: iso,
      text: '引用的',
      external: true,
    });
    const externalBot = await input(
      message({
        text: '回复',
        external_reply: {
          origin: { type: 'user', date, sender_user: botUser },
          chat: { id: -1002, type: 'supergroup', title: '别的群' },
        },
      } as Partial<TelegramRaw>),
    );
    expect(externalBot?.replyTo).not.toHaveProperty('username');
    expect(externalBot?.replyTo).toMatchObject({ assistant: true });
  });
});
