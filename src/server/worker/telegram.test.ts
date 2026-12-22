import type { TelegramChat, TelegramUser } from '@chat-adapter/telegram';
import { afterEach, describe, expect, it } from 'vitest';
import { startFakeTelegram } from '../../telegram/fake-api.js';
import { testTelegramSettings, testToken } from '../../telegram/test-kit.js';
import { formatLocal } from '../tasks/schedule.js';
import { startTelegramFrontend } from '../telegram.js';
import { fakeClock, gate, recordingLogger, waitUntil } from '../test-kit.js';
import {
  cleanUp,
  call,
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

async function withTelegram(script: Parameters<typeof scripted>[0]) {
  const clock = fakeClock('2026-12-22T08:40:00.000Z');
  const s = await setup({ model: scripted(script), clock, platform: 'web' });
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

/** 建一个自行决定的定时任务，拨到它触发 */
async function decideTask(s: Awaited<ReturnType<typeof withTelegram>>) {
  s.api.push({ chat: group, from: alice, text: '每天看看有没有新的' });
  await waitUntil(async () => (await s.messages()).length === 1);
  const id = (await s.service.storage.findConversation('telegram', String(group.id)))!.id;
  const [message] = await s.messages();
  const tasks = s.service.tasks!;
  const created = await tasks.create({
    conversationId: id,
    triggers: [{ author: message!.metadata!.author!, messageId: message!.id }],
    action: '看看有没有新的',
    kind: 'once',
    at: formatLocal(new Date(s.clock.now().getTime() + 60_000)),
    mode: 'decide',
  });
  expect(created).toMatchObject({ ok: true });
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

  it('做完来说的那次回复出错了：照任务到点那样发一句出错，事件留着，不重来', async () => {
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

    expect(s.api.delivered[1]).toMatchObject({ text: s.settings.errorText, replyTo: source });
    expect(await s.events()).toHaveLength(1);
    expect(s.requests().main).toHaveLength(3);
  });
});
