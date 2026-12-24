import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { TelegramChat, TelegramUser } from '@chat-adapter/telegram';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { closeAll } from '../net/test-server.js';
import { fakeBot, startFakeTelegram } from '../telegram/fake-api.js';
import { testToken } from '../telegram/test-kit.js';
import type { CoreAccess, TelegramAccess } from './plugin-host/core-modules.js';
import { trialPlugins } from './plugin-host/trial.js';
import { telegramSettings } from './settings/runtime.js';
import { formatLocal } from './tasks/schedule.js';
import { startTelegramFrontend } from './telegram.js';
import {
  fakeClock,
  gate,
  recordingLogger,
  testConfig,
  testPluginDeps,
  testPlugins,
  testService,
  waitUntil,
} from './test-kit.js';
import {
  call,
  dispatch,
  isWorker,
  namesOf,
  outputsOf,
  say,
  scripted,
  textOf,
  type CallOptions,
  type Step,
} from './worker/test-workers.js';

// 管理成员和确认按钮（ADR-0048），整条链：真的插件经真的宿主装上，消息、点击从本地假的 Bot API 收，经真的前端、会话
// 管理、任务服务，模型是 mock。看的首先是有没有向 Telegram 发出请求，其次才是字。时间是假时钟，照上海的时区

let originalTz: string | undefined;
beforeAll(() => {
  originalTz = process.env.TZ;
  process.env.TZ = 'Asia/Shanghai';
});
afterAll(() => {
  if (originalTz === undefined) delete process.env.TZ;
  else process.env.TZ = originalTz;
});

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  await closeAll();
});

const group: TelegramChat = { id: -1001234567890, type: 'supergroup', title: '读书会' };
/** 普通群；id 碰巧以 -100 开头 */
const basic: TelegramChat = { id: -1002345, type: 'group', title: '小群' };
const user = (id: number, first_name: string): TelegramUser => ({ id, is_bot: false, first_name });
const alice = user(11, 'Alice');
const bob = user(22, 'Bob');
const zhang = user(123456, '张三');

const minute = 60_000;
/** 上海 2026-12-24 19:15 */
const start = '2026-12-24T11:15:00.000Z';
const who = '张三（123456）';
const banned = `封禁 ${who}，永久`;
const askedText =
  '已发送确认按钮，5 分钟内有效。点击「确认」后才会执行，结果以事件告知。无需复述操作内容。';

type Input = { action: string; uid?: string; minutes?: number };
const manage = ({ uid = '123456', ...input }: Input): Step =>
  call(['manage_member', { uid, ...input }]);

const adminMethods = ['banChatMember', 'unbanChatMember', 'restrictChatMember'];

/** 装一套。owner 是 alice（11），她在两个群里都是能封禁、禁言的管理员，张三、Bob 是成员。main 是她依次怎么回 */
async function setup(
  main: Parameters<typeof scripted>[0]['main'] = [],
  {
    env = {},
    workers = {},
  }: { env?: Record<string, string>; workers?: Parameters<typeof scripted>[0]['workers'] } = {},
) {
  const clock = fakeClock(start);
  const fullEnv = {
    LUOLI_TELEGRAM_CHATS: `${group.id},${basic.id}`,
    LUOLI_TELEGRAM_USERS: '11',
    LUOLI_TELEGRAM_OWNER: '11',
    ...env,
  };
  const { logger, entries } = recordingLogger();

  let ready!: (access: CoreAccess) => void;
  const core = new Promise<CoreAccess>((resolve) => (ready = resolve));
  const front: { bot?: TelegramAccess } = {};
  const trial = await trialPlugins({
    dirs: [fileURLToPath(new URL('../../plugins/telegram/', import.meta.url))],
    env: fullEnv,
    logger,
    core,
    telegram: () => front.bot,
  });
  cleanups.push(() => trial.dispose());

  const dir = mkdtempSync(join(tmpdir(), 'luoli-members-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const prepared = testPlugins(trial.plugins());
  const parsed = testConfig({ dir, env: fullEnv, pluginSettings: prepared.settings });
  const model = scripted({ main, workers });
  const deps = testPluginDeps();
  const service = await testService({
    model,
    settings: { current: parsed.settings, startup: parsed.startup },
    plugins: { prepared, env: parsed.env, ...deps },
    sendFiles: { requester: deps.requester },
    clock,
    now: () => clock.now(),
  });
  const tasks = service.tasks!;
  cleanups.push(() => service.sessions!.close(0, 300));
  cleanups.push(() => tasks.stop());
  cleanups.push(() => {
    service.workers!.close();
    return service.workers!.settled();
  });
  ready({ storage: service.observed, tasks, memories: service.memories });

  const api = await startFakeTelegram();
  cleanups.push(() => api.close());
  api.useClock(() => clock.now().getTime());
  for (const chat of [group, basic]) {
    api.setMember(chat.id, fakeBot, 'administrator', { can_restrict_members: true });
    api.setMember(chat.id, alice, 'member');
    api.setMember(chat.id, bob, 'member');
    api.setMember(chat.id, zhang, 'member');
  }

  const connect = async () => {
    const telegram = await startTelegramFrontend({
      config: {
        token: testToken,
        apiUrl: api.url,
        // 和插件宿主看的是同一份设置
        settings: () => ({ ...telegramSettings(trial.settings)(), waitMs: 30, maxWaitMs: 300 }),
      },
      redact: service.secrets.redact,
      sessions: service.sessions!,
      storage: service.observed,
      logger,
      live: service.live,
      status: service.status,
      events: service.events,
      tasks,
      deliveries: service.deliveries,
      pollTimeoutSeconds: 1,
      membersClock: {
        now: () => clock.now().getTime() + ahead,
        later: (fn, ms) => {
          const timer = clock.setTimeout(fn, ms);
          return () => clock.clearTimeout(timer);
        },
      },
    });
    let stopped: Promise<void> | undefined;
    const stop = () => (stopped ??= telegram.stop());
    cleanups.push(stop);
    front.bot = telegram.bot;
    await telegram.caughtUp;
    return { telegram, stop };
  };
  // 确认按钮的时钟比计时器快多少（计时器没有按时响，如电脑睡过）
  let ahead = 0;
  let connected = await connect();

  const messages = async (chat = group) => {
    const id = (await service.storage.findConversation('telegram', String(chat.id)))?.id;
    return id === undefined ? [] : (await service.storage.openConversation(id)).list();
  };
  /** 她各次工具调用拿到的字，按先后 */
  const outputs = async (chat = group) =>
    (await messages(chat)).filter(({ role }) => role === 'assistant').flatMap(outputsOf);
  /** 写进会话的事件 */
  const events = async (chat = group) =>
    (await messages(chat)).filter(({ metadata }) => metadata?.event).map(textOf);
  const update = async (values: Record<string, unknown>) => {
    expect((await trial.settings.update(values)).ok).toBe(true);
    await trial.host.settled();
  };

  return {
    api,
    clock,
    model,
    service,
    logs: entries,
    messages,
    outputs,
    events,
    update,
    idle: () => connected.telegram.bot.idle(),
    closeMembers: () => connected.telegram.closeMembers(),
    stop: () => connected.stop(),
    oversleep: (ms: number) => (ahead = ms),
    /** 停下前端再起一个（当作核心服务重启过：内存里的都没有了） */
    async restart() {
      await connected.stop();
      connected = await connect();
    },
    /** 向 Telegram 发出的管理的请求 */
    admin: () =>
      api.calls
        .filter(({ method }) => adminMethods.includes(method))
        .map(({ method, body }) => ({ method, ...body })),
    /** 和管理成员有关的全部请求：查身份、管理、发带按钮的消息 */
    related: () =>
      api.calls.filter(
        ({ method, body }) =>
          adminMethods.includes(method) || method === 'getChatMember' || 'reply_markup' in body,
      ),
    /** 发出过的确认消息（没有按钮了的看 api.edits） */
    asked: () => api.delivered.filter(({ buttons }) => buttons),
  };
}
type Setup = Awaited<ReturnType<typeof setup>>;

type Push = Partial<Parameters<Setup['api']['push']>[0]>;
/** 群里来了这几条消息（同一批），等她的这一轮回复结束。没写的是 alice 在 group 里 @ 她 */
async function chat(s: Setup, ...messages: Push[]): Promise<number[]> {
  const before = s.model.doStreamCalls.length;
  const ids = s.api.push(
    ...(messages.length > 0 ? messages : [{}]).map((message) => ({
      chat: group,
      from: alice,
      text: 'nori 把张三封了',
      ...message,
    })),
  );
  await waitUntil(() => s.model.doStreamCalls.length > before);
  await s.idle();
  return ids;
}

/** alice 要她做一件事，发出确认消息；返回那条消息的 id */
async function asking(input: Input = { action: 'ban' }, more: Step[] = []) {
  const s = await setup([manage(input), say('好'), ...more]);
  await chat(s);
  expect(await s.outputs()).toEqual([askedText]);
  expect(s.admin()).toEqual([]);
  const messageId = s.asked()[0]!.messageId;
  return {
    ...s,
    messageId,
    click: (label: '确认' | '取消', from = alice) => s.api.click(from, group.id, messageId, label),
    /** 要被封禁的人用改过的客户端对一条消息送一次点击，数据随便填 */
    forge: (target: number, data: string) => s.api.click(zhang, group.id, target, { data }),
    /** 确认消息的按钮真的带着的数据 */
    data(label: '确认' | '取消') {
      const markup = s.api.calls.find(({ body }) => 'reply_markup' in body)!.body.reply_markup;
      const { inline_keyboard: rows } = markup as {
        inline_keyboard: Array<Array<{ text: string; callback_data: string }>>;
      };
      return rows.flat().find(({ text }) => text === label)!.callback_data;
    },
    /** 等 count 次点击都应答了，和它们引起的事做完 */
    async answered(count = 1) {
      await waitUntil(() => s.api.answers.length === count);
      await settle();
    },
    shown: () => s.api.delivered.find((entry) => entry.messageId === messageId)!,
  };
}

/** 该发的请求都发出去了：点击以后要做的事在应答的同时就开始，留一点时间让不该有的也冒出来 */
const settle = () => new Promise((resolve) => setTimeout(resolve, 60));

const invalid = '此确认已失效';
const denied = '没有足够的权限这么做';

describe('只有 owner 能让她做；不过的一个请求都不发', () => {
  const only = '此操作仅限 owner 要求，未执行';
  const mixed = '本次回复并非仅由 owner 的消息触发，未执行；可请 owner 单独再发送一次';
  const forwarded = '触发本次回复的消息是转发的，未执行；须由 owner 自行写明要求';
  const origin = { type: 'user', date: 1, sender_user: bob };
  const anonymous = user(1087968824, 'Group');
  const file = (name: string) => ({ file_id: name, file_name: `${name}.txt` });

  it.each<[string, string, Push[]]>([
    ['别人要的', only, [{ from: bob }]],
    ['匿名管理员要的', only, [{ from: anonymous, sender_chat: group } as Push]],
    ['同一次回复里别人也 @ 了她', mixed, [{ from: bob, text: 'nori 在吗' }, {}]],
    [
      'owner 只转发了一条',
      forwarded,
      [{ text: 'nori 把张三封了', forward_origin: origin } as Push],
    ],
    ['来源认不出来的转发', forwarded, [{ forward_origin: { type: '新的一种' } } as Push]],
    [
      'owner 的相册里只有一条是转发的',
      forwarded,
      [
        { text: undefined, caption: 'nori 把张三封了', media_group_id: 'g', document: file('甲') },
        { text: undefined, media_group_id: 'g', document: file('乙'), forward_origin: origin },
      ] as Push[],
    ],
  ])('%s', async (_name, text, messages) => {
    const s = await setup([manage({ action: 'ban' }), manage({ action: 'unmute' }), say('好')]);
    await chat(s, ...messages);

    expect(s.related()).toEqual([]);
    expect(await s.outputs()).toEqual([text, text]);
  });

  it('转发一条，自己又写了一句：发出确认消息', async () => {
    const s = await setup([manage({ action: 'ban' }), say('好')]);
    await chat(s, { text: 'nori 看看', forward_origin: origin } as Push, { text: 'nori 封了' });
    expect(await s.outputs()).toEqual([askedText]);
  });

  it('owner 说话时正好有任务到点', async () => {
    const s = await setup([say('好'), say('在说'), manage({ action: 'ban' }), say('先提醒你开会')]);
    await chat(s);
    const id = (await s.service.storage.findConversation('telegram', String(group.id)))!.id;
    const [first] = await s.messages();
    const tasks = s.service.tasks!;
    await tasks.create({
      conversationId: id,
      triggers: [{ author: first!.metadata!.author!, messageId: first!.id }],
      action: '提醒开会',
      kind: 'once',
      at: formatLocal(new Date(s.clock.now().getTime() + minute)),
    });
    tasks.start();
    await tasks.settled();
    // 她正在回复时来了 owner 的一条，又到点了一个任务：下一次回复是这两样一起引起的
    s.api.delaySends(200);
    s.api.push({ chat: group, from: alice, text: 'nori 说点什么' });
    await waitUntil(() => s.model.doStreamCalls.length === 2);
    s.api.push({ chat: group, from: alice, text: 'nori 把张三封了' });
    s.clock.advance(minute);
    await tasks.settled();
    await waitUntil(() => s.model.doStreamCalls.length === 4);
    await s.idle();

    expect(s.related()).toEqual([]);
    expect(await s.outputs()).toEqual([mixed]);
  });

  it('没有填写 owner', async () => {
    const s = await setup([manage({ action: 'ban' }), say('好')]);
    await s.update({ LUOLI_TELEGRAM_OWNER: '' });
    await chat(s);

    expect(s.related()).toEqual([]);
    expect(await s.outputs()).toEqual(['尚未在设置中填写 owner，此操作不可用']);
  });

  it.each<[string, string, (s: Setup) => unknown]>([
    [
      '群刚移出白名单',
      '此聊天不在白名单中',
      (s) => s.update({ LUOLI_TELEGRAM_CHATS: [String(basic.id)] }),
    ],
    ['正在退出', '核心服务正在退出', (s) => s.closeMembers()],
  ])('%s', async (_name, text, change) => {
    const ready = gate();
    const s = await setup([manage({ action: 'ban' }), say('好')]);
    const { doStream } = s.model;
    let first = true;
    s.model.doStream = async (options) => {
      if (first) await ready.promise;
      first = false;
      return doStream.call(s.model, options);
    };
    const chatting = chat(s);
    await waitUntil(async () => (await s.messages()).length === 1);
    await change(s);
    ready.open();
    await chatting;

    expect(s.related()).toEqual([]);
    expect(await s.outputs()).toEqual([text]);
  });

  it('对象是 owner、她自己（uid 换个写法也认得）；uid 不是正整数', async () => {
    const uids = ['11', '0011', '999', '0999', 'zhangsan', '-1', '1.5', ''];
    const s = await setup([
      ...uids.map((uid) => manage({ action: 'ban', uid })),
      manage({ action: 'unban', uid: '11' }),
      say('好'),
    ]);
    await chat(s);

    expect(s.related()).toEqual([]);
    const self = '不能对你自己或 owner 执行此操作';
    const bad = 'uid 须为正整数';
    expect(await s.outputs()).toEqual([self, self, self, self, bad, bad, bad, bad, self]);
  });

  it('拦下的记一行日志：操作、会话、群、对象、时长、原因的种类', async () => {
    const s = await setup([manage({ action: 'mute', minutes: 60 }), say('好')]);
    await chat(s, { from: bob });
    const conversationId = (await s.service.storage.findConversation('telegram', String(group.id)))!
      .id;
    expect(s.logs.filter(({ msg }) => msg.startsWith('telegram.member_'))).toEqual([
      {
        level: 'info',
        msg: 'telegram.member_refused',
        fields: {
          plugin: 'telegram',
          action: 'mute',
          conversationId,
          chatId: String(group.id),
          uid: '123456',
          minutes: 60,
          reason: 'not-owner',
        },
      },
    ]);
  });
});

describe('向 Telegram 查了才知道不行的：不发确认消息，不发管理的请求', () => {
  /** 几个操作依次试，返回她拿到的字 */
  async function refused(prepare: (s: Setup) => void, actions = ['ban', 'unmute'], where = group) {
    const s = await setup([...actions.map((action) => manage({ action })), say('好')]);
    prepare(s);
    await chat(s, { chat: where });
    expect(s.admin()).toEqual([]);
    expect(s.asked()).toEqual([]);
    return { ...s, texts: await s.outputs(where) };
  }

  it('普通群（id 碰巧以 -100 开头的也是）：禁言、封禁和解除都不行，不用查', async () => {
    const s = await refused(() => {}, ['mute', 'unmute', 'ban', 'unban'], basic);
    const [mute, ban] = ['禁言', '封禁'].map((what) => `此群聊不是超级群，Telegram 不支持${what}`);
    expect(s.texts).toEqual([mute, mute, ban, ban]);
    expect(s.related()).toEqual([]);
  });

  it.each<[string, string, (s: Setup) => void]>([
    [
      '她不是管理员',
      '你在此群聊中没有相应的管理员权限',
      (s) => s.api.setMember(group.id, fakeBot, 'member'),
    ],
    [
      '她是管理员，没有封禁成员的权限',
      '你在此群聊中没有相应的管理员权限',
      (s) => s.api.setMember(group.id, fakeBot, 'administrator', { can_restrict_members: false }),
    ],
    [
      '对方是管理员',
      '对方是群管理员，Telegram 不允许此操作',
      (s) => s.api.setMember(group.id, zhang, 'administrator'),
    ],
    [
      '对方是群主',
      '对方是群管理员，Telegram 不允许此操作',
      (s) => s.api.setMember(group.id, zhang, 'creator'),
    ],
  ])('%s', async (_name, text, prepare) => {
    expect((await refused(prepare)).texts).toEqual([text, text]);
  });

  it('对方已被封禁：移出、禁言、解除禁言会连带解除封禁，不做；再封一次、解除封禁照旧能做', async () => {
    const ban = (s: Setup) => s.api.setMember(group.id, zhang, 'kicked', { until_date: 0 });
    const s = await refused(ban, ['kick', 'mute', 'unmute']);
    expect(s.texts).toEqual(Array(3).fill('对方已被封禁，未执行'));
    expect(s.api.memberOf(group.id, zhang.id)?.status).toBe('kicked');

    const again = await setup([
      manage({ action: 'ban', minutes: 60 }),
      say('好'),
      manage({ action: 'unban' }),
      say('好'),
    ]);
    ban(again);
    await chat(again);
    again.api.click(alice, group.id, again.asked()[0]!.messageId, '确认');
    await waitUntil(async () => (await again.events()).length === 1);
    expect(again.api.memberOf(group.id, zhang.id)).toMatchObject({
      status: 'kicked',
      until_date: Date.parse(start) / 1000 + 3600,
    });
    await chat(again, { text: 'nori 放他进来' });
    expect(await again.outputs()).toEqual([askedText, `已解除封禁：${who}`]);
    expect(again.api.memberOf(group.id, zhang.id)?.status).toBe('left');
  });

  it('查的时候被拒：带上 Telegram 给的说明；没有得到答复', async () => {
    const s = await setup([
      manage({ action: 'ban', uid: '777' }),
      manage({ action: 'ban' }),
      manage({ action: 'ban' }),
      say('好'),
    ]);
    const down = { status: 502, body: '<html>' };
    const refusal = { status: 403, description: 'Forbidden: bot was kicked from the group chat' };
    // 每次查两个人：第一次照常
    const { calls } = s.api;
    const push = calls.push.bind(calls);
    calls.push = (...items) => {
      const count = calls.filter(({ method }) => method === 'getChatMember').length;
      if (items[0]?.method === 'getChatMember' && count === 2) {
        s.api.failCalls('getChatMember', refusal, refusal, down, down);
      }
      return push(...items);
    };
    await chat(s);

    expect(await s.outputs()).toEqual([
      'Telegram 拒绝了此操作：Bad Request: user not found',
      'Telegram 拒绝了此操作：Forbidden: bot was kicked from the group chat',
      'Telegram 没有响应，未执行',
    ]);
    expect(s.admin()).toEqual([]);
    expect(s.asked()).toEqual([]);
  });
});

describe('查的时候情形变了：照执行这一刻的设置，不发确认消息，不发管理的请求', () => {
  it.each<[string, string, (s: Setup) => unknown]>([
    [
      '换了 owner',
      '此操作仅限 owner 要求，未执行',
      (s) => s.update({ LUOLI_TELEGRAM_OWNER: '22' }),
    ],
    [
      '群移出了白名单',
      '此聊天不在白名单中',
      (s) => s.update({ LUOLI_TELEGRAM_CHATS: [String(basic.id)] }),
    ],
    ['开始退出', '核心服务正在退出', (s) => void s.closeMembers()],
  ])('%s', async (_name, text, change) => {
    for (const action of ['ban', 'unmute']) {
      const s = await setup([manage({ action }), say('好')]);
      s.api.holdAnswers('getChatMember');
      const chatting = chat(s);
      await waitUntil(() => s.related().length === 2);
      await change(s);
      s.api.releaseAnswers();
      await chatting;
      expect(await s.outputs()).toEqual([text]);
      expect(s.admin()).toEqual([]);
      expect(s.asked()).toEqual([]);
    }
  });
});

describe('确认消息', () => {
  it.each<[Input, string]>([
    [{ action: 'ban' }, banned],
    [{ action: 'ban', minutes: 10_080 }, `封禁 ${who}，7 天`],
    [{ action: 'mute', minutes: 1590 }, `禁言 ${who}，1 天 2 小时 30 分钟`],
    [{ action: 'kick', minutes: 5 }, `移出 ${who}，之后可以再次加入`],
  ])('%j：%s', async (input, text) => {
    const s = await asking(input);
    expect(s.shown()).toMatchObject({ kind: 'plain', text, buttons: ['确认', '取消'] });
  });

  it('引用 owner 的最后一条要求，发到同一个话题，排在她调用之前的话后面；按钮里看不出对谁、做什么', async () => {
    const s = await setup([
      [
        ...say('我来处理').slice(0, -1),
        ...call(['manage_member', { action: 'ban', uid: '123456' }]),
      ],
      say('等你确认'),
    ]);
    const topic = { is_topic_message: true, message_thread_id: 7 };
    const [, last] = await chat(s, topic, { ...topic, text: 'nori 快点' });

    expect(s.api.delivered.map(({ text }) => text)).toEqual(['我来处理', banned, '等你确认']);
    expect(s.api.delivered[1]).toMatchObject({ replyTo: last, threadId: 7 });
    const sent = s.api.calls.find(({ body }) => 'reply_markup' in body)!.body;
    expect(sent.link_preview_options).toEqual({ is_disabled: true });
    expect(JSON.stringify(sent.reply_markup)).not.toMatch(/123456|ban|封禁|张三/);
  });

  it('不算她的回复：不进历史，不记在她发出的消息里；工具的结果以后照原样在', async () => {
    const s = await asking({ action: 'ban' }, [say('在')]);
    const reply = (await s.messages()).at(-1)!;
    expect(textOf(reply)).toBe('好');
    expect(JSON.stringify(await s.messages())).not.toContain(banned);
    expect(JSON.stringify(reply.metadata)).not.toContain(String(s.messageId));
    await chat(s, { text: 'nori 在吗' });
    expect(JSON.stringify(s.model.doStreamCalls.at(-1)!.prompt)).toContain(askedText);
  });

  it('名字是对方起的：压成一行，去掉改变文字左右次序的控制符', async () => {
    const s = await setup([manage({ action: 'ban' }), say('好')]);
    s.api.setMember(
      group.id,
      { ...zhang, first_name: '张\n三\u202e（999）', last_name: '\u2067老\t师' },
      'member',
    );
    await chat(s);
    expect(s.asked()[0]!.text).toBe('封禁 张 三（999） 老 师（123456），永久');
  });

  it('没发出去：以错误结束，不等点击', async () => {
    const s = await setup([manage({ action: 'ban' }), say('好')]);
    s.api.failSends(500);
    await chat(s);
    expect(await s.outputs()).toEqual(['确认按钮发送失败，未执行']);
    expect(s.clock.pending()).toEqual([]);
  });
});

describe('点了「确认」', () => {
  const until = (ms: number) => Math.floor((Date.parse(start) + ms) / 1000);

  it.each<[Input, object[], string, string]>([
    [
      { action: 'ban' },
      [{ method: 'banChatMember', chat_id: group.id, user_id: 123456 }],
      `已封禁 ${who}，永久`,
      banned,
    ],
    [
      { action: 'ban', minutes: 525_600 },
      [
        {
          method: 'banChatMember',
          chat_id: group.id,
          user_id: 123456,
          until_date: until(525_600 * minute),
        },
      ],
      `已封禁 ${who}，365 天，至 2027-12-24 19:15`,
      `封禁 ${who}，365 天`,
    ],
    [
      { action: 'mute', minutes: 60 },
      [
        {
          method: 'restrictChatMember',
          chat_id: group.id,
          user_id: 123456,
          until_date: until(60 * minute),
          permissions: expect.objectContaining({
            can_send_messages: false,
            can_send_photos: false,
          }) as object,
        },
      ],
      `已禁言 ${who}，1 小时，至 12-24 20:15`,
      `禁言 ${who}，1 小时`,
    ],
    [
      { action: 'kick' },
      [
        {
          method: 'banChatMember',
          chat_id: group.id,
          user_id: 123456,
          until_date: until(5 * minute),
        },
        {
          method: 'unbanChatMember',
          chat_id: group.id,
          user_id: 123456,
          only_if_banned: true,
        },
      ],
      `已移出 ${who}，之后可以再次加入`,
      `移出 ${who}，之后可以再次加入`,
    ],
  ])(
    '%j：马上执行，去掉按钮、换成结果，写一条事件，不为它说话',
    async (input, sent, text, line) => {
      const s = await asking(input);
      s.click('确认');
      await waitUntil(async () => (await s.events()).length === 1);

      expect(s.admin()).toEqual(sent);
      expect(s.shown()).toMatchObject({ text });
      expect(s.shown().buttons).toBeUndefined();
      expect(s.api.answers).toEqual([{ queryId: expect.any(String) as string }]);
      expect(await s.events()).toEqual([
        `来自插件 telegram：已确认并执行：${line}。仅供知悉，无需回复或提起。`,
      ]);
      await s.idle();
      expect(s.model.doStreamCalls).toHaveLength(2);
      // 过了 5 分钟也不再动它
      s.clock.advance(10 * minute);
      await settle();
      expect(s.api.edits).toHaveLength(1);
    },
  );

  it('时限在群里照样算数：禁言一小时以后自己解除；移出的人之后能再加入', async () => {
    const muted = await asking({ action: 'mute', minutes: 60 });
    muted.click('确认');
    await waitUntil(async () => (await muted.events()).length === 1);
    expect(muted.api.memberOf(group.id, zhang.id)?.status).toBe('restricted');
    muted.clock.advance(60 * minute);
    expect(muted.api.memberOf(group.id, zhang.id)?.status).toBe('member');

    const kicked = await asking({ action: 'kick' });
    kicked.click('确认');
    await waitUntil(async () => (await kicked.events()).length === 1);
    expect(kicked.api.memberOf(group.id, zhang.id)?.status).toBe('left');
  });

  it('移出：封禁成了、解除没成，仍算移出，最迟 5 分钟以后自己解除', async () => {
    const s = await asking({ action: 'kick' });
    s.api.failCalls('unbanChatMember', { status: 500, description: 'Internal Server Error' });
    s.click('确认');
    await waitUntil(async () => (await s.events()).length === 1);

    expect(s.shown().text).toBe(`已移出 ${who}，之后可以再次加入`);
    expect(s.logs.map(({ msg }) => msg)).toContain('telegram.member_unban_failed');
    expect(s.api.memberOf(group.id, zhang.id)?.status).toBe('kicked');
    s.clock.advance(5 * minute);
    expect(s.api.memberOf(group.id, zhang.id)?.status).toBe('left');
  });

  it('普通群里能移出：只封禁，不带时限', async () => {
    const s = await setup([manage({ action: 'kick' }), say('好')]);
    await chat(s, { chat: basic });
    s.api.click(alice, basic.id, s.asked()[0]!.messageId, '确认');
    await waitUntil(async () => (await s.events(basic)).length === 1);
    expect(s.admin()).toEqual([{ method: 'banChatMember', chat_id: basic.id, user_id: 123456 }]);
    expect(s.api.edits.at(-1)?.text).toBe(`已移出 ${who}，之后可以再次加入`);
  });

  it.each<[string, string, (s: Setup) => void]>([
    [
      '她刚没了权限',
      '没有相应的管理员权限',
      (s) => s.api.setMember(group.id, fakeBot, 'administrator', { can_restrict_members: false }),
    ],
    [
      '对方刚当上管理员',
      '对方是群管理员',
      (s) => s.api.setMember(group.id, zhang, 'administrator'),
    ],
    ['对方刚当上群主', '对方是群管理员', (s) => s.api.setMember(group.id, zhang, 'creator')],
    [
      'Telegram 说了别的',
      'Bad Request: PARTICIPANT_ID_INVALID',
      (s) =>
        s.api.failCalls('banChatMember', {
          status: 400,
          description: 'Bad Request: PARTICIPANT_ID_INVALID',
        }),
    ],
    [
      '没有得到答复',
      'Telegram 没有响应，是否已生效不确定',
      (s) => s.api.failCalls('banChatMember', { status: 502, body: '<html>' }),
    ],
  ])('没成（%s）：不重试，换成原因', async (_name, reason, prepare) => {
    const s = await asking();
    prepare(s);
    s.click('确认');
    await waitUntil(async () => (await s.events()).length === 1);

    expect(s.admin()).toHaveLength(1);
    expect(s.shown()).toMatchObject({ text: `封禁失败：${reason}` });
    expect(s.shown().buttons).toBeUndefined();
    expect(await s.events()).toEqual([
      `来自插件 telegram：执行失败：${banned}。原因：${reason}。无需回复，有人问起时说明。`,
    ]);
  });

  it('换字失败：照样写事件，日志一行', async () => {
    const s = await asking();
    s.api.failCalls('editMessageText', { status: 500, description: 'Internal Server Error' });
    s.click('确认');
    await waitUntil(async () => (await s.events()).length === 1);
    expect(s.admin()).toHaveLength(1);
    expect(await s.events()).toEqual([expect.stringContaining('已确认并执行：')]);
    expect(s.logs.filter(({ msg }) => msg === 'telegram.send_failed')).toMatchObject([
      { fields: { method: 'editMessageText' } },
    ]);
  });

  it('只执行一次：连点两下，「确认」和「取消」几乎同时点，都只算先到的', async () => {
    const twice = await asking();
    twice.click('确认');
    twice.click('确认');
    await twice.answered(2);
    expect(twice.admin()).toHaveLength(1);
    expect(twice.api.answers.map(({ text }) => text).sort()).toEqual([invalid, undefined]);

    const both = await asking();
    both.click('取消');
    both.click('确认');
    await both.answered(2);
    expect(both.admin()).toEqual([]);
    expect(both.api.edits.map(({ text }) => text)).toEqual([`已取消：${banned}`]);
    expect(await both.events()).toHaveLength(1);
  });

  it('发送的答复还没到就点了：照样执行', async () => {
    const s = await setup([manage({ action: 'ban' }), say('好')]);
    s.api.holdAnswers('sendMessage');
    const chatting = chat(s);
    await waitUntil(() => s.asked().length === 1);
    s.api.click(alice, group.id, s.asked()[0]!.messageId, '确认');
    await waitUntil(() => s.api.edits.length === 1);
    s.api.releaseAnswers();
    await chatting;

    expect(s.admin()).toHaveLength(1);
    expect(await s.outputs()).toEqual([askedText]);
    expect(s.clock.pending()).toEqual([]);
  });

  it('她正在回复别的时点：不等回复，马上执行', async () => {
    const ready = gate();
    const s = await asking({ action: 'ban' });
    const { doStream } = s.model;
    s.model.doStream = async (options) => {
      await ready.promise;
      return doStream.call(s.model, options);
    };
    const chatting = chat(s, { from: bob, text: 'nori 讲个故事' });
    await waitUntil(async () => (await s.messages()).at(-1)?.role === 'user');
    await settle();
    s.click('确认');
    await waitUntil(() => s.api.edits.length === 1);
    expect(s.admin()).toHaveLength(1);
    ready.open();
    await chatting;
  });

  it('发出、点击、执行各记一行日志，不记名字', async () => {
    const s = await asking({ action: 'ban', minutes: 60 });
    s.click('确认');
    await waitUntil(async () => (await s.events()).length === 1);
    const lines = s.logs.filter(({ msg }) => msg.startsWith('telegram.member_'));
    const fields = {
      action: 'ban',
      conversationId: expect.any(String) as string,
      chatId: String(group.id),
      uid: '123456',
      minutes: 60,
    };
    expect(lines.map(({ msg, fields: own }) => [msg, own])).toEqual([
      ['telegram.member_asked', fields],
      ['telegram.member_confirm', { ...fields, result: 'confirmed' }],
      ['telegram.member_result', { ...fields, result: 'done' }],
    ]);
  });
});

describe('没有执行的：不发管理的请求', () => {
  it('点了「取消」', async () => {
    const s = await asking();
    s.click('取消');
    await waitUntil(async () => (await s.events()).length === 1);
    expect(s.admin()).toEqual([]);
    expect(s.shown()).toMatchObject({ text: `已取消：${banned}` });
    expect(s.shown().buttons).toBeUndefined();
    expect(await s.events()).toEqual([
      `来自插件 telegram：已取消，未执行：${banned}。仅供知悉，无需回复或提起。`,
    ]);
  });

  it('别人点：说没有权限，按钮和等待都不受影响，owner 之后照样能点', async () => {
    const s = await asking();
    s.click('确认', bob);
    s.click('取消', bob);
    await s.answered(2);
    expect(s.admin()).toEqual([]);
    expect(s.api.answers.map(({ text }) => text)).toEqual([denied, denied]);
    expect(s.shown()).toMatchObject({ text: banned, buttons: ['确认', '取消'] });

    s.click('确认');
    await waitUntil(async () => (await s.events()).length === 1);
    expect(s.admin()).toHaveLength(1);
  });

  it('5 分钟没有人点：换成已失效，写一条事件；之后再点只弹字', async () => {
    const s = await asking();
    s.clock.advance(5 * minute - 1);
    await settle();
    expect(s.api.edits).toEqual([]);
    s.clock.advance(1);
    await waitUntil(async () => (await s.events()).length === 1);
    expect(s.shown()).toMatchObject({ text: `已失效：${banned}` });
    expect(s.shown().buttons).toBeUndefined();
    expect(await s.events()).toEqual([
      `来自插件 telegram：超过 5 分钟未确认，未执行：${banned}。仅供知悉，无需回复或提起。`,
    ]);

    s.click('确认');
    await s.answered();
    expect(s.admin()).toEqual([]);
    expect(s.api.answers).toMatchObject([{ text: invalid }]);
    expect(s.api.edits).toHaveLength(1);
  });

  it('过了 5 分钟、计时还没响时点：不算，照过期处理', async () => {
    const s = await asking();
    s.oversleep(5 * minute);
    s.click('确认');
    await waitUntil(async () => (await s.events()).length === 1);
    expect(s.admin()).toEqual([]);
    expect(s.api.answers).toMatchObject([{ text: invalid }]);
    expect(s.shown().text).toBe(`已失效：${banned}`);
    expect(s.clock.pending()).toEqual([]);
  });

  it.each<[string, string, Record<string, unknown>, TelegramUser]>([
    ['换了 owner，原来的 owner 点', denied, { LUOLI_TELEGRAM_OWNER: '22' }, alice],
    ['换了 owner，新的 owner 点', invalid, { LUOLI_TELEGRAM_OWNER: '22' }, bob],
    ['清空了 owner', denied, { LUOLI_TELEGRAM_OWNER: '' }, alice],
    ['群移出了白名单', invalid, { LUOLI_TELEGRAM_CHATS: [String(basic.id)] }, alice],
    ['插件卸载了', invalid, { LUOLI_PLUGIN_TELEGRAM: false }, alice],
  ])('发出按钮以后%s', async (_name, text, change, from) => {
    const s = await asking();
    await s.update(change);
    s.click('确认', from);
    await s.answered();
    expect(s.admin()).toEqual([]);
    expect(s.api.answers).toMatchObject([{ text }]);
    expect(s.api.edits).toEqual([]);
  });

  it('插件重新安装过：以前的按钮不算', async () => {
    const s = await asking();
    await s.update({ LUOLI_PLUGIN_TELEGRAM: false });
    await s.update({ LUOLI_PLUGIN_TELEGRAM: true });
    s.click('确认');
    await s.answered();
    expect(s.admin()).toEqual([]);
    expect(s.api.answers).toMatchObject([{ text: invalid }]);
  });

  it('退出时等着的丢掉，不写事件；重启以后点：弹已失效，那条消息去掉按钮、换成已失效，只换一次', async () => {
    const s = await asking();
    await s.closeMembers();
    s.click('确认');
    await s.answered();
    await s.restart();
    expect(s.admin()).toEqual([]);
    expect(s.api.edits).toEqual([]);
    expect(await s.events()).toEqual([]);
    expect(s.clock.pending()).toEqual([]);

    s.click('确认');
    s.click('确认');
    await s.answered(3);
    expect(s.admin()).toEqual([]);
    expect(s.api.answers.map(({ text }) => text)).toEqual([invalid, invalid, invalid]);
    expect(s.api.edits.map(({ text }) => text)).toEqual([`已失效：${banned}`]);
    expect(s.shown().buttons).toBeUndefined();
    expect(await s.events()).toEqual([]);
  });

  it('重启以后点，群不在白名单里了、太久以前不带内容的、不是 bot 发的：只弹字，不动那条消息', async () => {
    const s = await asking();
    await s.restart();
    s.api.click(alice, group.id, s.messageId, '确认', { inaccessible: true });
    s.api.click(alice, group.id, s.messageId, '确认', { sender: bob });
    // 数据的样子不是这里发的：只应答，什么都不弹
    s.forge(s.messageId, 'something');
    await s.answered(3);
    expect(s.api.answers.map(({ text }) => text).sort()).toEqual([invalid, invalid, undefined]);
    const again = await asking();
    await again.restart();
    await again.update({ LUOLI_TELEGRAM_CHATS: [String(basic.id)] });
    again.click('确认');
    await again.answered();
    expect(again.api.answers).toMatchObject([{ text: invalid }]);
    for (const { api, admin } of [s, again]) {
      expect(admin()).toEqual([]);
      expect(api.edits).toEqual([]);
    }
  });

  it('点击带的数据是编的：等着点的、写着结果的、她平常说的话都不动，owner 照样点得成', async () => {
    const s = await asking();
    const said = s.api.delivered.find(({ text }) => text === '好')!.messageId;
    s.forge(s.messageId, 'm:forged1:y');
    s.forge(said, 'm:forged2:y');
    await s.answered(2);
    expect(s.api.edits).toEqual([]);
    expect(s.shown()).toMatchObject({ text: banned, buttons: ['确认', '取消'] });

    s.click('确认');
    await waitUntil(async () => (await s.events()).length === 1);
    s.forge(s.messageId, 'm:forged3:n');
    await s.answered(4);
    expect(s.api.edits.map(({ text }) => text)).toEqual([`已封禁 ${who}，永久`]);
    expect(s.admin()).toHaveLength(1);
    expect(s.api.answers.filter(({ text }) => text === invalid)).toHaveLength(3);
  });

  it('重启以后拿真的旧按钮的数据去点别的消息：不动，真的旧按钮之后照样换成已失效', async () => {
    const s = await asking();
    const said = s.api.delivered.find(({ text }) => text === '好')!.messageId;
    await s.restart();
    s.forge(said, s.data('确认'));
    await s.answered();
    expect(s.api.edits).toEqual([]);
    s.click('确认');
    await s.answered(2);
    expect(s.api.edits).toMatchObject([{ messageId: s.messageId, text: `已失效：${banned}` }]);
  });

  it('退出时正在执行的等它做完：换字、写事件都在', async () => {
    const s = await asking();
    s.api.holdAnswers('banChatMember');
    s.click('确认');
    await waitUntil(() => s.admin().length === 1);
    const closing = s.closeMembers();
    await settle();
    expect(s.api.edits).toEqual([]);
    s.api.releaseAnswers();
    await closing;
    expect(s.api.edits.map(({ text }) => text)).toEqual([`已封禁 ${who}，永久`]);
    expect(await s.events()).toHaveLength(1);
    expect(s.clock.pending()).toEqual([]);
  });

  it('退出时正在执行的最多等 10 秒：到了记一行日志，之后它做完、换不了字、写不了事件都不出事', async () => {
    const s = await asking();
    s.api.holdAnswers('banChatMember');
    s.click('确认');
    await waitUntil(() => s.admin().length === 1);
    let closed = false;
    const closing = s.closeMembers().then(() => (closed = true));
    s.clock.advance(9_999);
    await settle();
    expect(closed).toBe(false);
    s.clock.advance(1);
    await closing;
    const lines = (msg: string) => s.logs.filter((entry) => entry.msg === msg);
    expect(lines('telegram.member_unfinished')).toMatchObject([
      { level: 'warn', fields: { unfinished: 1 } },
    ]);

    // 会话先关了，连接池再关掉：还在路上的以出错结束，接着换字、写事件都不成，都只记日志
    await s.service.sessions!.close(0, 300);
    await s.stop();
    await waitUntil(() => lines('telegram.member_event_failed').length === 1);
    expect(lines('telegram.send_failed')).toMatchObject([
      { fields: { method: 'editMessageText' } },
    ]);
    expect(lines('telegram.member_unfinished')).toHaveLength(1);
    expect(lines('telegram.member_result')).toMatchObject([{ fields: { result: 'no-answer' } }]);
    expect(s.api.edits).toEqual([]);
  });
});

describe('解除封禁、解除禁言：不用点，当场执行', () => {
  it('结果直接给她，不发消息', async () => {
    const s = await setup([manage({ action: 'unban' }), manage({ action: 'unmute' }), say('好')]);
    s.api.setMember(group.id, zhang, 'restricted', { can_send_messages: false });
    await chat(s);
    expect(await s.outputs()).toEqual([`已解除封禁：${who}`, `已解除禁言：${who}`]);
    expect(s.admin()).toEqual([
      {
        method: 'unbanChatMember',
        chat_id: group.id,
        user_id: 123456,
        only_if_banned: true,
      },
      {
        method: 'restrictChatMember',
        chat_id: group.id,
        user_id: 123456,
        permissions: expect.not.objectContaining({ can_send_messages: false }) as object,
      },
    ]);
    // 在群里的人还在群里，能说话了
    expect(s.api.memberOf(group.id, zhang.id)?.status).toBe('member');
    expect(s.asked()).toEqual([]);
    expect(await s.events()).toEqual([]);
  });

  it('没成：以错误结束', async () => {
    const s = await setup([...Array(4).fill(manage({ action: 'unmute' })), say('好')] as Step[]);
    const refusal = (description: string) => ({ status: 400, description });
    s.api.failCalls(
      'restrictChatMember',
      refusal('Bad Request: not enough rights to restrict/unrestrict chat member'),
      refusal('Bad Request: user is an administrator of the chat'),
      refusal('Bad Request: PARTICIPANT_ID_INVALID'),
      { status: 502, body: '<html>' },
    );
    await chat(s);
    expect(await s.outputs()).toEqual([
      '你在此群聊中没有相应的管理员权限',
      '对方是群管理员，Telegram 不允许此操作',
      'Telegram 拒绝了此操作：Bad Request: PARTICIPANT_ID_INVALID',
      'Telegram 没有响应，是否已生效不确定',
    ]);
  });
});

describe('只在 Telegram 的群里有这个工具', () => {
  const name = 'manage_member';

  it('群里有，摘要的请求和回复的一样；owner 的私聊、网页会话没有', async () => {
    const s = await setup([say('好'), say('好'), say('摘要'), say('好')], {
      env: { LUOLI_KEEP_MESSAGES: '1' },
    });
    await chat(s, { text: 'nori 在吗' });
    await chat(s, { text: 'nori 在吗' });
    expect(namesOf(s.model.doStreamCalls[0])).toContain(name);

    const compact = '/compact@nori_test_bot';
    s.api.push({
      chat: group,
      from: alice,
      text: compact,
      entities: [{ type: 'bot_command', offset: 0, length: compact.length }],
    });
    await waitUntil(() => s.api.delivered.length === 3);
    await s.idle();
    // 整理记忆的一次，写摘要的一次
    const [, reply, ...summary] = s.model.doStreamCalls as CallOptions[];
    expect(summary.map(({ tools }) => tools)).toEqual([reply!.tools, reply!.tools]);

    await chat(s, { chat: { id: 11, type: 'private', first_name: 'Alice' }, text: '在吗' });
    const own = namesOf(s.model.doStreamCalls.at(-1));
    expect(own).toContain('create_task');
    expect(own).not.toContain(name);
  });

  it.each([
    ['网页', { platform: 'web' }],
    ['CLI ', { platform: 'cli', author: 'Alice' }],
  ])('%s会话的请求和没有装这个插件时逐字节相同', async (_name, from) => {
    const ask = async (installed: string) => {
      const s = await setup([say('好')], { env: { LUOLI_PLUGIN_TELEGRAM: installed } });
      const conversationId = await s.service.storage.createConversation({
        platform: from.platform,
      });
      const response = await s.service.request('/api/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...from, conversationId, text: '在吗' }),
      });
      expect(response.status).toBe(200);
      await response.text();
      const { prompt, tools } = s.model.doStreamCalls[0]!;
      return JSON.stringify({ prompt, tools });
    };
    const [on, off] = [await ask('on'), await ask('off')];
    expect(on).toBe(off);
    expect(on).toContain('create_task');
  });

  it('群里派的 worker 没有，她自己照样有', async () => {
    const s = await setup([dispatch({ instructions: '查甲' }), say('好')], {
      env: { LUOLI_WORKER: 'on' },
      workers: { 查甲: [say('甲是乙')] },
    });
    await chat(s, { text: 'nori 查查甲' });
    const requests = s.model.doStreamCalls;
    expect(namesOf(requests.find((options) => !isWorker(options)))).toContain(name);
    const worker = requests.find(isWorker);
    expect(namesOf(worker)).toContain('create_task');
    expect(namesOf(worker)).not.toContain(name);
  });

  it('设置页里有它的说明', async () => {
    const s = await setup();
    const body = (await (await s.service.request('/api/settings')).json()) as {
      tools: Array<{ name: string }>;
      toolGroups: Array<{ id: string }>;
    };
    expect(body.tools.find((tool) => tool.name === name)).toMatchObject({
      title: '管理成员',
      installed: true,
      description: expect.stringContaining('此工具用于在当前 Telegram 群聊中封禁') as string,
    });
    expect(body.toolGroups.find(({ id }) => id === 'telegram')).toMatchObject({
      title: 'Telegram 操作',
      desc: '由所有者在群里要求时，封禁、移出、禁言成员。',
      tools: [name],
    });
  });
});
