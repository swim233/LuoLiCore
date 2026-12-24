import type { TelegramChat, TelegramUser } from '@chat-adapter/telegram';
import { afterEach, describe, expect, it } from 'vitest';
import { startFakeTelegram } from '../../telegram/fake-api.js';
import { testTelegramSettings, testToken } from '../../telegram/test-kit.js';
import { formatLocal } from '../tasks/schedule.js';
import { startTelegramFrontend } from '../telegram.js';
import type { Storage } from '../../core/index.js';
import {
  fakeClock,
  gate,
  recordingLogger,
  stallingStorage,
  testStorage,
  waitUntil,
} from '../test-kit.js';
import {
  cleanUp,
  call,
  plain,
  dispatch,
  onCleanup,
  refsIn,
  refused,
  say,
  scripted,
  setup,
  type CallOptions,
  type Step,
} from './test-workers.js';
import { deliverText } from './tool.js';
import { openWorkersDb } from './workers-db.js';

// worker 做完以后在 Telegram 里来说（本地假的 Bot API）：引用要求它的那条消息，尾部把它们花的算进去，自行决定的不值得说时一条
// 都不发，移出白名单、清空以后怎样

afterEach(cleanUp);

const group: TelegramChat = { id: -1001, type: 'supergroup', title: '读书会' };
const alice: TelegramUser = { id: 11, is_bot: false, first_name: 'Alice' };
const bob: TelegramUser = { id: 22, is_bot: false, first_name: 'Bob' };

/** 做到放行为止的一步 */
function held(step: Step = say('做完了')) {
  const { promise, open } = gate();
  let reached = false;
  return {
    step: async () => ((reached = true), await promise, step),
    open,
    reached: () => reached,
  };
}

async function withTelegram(
  script: Parameters<typeof scripted>[0],
  options: Omit<Parameters<typeof setup>[0], 'model' | 'clock' | 'platform'> = {},
) {
  const clock = fakeClock('2026-12-22T08:40:00.000Z');
  const s = await setup({ ...options, model: scripted(script), clock, platform: 'web' });
  const { service } = s;
  onCleanup(() => {
    service.workers!.close();
    return service.workers!.settled();
  });
  const api = await startFakeTelegram();
  onCleanup(() => api.close());
  const { logger } = recordingLogger();
  const settings = testTelegramSettings({
    chats: new Set([String(group.id)]),
    users: new Set(),
    wakeWords: ['nori'],
    rich: true,
    usage: true,
    waitMs: 20,
    maxWaitMs: 200,
  });
  const telegram = await startTelegramFrontend({
    config: { token: testToken, apiUrl: api.url, settings: () => settings },
    redact: service.secrets.redact,
    sessions: service.sessions!,
    storage: service.observed,
    logger,
    live: service.live,
    status: service.status,
    events: service.events,
    tasks: service.tasks!,
    deliveries: service.deliveries,
    pollTimeoutSeconds: 1,
  });
  onCleanup(() => telegram.stop());
  await telegram.caughtUp;
  const messages = async () => {
    const id = (await service.storage.findConversation('telegram', String(group.id)))?.id;
    return id === undefined ? [] : (await service.storage.openConversation(id)).list();
  };
  return {
    ...s,
    api,
    settings,
    clock,
    messages,
    events: async () =>
      (await messages()).filter(({ metadata }) => metadata?.event?.type.startsWith('worker')),
    idle: () => telegram.bot.idle(),
    delivered: (count: number) => waitUntil(() => api.delivered.length === count),
  };
}

/** 有人说一句，照它建一个自行决定的定时任务，拨到它触发 */
async function decideTask(s: Awaited<ReturnType<typeof withTelegram>>) {
  s.api.push({ chat: group, from: alice, text: '每天看看有没有新的' });
  await waitUntil(async () => (await s.messages()).length === 1);
  await dueTask(s, 'decide');
}

/** 照会话里的第一条消息建 count 个同一时刻的定时任务，拨到它们触发 */
async function dueTask(
  s: Awaited<ReturnType<typeof withTelegram>>,
  mode: 'decide' | 'reply',
  count = 1,
) {
  const id = (await s.service.storage.findConversation('telegram', String(group.id)))!.id;
  const [message] = await s.messages();
  const tasks = s.service.tasks!;
  for (let i = 0; i < count; i++) {
    const created = await tasks.create({
      conversationId: id,
      triggers: [{ author: message!.metadata!.author!, messageId: message!.id }],
      action: '看看有没有新的',
      kind: 'once',
      at: formatLocal(new Date(s.clock.now().getTime() + 60_000)),
      mode,
    });
    expect(created).toMatchObject({ ok: true });
  }
  tasks.start();
  await tasks.settled();
  s.clock.advance(60_000);
}

describe('在 Telegram 里来说', () => {
  it('引用要求它的那条消息；尾部的输入、输出连同这一批 worker 的', async () => {
    const [a, b] = [held(), held()];
    const s = await withTelegram({
      main: [
        dispatch({ instructions: '查甲' }, { instructions: '查乙' }),
        say('稍后告诉你'),
        say('都查到了'),
      ],
      workers: { 查甲: [a.step], 查乙: [b.step] },
    });
    const [source] = s.api.push({ chat: group, from: alice, text: 'nori 查查甲和乙' });
    await waitUntil(() => a.reached() && b.reached());
    s.clock.advance(60_000);
    await s.delivered(1);
    s.api.push({ chat: group, from: bob, text: '闲聊，不触发' });
    a.open();
    b.open();
    await s.delivered(2);
    await s.idle();

    // mock 模型每次请求输入 10、输出 2：她派的那次两步，做完来说一步加两个 worker 各一步
    expect(s.api.delivered).toMatchObject([
      { text: '稍后告诉你', replyTo: source, footer: expect.stringMatching(/^输入 20 · 输出 4 /) },
      { text: '都查到了', replyTo: source, footer: expect.stringMatching(/^输入 30 · 输出 6 /) },
    ]);
    const last = (await s.messages()).at(-1)!.metadata!;
    expect(last.usage).toMatchObject({ input: 10, output: 2 });
    expect(last.toolUsage).toMatchObject({ input: 20, output: 4 });
  });

  it('在做的时候清空过上下文：做完照常来说，事件在新的一段里，请求里没有清空前的话', async () => {
    const slow = held(say('甲是乙'));
    const s = await withTelegram({
      main: [dispatch({ instructions: '查甲' }), say('稍后告诉你'), say('甲是乙')],
      workers: { 查甲: [slow.step] },
    });
    s.api.push({ chat: group, from: alice, text: 'nori 暗号是芝麻，查查甲' });
    await waitUntil(slow.reached);
    s.clock.advance(60_000);
    await s.delivered(1);
    s.api.push({
      chat: group,
      from: alice,
      text: '/clear@nori_test_bot',
      entities: [{ type: 'bot_command', offset: 0, length: '/clear@nori_test_bot'.length }],
    });
    await s.delivered(2);
    slow.open();
    await s.delivered(3);

    expect(s.api.delivered[2]).toMatchObject({ text: '甲是乙' });
    const prompt = JSON.stringify(s.requests().main.at(-1)!.prompt);
    expect(prompt).toContain('worker 已结束');
    expect(prompt).not.toContain('芝麻');
  });

  it('自行决定的定时任务派的：做完来说的那次回了标记，一条都不发', async () => {
    const slow = held();
    const s = await withTelegram({
      main: [dispatch({ instructions: '查甲' }), say('[不回复]'), say('没有新的。[不回复]')],
      workers: { 查甲: [slow.step] },
    });
    await decideTask(s);
    await waitUntil(slow.reached);
    s.clock.advance(60_000);
    await waitUntil(() => s.requests().main.length === 2);
    await s.idle();
    slow.open();
    await waitUntil(() => s.requests().main.length === 3);
    await s.idle();

    expect(s.api.delivered).toEqual([]);
    expect((await s.messages()).map(({ metadata, role }) => metadata?.event?.type ?? role)).toEqual(
      ['user', 'task', 'worker'],
    );
  });

  describe('她正在回复别的，要说的排着队', () => {
    const events = ({ prompt }: CallOptions) =>
      JSON.stringify(prompt).match(/<event type=/g)?.length ?? 0;
    /**
     * 派一个转到后台，再找她一次；这次回复停在读历史之前。hers 是她这次、之后的回答
     */
    async function asking(hers: Step[], options: Parameters<typeof withTelegram>[1] = {}) {
      const slow = held(say('甲是乙'));
      const { storage, stall, hideSeqs } = stallingStorage(options.storage);
      const workersDb = openWorkersDb(':memory:');
      const s = await withTelegram(
        {
          main: [dispatch({ instructions: '查甲' }), say('稍后告诉你'), ...hers],
          workers: { 查甲: [slow.step] },
        },
        { ...options, storage, workersDb },
      );
      s.api.push({ chat: group, from: alice, text: 'nori 查查甲' });
      await waitUntil(slow.reached);
      s.clock.advance(60_000);
      await s.delivered(1);
      await s.idle();
      const reading = stall();
      s.api.push({ chat: group, from: bob, text: 'nori 好了吗' });
      await waitUntil(reading.reached);
      /** 做完了，事件写进去、排上队 */
      const finish = async () => {
        slow.open();
        await waitUntil(async () => (await s.events()).length === 1);
        await s.service.tasks!.settled();
      };
      return {
        ...s,
        reading,
        hideSeqs,
        finish,
        workersDb,
        texts: () => s.api.delivered.slice(1).map(({ text }) => text),
        /** 她这次、之后的各次请求里有几条事件 */
        seen: () => s.requests().main.slice(2).map(events),
      };
    }

    it('这次读历史时已经读到、也说了：不再为它回，记成说过了', async () => {
      const s = await asking([say('做完了，甲是乙'), say('又说一遍')]);
      await s.finish();
      s.reading.open();
      await s.delivered(2);
      await s.idle();

      expect(s.texts()).toEqual(['做完了，甲是乙']);
      expect(s.seen()).toEqual([1]);
      expect(s.workersDb.untold()).toEqual([]);
      expect(s.service.live.snapshot().replies).toEqual([]);
    });

    it('定时任务触发也一样', async () => {
      const s = await asking([say('该开会了'), say('又说一遍')]);
      await dueTask(s, 'reply');
      await waitUntil(async () =>
        (await s.messages()).some(({ metadata }) => metadata?.event?.type === 'task'),
      );
      await s.service.tasks!.settled();
      s.reading.open();
      await s.delivered(2);
      await s.idle();

      expect(s.texts()).toEqual(['该开会了']);
      expect(s.seen()).toEqual([1]);
    });

    type Asking = Awaited<ReturnType<typeof asking>>;
    const down = { status: 500, description: 'Internal Server Error' };
    const many = Array.from({ length: 600 }, (_, i) => `段${i + 1}`).join('\n\n');
    it.each<[string, Step[], prepare: (s: Asking) => void, shown: (s: Asking) => unknown[]]>([
      ['出错了', [refused(500)], () => {}, () => ['（回复失败：模型服务出错（500））']],
      ['没发出去', [say('甲是乙')], (s) => s.api.failRichSends(down), () => []],
      [
        '拆成两条、后一条没发出去',
        [say(many)],
        // 前一条被拒收，改发成普通消息
        (s) => s.api.failRichSends({ status: 400, description: 'Bad Request' }, down),
        () => [expect.stringMatching(/^段1\n/)],
      ],
      [
        '文件没发出去',
        [
          call(['send_text_file', { files: [{ filename: '甲.txt', content: '甲是乙' }] }]),
          say('在文件里'),
        ],
        (s) => s.api.failFileSends(down),
        () => ['在文件里'],
      ],
      [
        '说完时不知道事件的序号，拿不准读到没有',
        [say('还没好')],
        (s) => s.hideSeqs(true),
        () => ['还没好'],
      ],
    ])('这次读到了，但%s：照常来说', async (_name, own, prepare, shown) => {
      const s = await asking([...own, say('做完了，甲是乙')]);
      prepare(s);
      await s.finish();
      s.reading.open();
      await s.delivered(shown(s).length + 2);
      await s.idle();

      expect(s.texts()).toEqual([...shown(s), '做完了，甲是乙']);
      expect(s.seen()).toEqual([...own.map(() => 1), 1]);
    });

    it('一次写进去两条，这次只读到前一条：照常来说', async () => {
      const busy = held();
      const base = testStorage();
      let written = 0;
      // 写第二条之前，让她这次读完历史
      const storage: Storage = {
        ...base,
        async openConversation(id) {
          const store = await base.openConversation(id);
          return {
            ...store,
            async add(message, seq) {
              if (message.metadata?.event && ++written === 2) {
                s.reading.open();
                await waitUntil(busy.reached);
              }
              return store.add(message, seq);
            },
          };
        },
      };
      const s = await asking([call(['busy', {}]), say('第一件'), say('还有第二件')], {
        storage,
        tools: [plain('busy', busy.step)],
      });
      await dueTask(s, 'reply', 2);
      await waitUntil(() => written === 2);
      await s.service.tasks!.settled();
      busy.open();
      await s.delivered(3);
      await s.idle();

      expect(s.texts()).toEqual(['第一件', '还有第二件']);
      expect(s.seen()).toEqual([1, 1, 2]);
    });

    it('这次读完历史以后才写进去：照常来说', async () => {
      const busy = held();
      const s = await asking([call(['busy', {}]), say('还没好'), say('做完了，甲是乙')], {
        tools: [plain('busy', busy.step)],
      });
      s.reading.open();
      await waitUntil(busy.reached);
      await s.finish();
      busy.open();
      await s.delivered(3);
      await s.idle();

      expect(s.texts()).toEqual(['还没好', '做完了，甲是乙']);
      expect(s.seen()).toEqual([0, 0, 1]);
    });

    it('读到以后又有人找她：照常回那个人', async () => {
      const busy = held();
      const s = await asking([call(['busy', {}]), say('做完了，甲是乙'), say('不客气')], {
        tools: [plain('busy', busy.step)],
      });
      await s.finish();
      s.reading.open();
      await waitUntil(busy.reached);
      const [source] = s.api.push({ chat: group, from: alice, text: 'nori 谢谢' });
      await waitUntil(async () => JSON.stringify(await s.messages()).includes('谢谢'));
      busy.open();
      await s.delivered(3);
      await s.idle();

      expect(s.texts()).toEqual(['做完了，甲是乙', '不客气']);
      expect(s.api.delivered[2]).toMatchObject({ replyTo: source });
    });
  });

  describe('发 worker 存的文件', () => {
    const files = [
      { filename: '比较.md', content: '甲比乙好' },
      { filename: '数据.csv', content: 'a,b' },
    ];
    const workers = (slow: ReturnType<typeof held>) => ({
      查甲: [call(['save_text_file', { files }]), slow.step],
    });
    const sendSaved = (options: CallOptions) => call(['send_file', { urls: refsIn(options) }]);

    it('做完来说的那次回复里凭编号发：一组发出，引用要求它的那条消息', async () => {
      const slow = held(say('整理好了'));
      const s = await withTelegram({
        main: [dispatch({ instructions: '查甲' }), say('稍后告诉你'), sendSaved, say('都在这里')],
        workers: workers(slow),
      });
      const [source] = s.api.push({ chat: group, from: alice, text: 'nori 整理成文档发我' });
      await waitUntil(slow.reached);
      s.clock.advance(60_000);
      await s.delivered(1);
      s.api.push({ chat: group, from: bob, text: '闲聊，不触发' });
      slow.open();
      await s.delivered(3);

      expect(JSON.stringify(s.requests().main[0]!.tools)).toContain(deliverText);
      const [, sent, last] = s.api.delivered;
      expect(sent).toMatchObject({ kind: 'media', replyTo: source });
      expect(sent!.media!.map(({ filename }) => filename)).toEqual(['比较.md', '数据.csv']);
      expect(last).toMatchObject({ text: '都在这里', replyTo: source });
    });

    it.each([
      ['值得说：和话一起发出', '有新的', 1],
      ['回了标记：文件也不发', '[不回复]', 0],
    ])('自行决定的定时任务派的，%s', async (_name, text, media) => {
      const slow = held(say('整理好了'));
      const s = await withTelegram({
        main: [dispatch({ instructions: '查甲' }), say('[不回复]'), sendSaved, say(text)],
        workers: workers(slow),
      });
      await decideTask(s);
      await waitUntil(slow.reached);
      s.clock.advance(60_000);
      await waitUntil(() => s.requests().main.length === 2);
      await s.idle();
      slow.open();
      await waitUntil(() => s.requests().main.length === 4);
      await s.idle();

      expect(s.api.delivered.filter(({ kind }) => kind === 'media')).toHaveLength(media);
    });
  });

  it('移出白名单：在做的停掉，之后不说', async () => {
    const slow = held();
    const s = await withTelegram({
      main: [dispatch({ instructions: '查甲' }), say('稍后告诉你')],
      workers: { 查甲: [slow.step] },
    });
    s.api.push({ chat: group, from: alice, text: 'nori 查查甲' });
    await waitUntil(slow.reached);
    s.clock.advance(60_000);
    await s.delivered(1);
    s.settings.chats = new Set();
    await s.service.workers!.settingsChanged();
    await s.service.workers!.settled();

    expect(await s.events()).toEqual([]);
    expect(s.api.delivered).toHaveLength(1);
    expect((await s.service.storage.callSummary('2000-01-01T00:00:00.000Z')).replies).toBe(1);
  });

  it('做完来说的那次回复出错了：照任务到点那样发失败的原因，事件留着，不重来', async () => {
    const slow = held();
    const s = await withTelegram({
      main: [dispatch({ instructions: '查甲' }), say('稍后告诉你'), refused(500)],
      workers: { 查甲: [slow.step] },
    });
    const [source] = s.api.push({ chat: group, from: alice, text: 'nori 查查甲' });
    await waitUntil(slow.reached);
    s.clock.advance(60_000);
    await s.delivered(1);
    slow.open();
    await s.delivered(2);
    await s.idle();

    expect(s.api.delivered[1]).toMatchObject({
      text: '（回复失败：模型服务出错（500））',
      replyTo: source,
    });
    expect(await s.events()).toHaveLength(1);
    expect(s.requests().main).toHaveLength(3);
  });
});
