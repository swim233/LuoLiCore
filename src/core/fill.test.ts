import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createConversation,
  createMemoryFileStore,
  createMemoryStorage,
  editMessage,
  type AppendFile,
  type AppendInput,
  type CaptionImage,
  type MissingImage,
} from './index.js';
import { fillImage, fillStickerMotion } from './fill.js';
import { afterTicks, answer, fixedSettings, lags, promptOf, readAll } from './test-kit.js';
import { testPrompts } from './test-prompts.js';

// 补上记下消息时没拿到的图（append 的 missing）：每一条都和「当时就拿到了」记下的那条逐项比

const alice = { id: 'u-alice', name: 'Alice' };
const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

const picture = (name: string, more: Partial<AppendFile> = {}): AppendFile => ({
  data: Uint8Array.from([...png, ...new TextEncoder().encode(name)]),
  mediaType: 'image/png',
  ...more,
});

async function setup() {
  const storage = createMemoryStorage();
  const store = await storage.openConversation(
    await storage.createConversation({ platform: 'telegram' }),
  );
  const model = new MockLanguageModelV4({
    doStream: async () => ({ stream: simulateReadableStream({ chunks: answer('好') }) }),
  });
  const described: CaptionImage[] = [];
  const conversation = createConversation({
    settings: fixedSettings({ model }),
    prompts: testPrompts('你是测试助手'),
    store,
    fileStore: createMemoryFileStore(),
    captions: {
      enabled: () => false,
      request: (images) => described.push(...images),
      lookup: async () => new Map(),
      wait: async () => 'settled',
    },
  });
  /** 记下一条平台消息，每次的 id、时间都一样 */
  const append = (input: Omit<AppendInput, 'author'>) =>
    conversation.append({
      author: alice,
      createdAt: '2026-12-24T01:00:00.000Z',
      platformMessageId: '7',
      ...input,
    });
  /** 存下的那条；id 是现生成的，去掉。哪几张是补的也去掉，只给拒收时用（见 image-fallback.test.ts） */
  const stored = async () => {
    const message = (await store.findByPlatformMessageId('7'))!;
    return { ...message, id: '', metadata: { ...message.metadata!, filledImages: undefined } };
  };
  return { store, model, conversation, append, stored, described };
}

/** 当时就拿到了的样子 */
async function received(input: Omit<AppendInput, 'author'>) {
  const { append, stored } = await setup();
  await append(input);
  return stored();
}

afterEach(() => {
  vi.useRealTimers();
});

describe('补上当时没拿到的图', () => {
  it('相册：缺的几张先后补到、先补后面的，都回到各自的位置，记着来自哪一条；占位一行行去掉，别的字不动', async () => {
    const album = ['7', '8', '9', '10'].map((id) => picture(id, { platformMessageId: id }));
    const text = '[视频 0:12]\n[图片下载失败] 是谁写的';
    const all = await received({ text, files: album });
    // 第二张在，别的都缺；说明文字里也有一样的字
    const failed = '[图片下载失败]';
    const lines = `[视频 0:12]\n${failed}\n${failed}\n${failed}\n${failed} 是谁写的`;
    const missing = [0, 2, 3].map((at, index): MissingImage => ({
      at,
      placeholder: failed,
      offset: 10 + 9 * index,
    }));
    for (const { offset } of missing) expect(lines.slice(offset)).toMatch(/^\[图片下载失败\]/);

    for (const order of [
      [0, 2, 3],
      [3, 2, 0],
      [2, 0, 3],
    ]) {
      const { conversation, append, stored } = await setup();
      await append({ text: lines, files: [album[1]!], missing });
      for (const at of order) {
        const filled = await conversation.fillImage({
          platformMessageId: '7',
          at,
          file: album[at]!,
        });
        expect(filled?.parts).toEqual((await stored()).parts);
      }
      expect(await stored()).toEqual(all);
    }
  });

  it('占位在正文中间的（mark）换成该写的字，后面的占位跟着挪；末尾的占位连同前面的换行去掉；没有字了就不留空的文字', async () => {
    const middle = await setup();
    await middle.append({
      text: '甲 [没下到] 乙 [没下到] 丙',
      missing: [
        { at: 0, placeholder: '[没下到]', offset: 2, mark: '[图]' },
        { at: 1, placeholder: '[没下到]', offset: 10, mark: '[图]' },
      ],
    });
    const fill = (at: number) => ({ platformMessageId: '7', at, file: picture(`p${at}`) });
    await middle.conversation.fillImage(fill(0));
    expect(await middle.stored()).toMatchObject({
      parts: [{ text: '甲 [图] 乙 [没下到] 丙' }, {}],
    });
    await middle.conversation.fillImage(fill(1));
    expect(await middle.stored()).toEqual(
      await received({ text: '甲 [图] 乙 [图] 丙', files: [picture('p0'), picture('p1')] }),
    );

    const last = await setup();
    await last.append({
      text: '上面\n[没下到]',
      missing: [{ at: 0, placeholder: '[没下到]', offset: 3 }],
    });
    await last.conversation.fillImage(fill(0));
    expect(await last.stored()).toEqual(await received({ text: '上面', files: [picture('p0')] }));

    const only = await setup();
    await only.append({
      text: '[没下到]',
      missing: [{ at: 0, placeholder: '[没下到]', offset: 0 }],
    });
    await only.conversation.fillImage(fill(0));
    expect(await only.stored()).toEqual(await received({ text: '', files: [picture('p0')] }));
  });

  it('贴纸标明是贴纸，带着 emoji、原文件；只差原文件的补进贴纸的标记，正文、图都不动', async () => {
    const motion = {
      data: Uint8Array.from([0x1f, 0x8b, 0x08]),
      mediaType: 'application/x-tgsticker',
    };
    const sticker = picture('s', { sticker: { emoji: '😂', motion } });
    const all = await received({ text: '', files: [sticker] });
    expect(all.metadata?.stickers?.[0]?.motion).toBeDefined();

    const image = await setup();
    const missing = [{ at: 0, placeholder: '[贴纸 😂]', offset: 0 }];
    await image.append({ text: '[贴纸 😂]', missing });
    await image.conversation.fillImage({ platformMessageId: '7', at: 0, file: sticker });
    expect(await image.stored()).toEqual(all);

    const late = await setup();
    await late.append({ text: '', files: [picture('s', { sticker: { emoji: '😂' } })] });
    const fill = { platformMessageId: '7', motion };
    expect(await late.conversation.fillStickerMotion(fill)).toMatchObject({ parts: all.parts });
    expect(await late.stored()).toEqual(all);
    expect(await late.conversation.fillStickerMotion(fill)).toBeUndefined();
  });

  it('消息被编辑过、占位已经不在了：只把图放进去，新的正文、编辑的时间照旧', async () => {
    const { store, conversation, append, stored } = await setup();
    await append({
      text: '[没下到]\n旧的说明',
      missing: [{ at: 0, placeholder: '[没下到]', offset: 0 }],
    });
    // 新的正文里别处有一样的字
    const text = '新的说明，引一句[没下到]';
    await editMessage(store, { platformMessageId: '7', text, editedAt: '编辑' });
    await conversation.fillImage({ platformMessageId: '7', at: 0, file: picture('p') });

    const all = await received({ text, files: [picture('p')] });
    expect(await stored()).toEqual({ ...all, metadata: { ...all.metadata, editedAt: '编辑' } });
  });

  it('拿到的不是图片（给 text）：占位换成它，别的缺着的照样能补', async () => {
    const { conversation, append, stored } = await setup();
    await append({
      text: '[没下到]\n[没下到]\n说明',
      missing: [
        { at: 0, placeholder: '[没下到]', offset: 0 },
        { at: 1, placeholder: '[没下到]', offset: 6 },
      ],
    });
    await conversation.fillImage({ platformMessageId: '7', at: 0, text: '[读不了的文件]' });
    await conversation.fillImage({ platformMessageId: '7', at: 1, file: picture('p') });
    expect(await stored()).toEqual(
      await received({ text: '[读不了的文件]\n说明', files: [picture('p')] }),
    );
  });

  it('消息不在、已经补过、本来就不缺：什么都不改', async () => {
    const { conversation, append, stored } = await setup();
    await append({ text: '[没下到]', missing: [{ at: 0, placeholder: '[没下到]', offset: 0 }] });
    const fill = { platformMessageId: '7', at: 0, file: picture('p') };
    expect(await conversation.fillImage({ ...fill, platformMessageId: '8' })).toBeUndefined();
    expect(await conversation.fillImage({ ...fill, at: 1 })).toBeUndefined();
    await conversation.fillImage(fill);
    const before = await stored();
    expect(await conversation.fillImage(fill)).toBeUndefined();
    expect(await stored()).toEqual(before);
  });

  it('消息已经移出了上下文：图、换占位的字、贴纸的原文件都不补，消息一字不变，也不写描述', async () => {
    const { conversation, append, stored, described } = await setup();
    const sticker = picture('s', { sticker: { emoji: '😂' } });
    await append({
      text: '[没下到]',
      files: [sticker],
      missing: [{ at: 0, placeholder: '[没下到]', offset: 0 }],
    });
    await conversation.dismiss({ platformMessageId: '7', by: alice });
    const before = await stored();
    described.length = 0;

    const fill = { platformMessageId: '7', at: 0 };
    expect(await conversation.fillImage({ ...fill, file: picture('p') })).toBeUndefined();
    expect(await conversation.fillImage({ ...fill, text: '[读不了的文件]' })).toBeUndefined();
    const motion = { data: Uint8Array.from([0x1f, 0x8b, 8]), mediaType: 'application/x-tgsticker' };
    expect(
      await conversation.fillStickerMotion({ platformMessageId: '7', motion }),
    ).toBeUndefined();
    expect(await stored()).toEqual(before);
    expect(described).toEqual([]);
  });

  // 谁先开始都试：先开始的、后开始的各晚 0 到 39 个微任务
  const starts = lags.flatMap((lag) => [
    { fill: 0, other: lag },
    { fill: lag, other: 0 },
  ]);
  const image = { part: { type: 'file', mediaType: 'image/png', url: 'luoli-file:p' } } as const;

  it('补图、补原文件的同时移出上下文：标记总在；先移除成了的什么都不补，否则补上的也在', async () => {
    const seen = new Set<boolean>();
    for (const start of starts) {
      const { store, conversation, append } = await setup();
      await append({
        text: '[没下到]',
        files: [picture('s', { sticker: { emoji: '😂' } })],
        missing: [{ at: 1, placeholder: '[没下到]', offset: 0 }],
      });
      const target = { platformMessageId: '7' };
      const [filled, moved] = await Promise.all([
        afterTicks(start.fill).then(() => fillImage(store, { ...target, at: 1, image })),
        afterTicks(start.fill).then(() =>
          fillStickerMotion(store, { ...target, motion: 'luoli-file:m' }),
        ),
        afterTicks(start.other).then(() => conversation.dismiss({ ...target, by: alice })),
      ]);
      const { metadata, parts } = (await store.findByPlatformMessageId('7'))!;
      const urls = parts.flatMap((part) => (part.type === 'file' ? [part.url] : []));
      expect({
        start,
        marked: metadata?.dismissed !== undefined,
        image: urls.includes('luoli-file:p'),
        motion: metadata?.stickers?.[0]?.motion !== undefined,
      }).toEqual({
        start,
        marked: true,
        image: filled !== undefined,
        motion: moved !== undefined,
      });
      seen.add(filled !== undefined);
    }
    // 两种先后都碰到了
    expect(seen).toEqual(new Set([true, false]));
  });

  it('刚补上、还没排描述时移出了上下文：不写描述', async () => {
    const { store, conversation, append, described } = await setup();
    await append({ text: '[没下到]', missing: [{ at: 0, placeholder: '[没下到]', offset: 0 }] });
    const currentSegment = store.currentSegment.bind(store);
    // 图写进历史以后头一次看当前段时，移除赶在前面做完
    vi.spyOn(store, 'currentSegment').mockImplementationOnce(async () => {
      expect(await conversation.dismiss({ platformMessageId: '7', by: alice })).toMatchObject({
        result: 'dismissed',
      });
      return currentSegment();
    });
    const fill = { platformMessageId: '7', at: 0, file: picture('p') };
    expect((await conversation.fillImage(fill))?.parts).toHaveLength(1);
    expect(described).toEqual([]);
  });

  it('补图的同时编辑：图和新的正文都在', async () => {
    for (const start of starts) {
      const { store, append } = await setup();
      await append({
        text: '[没下到]\n旧的说明',
        missing: [{ at: 0, placeholder: '[没下到]', offset: 0 }],
      });
      const edit = { platformMessageId: '7', text: '新的说明', editedAt: '编辑' };
      await Promise.all([
        afterTicks(start.fill).then(() =>
          fillImage(store, { platformMessageId: '7', at: 0, image }),
        ),
        afterTicks(start.other).then(() => editMessage(store, edit)),
      ]);
      const { metadata, parts } = (await store.findByPlatformMessageId('7'))!;
      expect({
        start,
        editedAt: metadata?.editedAt,
        missing: metadata?.missingImages,
        parts,
      }).toEqual({
        start,
        editedAt: '编辑',
        missing: undefined,
        parts: [{ type: 'text', text: '新的说明' }, image.part],
      });
    }
  });

  it('在当前段里的写描述（只写补上的那张）；清空以后补到的不写，之后的请求逐字节不变', async () => {
    const input = {
      text: '[没下到]\n看',
      files: [picture('在的')],
      missing: [{ at: 0, placeholder: '[没下到]', offset: 0 }],
    };
    const fill = { platformMessageId: '7', at: 0, file: picture('补的') };

    const current = await setup();
    await current.append(input);
    current.described.length = 0;
    await current.conversation.fillImage(fill);
    const [, added] = (await current.stored()).parts;
    expect(current.described).toEqual([{ url: (added as { url: string }).url, kind: 'image' }]);
    await readAll(current.conversation.reply());
    expect(JSON.stringify(promptOf(current.model, 0))).not.toContain('没下到');

    // system 里写着什么时候清空的
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-24T02:00:00.000Z') });
    const promptAfterClear = async (late: boolean) => {
      const { conversation, model, append, stored, described } = await setup();
      await append(input);
      await conversation.clear({ by: alice });
      described.length = 0;
      if (late) await conversation.fillImage(fill);
      expect(described).toEqual([]);
      expect((await stored()).parts).toHaveLength(late ? 3 : 2);
      await append({ platformMessageId: '9', text: '接着聊' });
      await readAll(conversation.reply());
      return JSON.stringify(model.doStreamCalls[0]!.prompt);
    };
    const prompt = await promptAfterClear(true);
    expect(prompt).toContain('接着聊');
    expect(prompt).toBe(await promptAfterClear(false));
  });
});
