import { afterAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  createConversation,
  createMemoryFileStore,
  defineTool,
  installTools,
  runWorker,
  TextAndImages,
  type Captioner,
  type ImageCaption,
  type Message,
  type MessageChunk,
  type ModelSource,
  type NewFile,
} from '../core/index.js';
import { createMemoryStore } from '../core/storage/memory.js';
import { fixedSettings, logsOf, readAll, recordingLogger, until } from '../core/test-kit.js';
import { testPrompts } from '../core/test-prompts.js';
import { closeAll } from '../net/test-server.js';
import {
  callsTool,
  cases,
  delta,
  inTurn,
  lastOnes,
  refuses,
  says,
  startSource,
  thinksAndCalls,
  timeouts,
  unreachable,
  type Received,
  type Respond,
  type Started,
} from './test-sources.js';

// 换来源时请求里的图，用真的本地 HTTP 服务看发出去的请求体：
// - 有一家拒收图片、别的各种失败，几家都不行以后换成占位，从最早拒收的那一家重新来；
// - 发给不支持图片的来源时换成描述。
// 每一家收下、拒收、失败的全部组合见 src/core/request-images.test.ts

afterAll(closeAll);

const alice = { id: 'u1', name: 'Alice' };
const picture = (seed: number): NewFile => ({
  data: Uint8Array.from([
    ...[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    ...[0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52],
    ...[0, 0, 3, 32, 0, 0, 2, 88, 8, 6, 0, 0, 0, seed],
  ]),
  mediaType: 'image/png',
});

/** 用这几家的一个会话，有一个工具返回 snapped。captions 是存着的描述，图像描述生成关着 */
function open(
  started: readonly Started[],
  {
    maxRetries = 2,
    extras = () => ({}),
    snapped = new TextAndImages({ text: '响了', images: [picture(1)] }),
    captions = {},
    lookup,
  }: {
    maxRetries?: number;
    extras?: (name: string) => Partial<ModelSource>;
    snapped?: TextAndImages;
    captions?: Record<string, ImageCaption>;
    lookup?: Captioner['lookup'];
  } = {},
) {
  const [first, ...rest] = started.map(({ source }) => ({ ...source, ...extras(source.name) }));
  let rings = 0;
  const ring = defineTool({
    name: 'ring',
    description: '摇铃，拍一张',
    input: z.object({}),
    execute: () => {
      rings++;
      return Promise.resolve(snapped);
    },
  });
  const none = () => {
    throw new Error('图像描述生成关着，不该等、不该写');
  };
  const captioner: Pick<Captioner, 'enabled' | 'request' | 'lookup' | 'wait'> = {
    enabled: () => false,
    request: () => 0,
    wait: none,
    lookup:
      lookup ??
      ((urls) =>
        Promise.resolve(
          new Map(
            urls.map((url) => {
              const caption = captions[url];
              return [url, { ...(caption ? { caption } : {}), queued: false }];
            }),
          ),
        )),
  };
  const fileStore = createMemoryFileStore();
  const store = createMemoryStore();
  const { logger, entries } = recordingLogger();
  const conversation = createConversation({
    settings: fixedSettings({
      model: first!.model,
      sources: { sources: [first!, ...rest] },
      maxRetries,
      timeouts,
    }),
    prompts: testPrompts('你是测试助手'),
    store,
    conversationId: 'c1',
    logger,
    tools: installTools([ring], {}).tools,
    fileStore,
    captions: captioner,
  });
  const ask = async (text: string, files: NewFile[] = []) => {
    await conversation.append({ author: alice, text, files });
    return readAll(conversation.reply());
  };
  return { conversation, ask, entries, rings: () => rings };
}

const outline = (chunks: readonly MessageChunk[]) =>
  chunks.flatMap((chunk) => {
    if (chunk.type === 'data-retry') return [`重试 ${chunk.data.phase} ${chunk.data.attempt}`];
    if (chunk.type === 'data-switch') return [chunk.data.text];
    if (chunk.type === 'reset-step') return ['作废'];
    if (chunk.type === 'text-delta') return [`「${chunk.delta}」`];
    if (chunk.type === 'tool-output-available') return ['工具'];
    if (chunk.type === 'error') return [`出错：${chunk.errorText}`];
    return [];
  });
const hasImage = ({ messages }: Received) => JSON.stringify(messages).includes('image_url');
const spoken = (messages: readonly Message[]) =>
  messages
    .filter(({ role }) => role === 'assistant')
    .flatMap(({ parts }) => parts.flatMap((part) => (part.type === 'text' ? [part.text] : [])));
const marks = (messages: readonly Message[]) =>
  messages.flatMap(({ metadata }) => metadata?.unreadableFiles ?? []);

/** 这一步的请求里有图时照 failure 回；没有时说一句。工具的图：第 1 步调工具 */
const withImage =
  (place: string, failure: Respond, text: string) =>
  (received: Received): Respond => {
    if (hasImage(received)) return failure;
    return place === '工具的图' && !received.messages.some(({ role }) => role === 'tool')
      ? callsTool
      : says(text);
  };

/** 最后一家照这种失败用完次数时，流里依次有什么；最后那次的半截也作废 */
function exhausted(name: string): string[] {
  const { began } = cases[name]!;
  const retries = Array.from({ length: lastOnes[name]!.requests - 1 }, (_, i) => i + 1);
  if (began === undefined) return retries.map((attempt) => `重试 request ${attempt}`);
  const spokenHalf = began === '' ? [] : [began];
  return [
    ...retries.flatMap((attempt) => [...spokenHalf, `重试 stream ${attempt}`, '作废']),
    ...spokenHalf,
    '作废',
  ];
}

/** 这种失败也算拒收图片：两家都拒收过，才写标记 */
const refusesToo = new Set(['内容过滤', '400', '说到一半报内容过滤']);

describe.concurrent.each(['用户的图', '工具的图'])('%s：一家拒收，另一家别的失败', (place) => {
  const maxRetriesOf = (name: string) => (name === '连不上' ? unreachable.maxRetries : 2);
  const step = place === '工具的图' ? 1 : 0;
  const files = place === '用户的图' ? [picture(1)] : [];

  it.each(Object.keys(lastOnes))('最后一家%s：换成占位，从拒收的第一家重新来', async (name) => {
    const main = await startSource('主网关', withImage(place, refuses(400), '看不清'));
    const backup = await startSource('备用', withImage(place, cases[name]!.failure, '不该问到'));
    const { conversation, ask, rings } = open([main, backup], { maxRetries: maxRetriesOf(name) });
    const chunks = await ask('看看', files);

    expect(outline(chunks)).toEqual([
      ...(step ? ['工具'] : []),
      '「主网关」请求失败（400），已改用「备用」',
      ...exhausted(name),
      '「看不清」',
    ]);
    expect(main.received.map(hasImage)).toEqual([...(step ? [false] : []), true, false]);
    expect(backup.received.map(hasImage)).toEqual(
      Array.from({ length: lastOnes[name]!.requests }, () => true),
    );
    expect(JSON.stringify(main.received.at(-1)!.messages)).toContain('[图片无法读取]');
    expect(rings()).toBe(step);
    const history = await conversation.messages();
    // 半截不写进历史
    expect(spoken(history)).toEqual(['看不清']);
    expect(marks(history)).toHaveLength(refusesToo.has(name) ? 1 : 0);
  });

  it.each(Object.keys(lastOnes))(
    '第一家%s，最后一家拒收：从最早拒收的那一家重新来',
    async (name) => {
      const main = await startSource('主网关', (received) =>
        step && received.step === 1 ? callsTool : cases[name]!.failure,
      );
      const backup = await startSource('备用', withImage(place, refuses(400), '看不清'));
      const { conversation, ask, rings } = open([main, backup], { maxRetries: maxRetriesOf(name) });
      const chunks = await ask('看看', files);

      expect(outline(chunks).at(-1)).toBe('「看不清」');
      // 第一家不是因为图失败的，不再试它
      const passes = refusesToo.has(name) ? 2 : 1;
      expect(outline(chunks).filter((line) => line.endsWith('已改用「备用」'))).toHaveLength(
        passes,
      );
      expect(main.received).toHaveLength(step + passes * cases[name]!.requests);
      expect(backup.received.map(hasImage)).toEqual([true, false]);
      expect(rings()).toBe(step);
      const history = await conversation.messages();
      expect(spoken(history)).toEqual(['看不清']);
      // 第一家有没有图都失败：不是图的缘故，不写标记
      expect(marks(history)).toEqual([]);
    },
  );

  it('换了占位仍都失败：前面不再试的那家的原因留着，后面的写最后一遍的', async () => {
    const main = await startSource('主网关', (received) =>
      step && received.step === 1 ? callsTool : refuses(401),
    );
    const backup = await startSource('备用', (received) => refuses(hasImage(received) ? 400 : 404));
    const third = await startSource('第三家', (received) =>
      refuses(hasImage(received) ? 422 : 403),
    );
    const { conversation, ask } = open([main, backup, third]);
    expect(outline(await ask('看看', files)).at(-1)).toMatch(
      /^出错：主网关：API key 无效或无权限.*；备用：接口地址或模型有误.*；第三家：API key 无效或无权限/,
    );
    expect(main.received).toHaveLength(step + 1);
    expect(backup.received.map(hasImage)).toEqual([true, false]);
    expect(third.received.map(hasImage)).toEqual([true, false]);
    expect(marks(await conversation.messages())).toEqual([]);
  });
});

it.each(['用户的图', '工具的图'])(
  '%s：只有备用拒收过，回复以后压缩时同样换成占位，不写标记',
  async (place) => {
    let down = false;
    const main = await startSource('主网关', () => (down ? refuses(401) : callsTool));
    const backup = await startSource('备用', (received) =>
      hasImage(received) ? refuses(400) : says('看不清'),
    );
    const { conversation, ask } = open([main, backup]);
    // 工具的图：第一家调完工具就坏了
    down = place === '用户的图';
    await conversation.append({
      author: alice,
      text: '看看',
      files: place === '用户的图' ? [picture(1)] : [],
    });
    for await (const chunk of conversation.reply()) {
      if (chunk.type === 'tool-output-available') down = true;
    }
    expect(backup.received.map(hasImage)).toEqual([true, false]);
    expect((await conversation.compact({ by: alice })).result).toBe('compacted');
    expect(backup.received.map(hasImage)).toEqual([true, false, true, false]);
    expect(marks(await conversation.messages())).toEqual([]);

    // 清空、压缩以后它不在上下文里了，和别的图一样
    expect(outline(await ask('在吗')).at(-1)).toBe('「看不清」');
    expect(backup.received.map(hasImage).slice(4)).toEqual([false]);
  },
);

it.each(['用户的图', '工具的图'])(
  '%s：每一家都拒收，换了占位又都失败，一次回答都没有：不写标记',
  async (place) => {
    const respond = (received: Received) =>
      place === '工具的图' && received.step === 1
        ? callsTool
        : refuses(hasImage(received) ? 400 : 401);
    const main = await startSource('主网关', respond);
    const backup = await startSource('备用', respond);
    const { conversation, ask } = open([main, backup]);
    await ask('看看', place === '用户的图' ? [picture(1)] : []);
    expect(backup.received.map(hasImage)).toEqual([true, false]);
    expect(marks(await conversation.messages())).toEqual([]);
  },
);

it.each([
  ['写了标记', 422],
  ['没写标记，下次又换', 401],
])('占位只有一种写法：这一次换的，和以后的请求里一样（%s）', async (_name, status) => {
  // 第一家：第 1 步调工具，之后有图就拒收
  const main = await startSource('主网关', (received) => {
    if (received.step === 1 && received.messages.length === 2) return callsTool;
    return hasImage(received) ? refuses(status) : says('看不清');
  });
  const backup = await startSource('备用', (received) =>
    hasImage(received) ? refuses(400) : says('看不清'),
  );
  const { conversation, ask } = open([main, backup]);
  // 第 1 步就带着用户的图：两家都要先答得出来，才走得到工具的图
  await ask('看看');
  await conversation.append({ author: alice, text: '再看这张', files: [picture(2)] });
  await readAll(conversation.reply());
  await ask('再说说');

  /** 发出去的一份请求里，占位所在的那几条消息 */
  const placeholders = [...main.received, ...backup.received].flatMap((received) =>
    hasImage(received)
      ? []
      : [received.messages.filter((message) => JSON.stringify(message).includes('[图片无法读取]'))],
  );
  const [first, ...rest] = placeholders.filter((messages) => messages.length === 2);
  expect(first!.map(({ role }) => role)).toEqual(['tool', 'user']);
  expect(rest.length).toBeGreaterThan(0);
  for (const messages of rest) expect(messages).toEqual(first);
  expect(marks(await conversation.messages())).toHaveLength(status === 422 ? 2 : 0);
});

describe('换成占位以后开始有输出就写标记', () => {
  it.each(['用户的图', '工具的图'])('%s：说到一半被中止', async (place) => {
    const talks: Respond = (_response, send) => send(delta({ content: '看不' }));
    const answer = (received: Received): Respond => {
      const respond = withImage(place, refuses(400), '');
      return hasImage(received) || (place === '工具的图' && received.step === 1)
        ? respond(received)
        : talks;
    };
    const main = await startSource('主网关', answer);
    const backup = await startSource('备用', withImage(place, refuses(422), '不该问到'));
    const { conversation } = open([main, backup]);
    await conversation.append({
      author: alice,
      text: '看看',
      files: place === '用户的图' ? [picture(1)] : [],
    });
    const controller = new AbortController();
    let heard = false;
    for await (const chunk of conversation.reply({ abortSignal: controller.signal })) {
      if (chunk.type !== 'text-delta') continue;
      heard = true;
      controller.abort();
    }
    expect(heard).toBe(true);
    await until(async () => marks(await conversation.messages()).length === 1);
    expect(spoken(await conversation.messages())).toEqual(['看不']);
  });
});

it('换成占位从中间一家重新来：排在它前面、整个用不了的来源，它别的几项仍跳过，原因不错位', async () => {
  const main = await startSource('主网关', () => refuses(401));
  const third = await startSource('第三家', () => refuses(402));
  // 备用拒收图，换成占位以后也失败
  const backup = await startSource('备用', (received) =>
    hasImage(received) ? refuses(400) : refuses(404),
  );
  const { ask } = open([main, main, backup, third, main, third], { maxRetries: 0 });
  expect(outline(await ask('看看', [picture(1)])).at(-1)).toMatch(
    /^出错：主网关 · model-a：API key 无效或无权限；备用：[^；]*；第三家 · model-c：模型服务余额不足$/,
  );
  expect(main.received).toHaveLength(1);
  expect(backup.received.map(hasImage)).toEqual([true, false]);
  expect(third.received).toHaveLength(2);
});

it('同一个来源在头尾两处，尾一项整个用不了：换掉图以后仍再问头一项一次', async () => {
  const main = await startSource('主网关', inTurn(refuses(400), refuses(401), says('看不清')));
  const backup = await startSource('备用', () => refuses(503));
  const { ask } = open([main, backup, main], { maxRetries: 0 });
  expect(outline(await ask('看看', [picture(1)])).at(-1)).toBe('「看不清」');
  expect(main.received.map(hasImage)).toEqual([true, true, false]);
  expect(backup.received).toHaveLength(1);
});

it('换掉图从前面重新来，跳过的那一项不恢复：这一遍里它的来源换了种失败也不问它', async () => {
  const main = await startSource('主网关', inTurn(refuses(401), refuses(503), says('不该问到')));
  const backup = await startSource('备用', (received) =>
    hasImage(received) ? refuses(400) : refuses(404),
  );
  const { ask } = open([backup, main, main], { maxRetries: 0 });
  expect(outline(await ask('看看', [picture(1)])).at(-1)).toMatch(
    /^出错：备用：[^；]*；主网关 · model-a：[^；]*503[^；]*$/,
  );
  expect(main.received.map(hasImage)).toEqual([true, false]);
});

it('换掉图以后该从哪一家重新来，它的来源却整个用不了了：不再问它，就此失败，原因里没有它', async () => {
  // 名单里主网关占两项。两项都拒收图；换成占位从前一项重新来，它回 401
  const main = await startSource(
    '主网关',
    inTurn(cases.内容过滤!.failure, refuses(413), refuses(401), says('不该问到')),
  );
  const { ask } = open([main, main], { maxRetries: 0 });
  expect(outline(await ask('看看', [picture(1)]))).toEqual([
    '内容被「主网关 · model-a」拒绝，已改用「主网关 · model-a」',
    '出错：API key 无效或无权限',
  ]);
  expect(main.received.map(hasImage)).toEqual([true, true, false]);
});

describe('worker 另选了主网关的别的模型，工具的图被它两项都拒收过，后来它整个用不了：不当作换图重新来', () => {
  /** 第 1 步调工具得到图，主网关的两项都拒收；换成占位以后它再调一次工具，第 3 步起连不上，之后照 later */
  async function work(backup: Respond, paused: boolean, later: Respond = cases.连不上!.failure) {
    const main = await startSource('主网关', (received) => {
      if (received.step >= 3)
        return main.received.filter(({ step }) => step >= 3).length > 1
          ? later
          : cases.连不上!.failure;
      return hasImage(received) ? refuses(413) : callsTool;
    });
    const other = await startSource('备用', () => backup);
    let shots = 0;
    const snap = defineTool({
      name: 'ring',
      description: '拍一张',
      input: z.object({}),
      execute: () =>
        Promise.resolve(new TextAndImages({ text: '响了', images: [picture(++shots)] })),
    });
    const { logger, entries } = recordingLogger();
    const store = createMemoryStore();
    const result = await runWorker({
      conversation: { id: 'c1' },
      replyId: 'reply-1',
      triggers: [],
      store,
      settings: {
        model: main.source.model,
        sources: {
          sources: [main.source, main.source, { ...other.source, ...(paused ? { paused } : {}) }],
        },
        maxRetries: 0,
        timeouts: { ...timeouts, toolMs: 1000 },
      },
      prompts: testPrompts('你是测试助手'),
      instructions: '看看是什么',
      tools: installTools([snap], {}).tools,
      timeoutMs: 10_000,
      logger,
    });
    return {
      result,
      main,
      other,
      shots,
      switched: logsOf(entries, 'model.switch').map(({ fields }) => `${fields.from} ${fields.to}`),
      interrupted: logsOf(entries, 'worker.interrupted').length,
      described: logsOf(entries, 'reply.rejected_images_described').length,
      rows: (await store.calls())[0]!.sources!.map(({ sourceId, failure }) => [sourceId, failure]),
    };
  }

  it('备用暂停着、也失败：换过去有日志，两家都失败以后接着做', async () => {
    const t = await work(refuses(401), true, says('看不清'));
    expect(t.result).toMatchObject({ outcome: 'completed', conclusion: '看不清' });
    expect(t.interrupted).toBe(1);
    expect(t.other.received).toHaveLength(1);
    expect(t.switched).toEqual(['id-a id-a', 'id-a id-b']);
    expect(t.described).toBe(0);
    expect(t.shots).toBe(2);
    expect(t.rows).toEqual([
      ['id-a', 'other'],
      ['id-a', 'other'],
      ['id-a', 'unreachable'],
      ['id-b', 'auth'],
      ['id-a', undefined],
    ]);
  });

  it('备用没有暂停、也失败：同一个请求不再问它第二遍', async () => {
    const t = await work(refuses(401), false, says('看不清'));
    expect(t.result).toMatchObject({ outcome: 'completed', conclusion: '看不清' });
    expect(t.interrupted).toBe(1);
    // 第 2 步的图它也拒收过一次
    expect(t.other.received.map(({ step }) => step)).toEqual([2, 3]);
    expect(t.described).toBe(0);
    expect(t.shots).toBe(2);
  });
});

describe('后面只剩暂停着的来源：图先在没暂停的里面处理完', () => {
  const paused = (name: string) => (name === '主网关' ? { paused: true } : {});

  it.each(['用户的图', '工具的图'])(
    '%s：唯一没暂停的一家拒收，换成占位再问它，不去试暂停着的；不写标记，以后照样先给原图',
    async (place) => {
      const answers = withImage(place, refuses(400), '看不清');
      // 备用要求这一轮的工具调用都带着思考，它自己写的都有
      const backup = await startSource('备用', (received) => {
        const answer = answers(received);
        return answer === callsTool ? thinksAndCalls('先摇一下') : answer;
      });
      const main = await startSource('主网关', () => says('不该问到'));
      const { conversation, ask, entries } = open([backup, main], {
        maxRetries: 0,
        extras: paused,
      });
      const step = place === '工具的图' ? 1 : 0;
      const chunks = await ask('看看', step ? [] : [picture(1)]);
      expect(outline(chunks)).toEqual([...(step ? ['工具'] : []), '「看不清」']);
      expect(backup.received.map(hasImage)).toEqual([...(step ? [false] : []), true, false]);
      expect(main.received).toEqual([]);
      expect(marks(await conversation.messages())).toEqual([]);
      expect(logsOf(entries, 'model.switch')).toEqual([]);

      backup.received.length = 0;
      await ask('再看看');
      expect(backup.received.map(hasImage)).toEqual([true, false]);
    },
  );

  it('没暂停的有两家，一家拒收、一家别的失败：从拒收的那家重新来', async () => {
    const backup = await startSource('备用', withImage('用户的图', refuses(400), '看不清'));
    const third = await startSource('第三家', () => refuses(503));
    const main = await startSource('主网关', () => says('不该问到'));
    const { ask } = open([backup, third, main], { maxRetries: 0, extras: paused });
    expect(outline(await ask('看看', [picture(1)]))).toEqual([
      '「备用」请求失败（400），已改用「第三家」',
      '「看不清」',
    ]);
    expect(main.received).toEqual([]);
  });

  it('换了占位还是不行，才去试暂停着的；它没有拒收过原图，不写标记', async () => {
    const backup = await startSource('备用', () => refuses(400));
    const main = await startSource('主网关', () => says('好了'));
    const { conversation, ask } = open([backup, main], { maxRetries: 0, extras: paused });
    expect(outline(await ask('看看', [picture(1)]))).toEqual([
      '「备用」请求失败（400），已改用「主网关」',
      '「好了」',
    ]);
    expect(backup.received.map(hasImage)).toEqual([true, false]);
    expect(main.received).toHaveLength(1);
    expect(marks(await conversation.messages())).toEqual([]);
  });

  it('别家以前收下过的、历史里的图也这样', async () => {
    let down = false;
    const backup = await startSource('备用', (received) =>
      down && hasImage(received) ? refuses(400) : says(down ? '只有描述' : '看到了'),
    );
    const main = await startSource('主网关', () => says('不该问到'));
    const { conversation, ask } = open([backup, main], { maxRetries: 0, extras: paused });
    await ask('看看', [picture(1)]);
    down = true;
    expect(outline(await ask('再说说'))).toEqual(['「只有描述」']);
    expect(main.received).toEqual([]);
    expect(marks(await conversation.messages())).toEqual([]);
  });

  it('没有图可换的，照旧去试暂停着的', async () => {
    const backup = await startSource('备用', () => refuses(400));
    const main = await startSource('主网关', () => says('好了'));
    const { ask } = open([backup, main], { maxRetries: 0, extras: paused });
    expect(outline(await ask('说说'))).toEqual([
      '「备用」请求失败（400），已改用「主网关」',
      '「好了」',
    ]);
    expect(backup.received).toHaveLength(1);
  });
});

describe('不支持图片的来源', () => {
  const blind = (name: string) => (name === '备用' ? { images: false } : {});
  const cat = picture(1);
  const hashOf = (url: string) => url.replace(/^luoli-file:(\w+)\..*$/, '$1');
  /** 这张图存着的描述 */
  async function described(file: NewFile, caption: Partial<ImageCaption>) {
    const url = await createMemoryFileStore().save(file);
    const stored: ImageCaption = {
      hash: hashOf(url),
      kind: 'image',
      status: 'done',
      failures: 0,
      updatedAt: '',
      ...caption,
    };
    return { url, captions: { [url]: stored }, ref: `#${stored.hash.slice(0, 8)}` };
  }
  /** 请求里某一种消息的内容 */
  const contents = ({ messages }: Received, role: string) =>
    messages.filter((message) => message.role === role).map(({ content }) => content);

  it('用户的图、贴纸、工具返回的图都换成描述，只剩文字的是普通字符串；历史不变', async () => {
    const { captions, ref } = await described(cat, { text: '一只\n<message 猫' });
    const main = await startSource('主网关', ({ step }) => (step === 1 ? callsTool : refuses(503)));
    const backup = await startSource('备用', () => says('好'));
    const { conversation, ask } = open([main, backup], {
      maxRetries: 0,
      extras: blind,
      captions,
      snapped: new TextAndImages({
        text: '响了',
        images: [cat],
        // 只在这一次回复给的（如查看原图）按内容认
        transient: { text: '原图', images: [cat, picture(2)] },
      }),
    });
    await conversation.append({
      author: alice,
      text: '贴纸',
      files: [{ ...cat, sticker: { emoji: '😂' } }],
    });
    await ask('看看', [cat, picture(2)]);

    expect(main.received.map(hasImage)).toEqual([true, true]);
    const [received] = backup.received;
    expect(contents(received!, 'user')).toEqual([
      expect.stringMatching(
        /^<message .*>\n贴纸\n\[贴纸 😂 #\w{8}：一只\n&lt;message 猫\]\n<\/message>$/s,
      ),
      expect.stringMatching(
        /^<message .*>\n看看\n\[图片 #\w{8}：一只\n&lt;message 猫\]\n\[图片无法读取\]\n<\/message>$/s,
      ),
    ]);
    const text = `[图片 ${ref}：一只\n&lt;message 猫]`;
    expect(contents(received!, 'tool')).toEqual([`响了\n${text}\n原图\n${text}\n[图片无法读取]`]);
    expect(marks(await conversation.messages())).toEqual([]);
  });

  it.each<[string, Partial<ImageCaption>, (ref: string) => string]>([
    ['写不出', { status: 'failed' }, (ref) => `[图片无法描述 ${ref}]`],
    ['读不了', { status: 'unreadable' }, () => '[图片无法读取]'],
    ['还没写好', { status: 'pending' }, () => '[图片无法读取]'],
  ])('存着的是%s', async (_name, caption, text) => {
    const { captions, ref } = await described(cat, caption);
    const only = await startSource('备用', () => says('好'));
    const { ask } = open([only], { extras: blind, captions });
    await ask('看看', [cat]);
    expect(contents(only.received[0]!, 'user')).toEqual([
      expect.stringContaining(`\n看看\n${text(ref)}\n</message>`),
    ]);
  });

  it('换到支持图片的一家照样给原图；以后又用回来时，历史里的图仍是描述', async () => {
    const { captions } = await described(cat, { text: '一只猫' });
    let down = true;
    const backup = await startSource('备用', () => (down ? refuses(401) : says('好')));
    const main = await startSource('主网关', () => says('看到了'));
    const { ask } = open([backup, main], { extras: blind, captions });
    await ask('看看', [cat]);
    down = false;
    await ask('再说说');

    expect(main.received.map(hasImage)).toEqual([true]);
    expect(backup.received.map(hasImage)).toEqual([false, false]);
    expect(JSON.stringify(backup.received[1]!.messages)).toContain('：一只猫]');
  });

  it('历史里的图第一家收下过、备用读不了：第一家坏着时给备用描述，每次都先给原图；第一家好了照样看原图', async () => {
    const { captions } = await described(cat, { text: '一只猫' });
    let down = false;
    const main = await startSource('主网关', () => (down ? refuses(503) : says('看到了')));
    const backup = await startSource('备用', (received) =>
      hasImage(received) ? refuses(400) : says('只有描述'),
    );
    const { conversation, ask, entries } = open([main, backup], { maxRetries: 0, captions });
    await ask('看看', [cat, picture(2)]);
    down = true;
    for (let i = 0; i < 2; i++) {
      backup.received.length = 0;
      expect(outline(await ask('再说说'))).toEqual([
        '「主网关」出错（503），已改用「备用」',
        '「只有描述」',
      ]);
      expect(backup.received.map(hasImage)).toEqual([true, false]);
      expect(contents(backup.received[1]!, 'user')[0]).toMatch(
        /\n\[图片 #\w{8}：一只猫\]\n\[图片无法读取\]\n/,
      );
    }
    down = false;
    expect(outline(await ask('再说说'))).toEqual(['「看到了」']);
    expect(main.received.map(hasImage)).toEqual([true, true, true, true]);
    expect(marks(await conversation.messages())).toEqual([]);
    expect(logsOf(entries, 'reply.rejected_images_described')).toMatchObject([
      { level: 'warn', fields: { sources: ['id-b'] } },
      { level: 'warn', fields: { sources: ['id-b'] } },
    ]);
  });

  it('它拒收的不是图：不换占位、不写标记', async () => {
    const main = await startSource('主网关', () => refuses(503));
    const backup = await startSource('备用', () => refuses(400));
    const { conversation, ask } = open([main, backup], { maxRetries: 0, extras: blind });
    expect(outline(await ask('看看', [cat])).at(-1)).toMatch(
      /^出错：主网关：.*；备用：请求失败（400）/,
    );
    expect([main, backup].map(({ received }) => received.length)).toEqual([1, 1]);
    expect(marks(await conversation.messages())).toEqual([]);

    const alone = await startSource('备用', () => refuses(400));
    const single = open([alone], { maxRetries: 0, extras: blind });
    await single.ask('看看', [cat]);
    expect(alone.received).toHaveLength(1);
  });

  it('一次回复里的描述取一次用到底：做到一半写好了也不换', async () => {
    const { url, captions } = await described(cat, { text: '写好了' });
    const only = await startSource('主网关', ({ step }) => (step === 1 ? callsTool : says('好')));
    let ready = false;
    const { ask } = open([only], {
      extras: () => ({ images: false }),
      snapped: new TextAndImages({ text: '响了', images: [picture(2)] }),
      lookup: (urls) => {
        const caption = ready ? captions[url] : undefined;
        ready = true;
        return Promise.resolve(
          new Map(urls.map((each) => [each, { ...(caption ? { caption } : {}), queued: false }])),
        );
      },
    });
    await ask('看看', [cat]);
    await ask('再看看');
    const [first, second, next] = only.received.map((received) => contents(received, 'user')[0]);
    expect(first).toContain('\n看看\n[图片无法读取]\n');
    expect(second).toBe(first);
    expect(next).toMatch(/\n看看\n\[图片 #\w{8}：写好了\]\n/);
  });

  it('worker 的工具返回的图也换', async () => {
    const { url, captions } = await described(cat, { text: '一只猫' });
    const only = await startSource('主网关', ({ step }) => (step === 1 ? callsTool : says('是猫')));
    const snap = defineTool({
      name: 'ring',
      description: '拍一张',
      input: z.object({}),
      execute: () => Promise.resolve(new TextAndImages({ text: '响了', images: [cat] })),
    });
    const result = await runWorker({
      conversation: { id: 'c1' },
      replyId: 'reply-1',
      triggers: [],
      store: createMemoryStore(),
      settings: {
        model: only.source.model,
        sources: { sources: [{ ...only.source, images: false }] },
        maxRetries: 0,
        timeouts: { ...timeouts, toolMs: 1000 },
      },
      prompts: testPrompts('你是测试助手'),
      instructions: '看看是什么',
      tools: installTools([snap], {}).tools,
      captions: {
        lookup: (urls) =>
          Promise.resolve(
            new Map(urls.map((each) => [each, { caption: captions[url]!, queued: false }])),
          ),
      },
      timeoutMs: 10_000,
    });
    expect(result).toMatchObject({ outcome: 'completed', conclusion: '是猫' });
    expect(contents(only.received[1]!, 'tool')).toEqual([
      expect.stringMatching(/^响了\n\[图片 #\w{8}：一只猫\]$/),
    ]);
  });

  it('查描述出错：都写成读不了，记一行日志，回复照常', async () => {
    const only = await startSource('备用', () => says('好'));
    const { ask, entries } = open([only], {
      extras: blind,
      lookup: () => Promise.reject(new Error('读库失败')),
    });
    expect(outline(await ask('看看', [cat]))).toEqual(['「好」']);
    expect(contents(only.received[0]!, 'user')).toEqual([
      expect.stringContaining('\n看看\n[图片无法读取]\n'),
    ]);
    expect(logsOf(entries, 'caption.lookup_failed')).toHaveLength(1);
  });

  it('摘要、整理记忆的请求同样换', async () => {
    const { captions } = await described(cat, { text: '一只猫' });
    const main = await startSource('主网关', ({ messages }) =>
      messages.length > 2 ? refuses(401) : says('看到了'),
    );
    const backup = await startSource('备用', () => says('摘要'));
    const { conversation, ask } = open([main, backup], { extras: blind, captions });
    await ask('看看', [cat]);
    expect((await conversation.compact({ by: alice })).result).toBe('compacted');
    expect(main.received.map(hasImage)).toEqual([true, true]);
    expect(contents(backup.received[0]!, 'user')[0]).toMatch(/\n看看\n\[图片 #\w{8}：一只猫\]\n</);
  });
});
