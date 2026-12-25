import type { TelegramChat } from '@chat-adapter/telegram';
import { describe, expect, it } from 'vitest';
import { platformIdsOf } from '../core/index.js';
import { fakeBot } from '../telegram/fake-api.js';
import { gate, waitUntil } from './test-kit.js';
import {
  alice,
  askedText,
  basic,
  bob,
  chat,
  confirming,
  group,
  minute,
  settle,
  setup,
  start,
  user,
  useTelegramOps,
  zhang,
  type Push,
  type Setup,
} from './test-telegram-ops.js';
import {
  call,
  dispatch,
  isWorker,
  namesOf,
  promptText,
  refused,
  say,
  scripted,
  type CallOptions,
  type Step,
} from './worker/test-workers.js';

// 删除消息（ADR-0048），整条链（搭法见 test-telegram-ops.ts）。看的首先是向 Telegram 发出的编号，一个不多、一个不少。
// 按钮的规矩（只认提要求的人、5 分钟、重启、伪造的数据）和管理成员是同一份，见 telegram-members.test.ts；挑哪几条的各种
// 边界见 src/telegram/message-selection.test.ts

useTelegramOps();

const privateChat: TelegramChat = { id: alice.id, type: 'private', first_name: 'Alice' };
const day = 24 * 60 * minute;
/** 比确认按钮的时钟早这么久的发出时间（Unix 秒） */
const ago = (ms: number) => Math.floor((Date.parse(start) - ms) / 1000);
/** 消息隔得再久也不切段 */
const oneSegment = { LUOLI_IDLE_MINUTES: '1000000000' };

type Input = Record<string, unknown>;
const remove = (input: Input): Step => call(['manage_messages', { action: 'delete', ...input }]);
/** 她先说几句、每句一条消息，再说最后一句 */
const saying = (...texts: string[]): Step[] =>
  texts.map((text, at) =>
    at === texts.length - 1 ? say(text) : [...say(text).slice(0, -1), ...call(['list_tasks', {}])],
  );

/** 相册里的一条，内容是文件 */
const album = (name: string): Push =>
  ({
    text: undefined,
    media_group_id: 'g',
    document: { file_id: name, file_name: name },
  }) as Push;

/** 群里来了这几条没有叫她的，等都记下；没写的是 Bob 说「在吗」 */
async function record(s: Setup, ...messages: Push[]): Promise<number[]> {
  const ids = s.api.push(
    ...messages.map((message) => ({ chat: group, from: bob, text: '在吗', ...message })),
  );
  const where = messages[0]?.chat ?? group;
  await waitUntil(async () => {
    const known = new Set((await s.messages(where)).flatMap(platformIdsOf));
    return ids.every((id) => known.has(String(id)));
  }, 5000);
  return ids;
}

/** 她先照 before 回，再在 alice 要求时照 input 删；input 等到那时才取，拿得到各条的编号 */
function deleting(
  input: () => Input,
  {
    before = [],
    after = [],
    env,
  }: { before?: Step[]; after?: Step[]; env?: Record<string, string> } = {},
) {
  return setup([...before, () => remove(input()), say('好'), ...after], {
    env: { ...oneSegment, ...env },
  });
}

/** alice 要求删除，发出了确认消息 */
async function ask(s: Setup, message: Push = {}) {
  const before = s.admin().length;
  const ids = await chat(s, { text: 'nori 删掉', ...message });
  expect((await s.outputs(message.chat)).at(-1)).toBe(askedText);
  expect(s.admin()).toHaveLength(before);
  const confirmation = confirming(s, message.chat ? { chat: message.chat } : {});
  return {
    ...confirmation,
    ids,
    /** 点「确认」，等要做的事做完 */
    async confirm() {
      const answered = s.api.answers.length;
      confirmation.click('确认');
      await confirmation.answered(answered + 1);
      await s.idle();
    },
  };
}

/** 向 Telegram 发出的删除，各次的编号 */
const sent = (s: Setup) =>
  s.admin().map((body) => (body as { message_ids?: number[] }).message_ids);
/** 会话里移出了上下文的消息的编号 */
const dismissed = async (s: Setup, where = group) =>
  (await s.messages(where))
    .filter(({ metadata }) => metadata?.dismissed)
    .flatMap(platformIdsOf)
    .map(Number);

describe('范围', () => {
  it('混着别人的、管理员的、她自己的、没有记录的、已经删掉的：点了以后只删定好的那一串', async () => {
    let from = 0;
    let gone = 0;
    const steps = [() => remove({ ids: [gone] }), say('好'), () => remove({ from })];
    const s = await setup([say('我在'), ...steps, say('好')], { env: oneSegment });
    s.api.setMember(group.id, user(33, '老王'), 'administrator', {});
    [from] = (await record(
      s,
      { from: zhang, text: '有人在吗' },
      { from: user(33, '老王'), text: '我是管理员' },
    )) as [number];
    await chat(s, { text: 'nori 在吗' });
    [gone] = (await record(s, { from: zhang, text: '先删这条' })) as [number];
    await (await ask(s)).confirm();
    expect(sent(s)).toEqual([[gone]]);
    s.api.calls.length = 0;
    const [last] = (await record(s, { from: bob, text: '收到' })) as [number];

    const asking = await ask(s);
    const trigger = asking.ids[0]!;
    // 先删掉的那条不在；她发出的确认消息、她别的话都没有漏
    const expected = Array.from({ length: trigger - from }, (_, at) => from + at).filter(
      (id) => id !== gone,
    );
    const known = (await s.messages()).flatMap(platformIdsOf).map(Number);
    const count = expected.filter((id) => known.includes(id)).length;
    expect(count).toBeLessThan(expected.length);
    expect(asking.shown().text).toBe(
      [
        `删除编号 ${from} 至 ${last} 的消息，有记录的 ${count} 条`,
        '最早：张三「有人在吗」',
        '最晚：Bob「收到」',
      ].join('\n'),
    );

    // 点之前又来了新消息：不在里面
    await record(s, {}, { from: zhang });
    await asking.confirm();
    expect(s.admin()).toEqual([
      { method: 'deleteMessages', chat_id: group.id, message_ids: expected },
    ]);
    const line = `删除编号 ${from} 至 ${last} 的消息，有记录的 ${count} 条`;
    expect(asking.shown().text).toBe(`已${line}`);
    expect((await s.events()).at(-1)).toBe(
      `来自插件 telegram：已确认并执行：${line}。仅供知悉，无需回复或提起。`,
    );
  });

  it.each([
    ['正好是要求的那条', 1],
    ['比要求的那条大', 5000],
  ])('结束的编号%s：截到它前面一条，不删要求本身', async (_name, more) => {
    let from = 0;
    const s = await deleting(() => ({ from, to: from + more }));
    [from] = (await record(s, {})) as [number];
    const asking = await ask(s);
    expect(asking.ids).toEqual([from + 1]);
    expect(asking.shown().text.split('\n')[0]).toBe(
      `删除编号 ${from} 至 ${from} 的消息，有记录的 1 条`,
    );
    await record(s, {}, {});
    await asking.confirm();
    expect(sent(s)).toEqual([[from]]);
  });

  it('只删一个人的', async () => {
    let from = 0;
    const s = await deleting(() => ({ from, uid: '0123456' }));
    const [first, , third] = (await record(
      s,
      { from: zhang, text: '加微信领红包，先到先得，仅限今天，过时不候，快来' },
      {},
      { from: zhang, text: '最后一天！' },
    )) as [number, number, number];
    from = first;
    const asking = await ask(s);
    expect(asking.shown().text).toBe(
      '删除 2 条消息\n张三「加微信领红包，先到先得，仅限今天，过时不…」\n张三「最后一天！」',
    );
    await asking.confirm();
    expect(sent(s)).toEqual([[first, third]]);
  });

  it('超过 100 个：什么都不发', async () => {
    const s = await deleting(() => ({ from: 1, to: 157 }));
    s.api.push(...Array.from({ length: 200 }, () => ({ chat: basic, from: bob })));
    await chat(s);
    expect(await s.outputs()).toEqual(['此范围有 157 个编号，一次最多 100 个，未删除任何消息']);
    expect(s.related()).toEqual([]);
  });

  it('有的超过 48 小时：不删，写明几条；比它们早的、没有记录的也不发', async () => {
    let from = 0;
    const s = await deleting(() => ({ from: from - 1 }));
    // 占一个她没收到过的编号
    s.api.push({ chat: { id: -1009999999999, type: 'supergroup' }, from: bob, text: '别处的' });
    const ids = (await record(
      s,
      { text: '很久以前', date: ago(3 * day) },
      { text: '点按钮的时候就过了', date: ago(2 * day - 3 * minute) },
      { text: '还能删', date: ago(2 * day - 10 * minute) },
    )) as [number, number, number];
    [from] = ids;
    const asking = await ask(s);
    expect(asking.shown().text).toBe(
      [
        `删除编号 ${ids[2]} 至 ${ids[2]} 的消息，有记录的 1 条`,
        '最早：Bob「还能删」',
        '最晚：Bob「还能删」',
        '另有 2 条已超过 48 小时，不会删除',
      ].join('\n'),
    );
    await asking.confirm();
    expect(sent(s)).toEqual([[ids[2]]]);
  });
});

describe('一条条的编号', () => {
  it('链接里来的、没有记录的：超级群里比要求的那条小的认', async () => {
    let ids: number[] = [];
    const s = await deleting(() => ({ ids }));
    const [first, second] = (await record(s, { from: zhang, text: '广告' }, {})) as [
      number,
      number,
    ];
    // 插件替她发的不进历史，她没有记录
    const lost = second + 1;
    s.api.push({ chat: { id: -1009999999999, type: 'supergroup' }, from: bob, text: '别处的' });
    ids = [lost, first];
    const asking = await ask(s);
    expect(asking.shown().text).toBe(`删除 2 条消息\n张三「广告」\n编号 ${lost}（没有记录）`);
    await asking.confirm();
    expect(sent(s)).toEqual([[first, lost]]);
  });

  it('两条链接，一条没有记录、比已经过期的更早：不删，也在确认消息里写明', async () => {
    let ids: number[] = [];
    const s = await deleting(() => ({ ids }));
    // 占一个她没收到过的编号
    const [lost] = s.api.push({
      chat: { id: -1009999999999, type: 'supergroup' },
      from: bob,
      text: '别处的',
    }) as [number];
    const [, alive] = (await record(
      s,
      { text: '很久以前', date: ago(3 * day) },
      { from: zhang, text: '广告', date: ago(minute) },
    )) as [number, number];
    ids = [lost, alive];
    const asking = await ask(s);
    expect(asking.shown().text).toBe(
      '删除 1 条消息\n张三「广告」\n另有 1 条已超过 48 小时，不会删除',
    );
    await asking.confirm();
    expect(sent(s)).toEqual([[alive]]);
  });

  it('编的编号，正好是她回复期间来的新消息：整个不做', async () => {
    let known = 0;
    let fresh: number[] = [];
    const s = await setup(
      [
        () => {
          fresh = s.api.push({ chat: group, from: bob, text: '新来的' });
          return call(['list_tasks', {}]);
        },
        () => remove({ ids: [known, ...fresh] }),
        () => remove({ ids: [fresh[0]! + 1, fresh[0]! + 2, 0] }),
        say('好'),
      ],
      { env: oneSegment },
    );
    [known] = (await record(s, {})) as [number];
    const { doStream } = s.model;
    s.model.doStream = async (options) => {
      // 第二次请求之前，新来的已经记下了
      if (fresh.length > 0) {
        await waitUntil(async () =>
          (await s.messages()).flatMap(platformIdsOf).includes(String(fresh[0])),
        );
      }
      return doStream.call(s.model, options);
    };
    await chat(s);
    const id = fresh[0]!;
    expect((await s.outputs()).slice(1)).toEqual([
      `没有编号为 ${id} 的消息，未执行`,
      `没有编号为 ${id + 1}、${id + 2}、0 的消息，未执行`,
    ]);
    expect(s.related()).toEqual([]);
  });

  it('相册：第一条的编号算整个相册，别的只算那一条；全部删完了才移出上下文', async () => {
    let ids: number[] = [];
    const steps = [() => remove({ ids }), say('好')];
    const s = await setup([...steps, ...steps, ...steps, say('在')], { env: oneSegment });
    const [first, second, third] = (await record(
      s,
      { ...album('甲.txt'), caption: '三张图' },
      album('乙.txt'),
      album('丙.txt'),
    )) as [number, number, number];

    ids = [second];
    await (await ask(s)).confirm();
    expect(await dismissed(s)).toEqual([]);
    // 剩下的两条
    ids = [first];
    const rest = await ask(s);
    expect(rest.shown().text.split('\n')[0]).toBe('删除 2 条消息');
    await rest.confirm();
    expect(sent(s)).toEqual([[second], [first, third]]);
    expect(await dismissed(s)).toEqual([first, second, third]);

    // 都删过了：没有可删的
    await chat(s);
    expect((await s.outputs()).at(-1)).toBe('没有符合条件的消息，未执行');
  });

  it('多于 10 条：列前 10 行，写明还有几条', async () => {
    let ids: number[] = [];
    const s = await deleting(() => ({ ids }));
    ids = await record(s, ...Array.from({ length: 12 }, (_, at) => ({ text: `第 ${at + 1} 条` })));
    const asking = await ask(s);
    const rows = asking.shown().text.split('\n');
    expect(rows).toHaveLength(12);
    expect(rows[10]).toBe('Bob「第 10 条」');
    expect(rows[11]).toBe('另有 2 条未列出');
  });
});

describe('最近几条', () => {
  it('混着她自己的和别人的：各写清是谁的；这次回复里、调用之前说的话不算', async () => {
    const s = await setup(
      [
        ...saying('第一句', '第二句'),
        [
          ...say('我来处理').slice(0, -1),
          ...call(['manage_messages', { action: 'delete', last: 3 }]),
        ],
        say('好'),
        say('在'),
      ],
      { env: oneSegment },
    );
    await chat(s, { text: 'nori 在吗' });
    const own = s.api.delivered.map(({ messageId }) => messageId);
    const others = await record(s, { from: zhang, text: '广告' }, { text: '[图片]\n看这里' });
    const asking = await ask(s);
    expect(s.api.delivered.map(({ text }) => text)[2]).toBe('我来处理');
    expect(asking.shown().text).toBe(
      '删除 3 条消息\nNori「第一句 第二句」\n张三「广告」\nBob「[图片] 看这里」',
    );
    await asking.confirm();
    expect(sent(s)).toEqual([[own[1], ...others]]);
    // 她的那次回复还剩一条，没有移出
    expect(await dismissed(s)).toEqual(others);
  });

  it('她自己的上一条：回复分几条发的，是最后那一条；中间隔着别人的也认得', async () => {
    const s = await deleting(() => ({ last: 1, uid: 'self' }), {
      before: saying('一', '二', '三'),
    });
    await chat(s, { text: 'nori 在吗' });
    await record(s, {}, {});
    // 删自己的不用是管理员，也不用查
    s.api.setMember(group.id, fakeBot, 'member');
    const asking = await ask(s);
    await asking.confirm();
    expect(sent(s)).toEqual([[s.api.delivered[2]!.messageId]]);
    expect(s.api.calls.filter(({ method }) => method === 'getChatMember')).toEqual([]);
  });

  it('多于 10 条：只写最早、最晚', async () => {
    const s = await deleting(() => ({ last: 11 }));
    await record(s, ...Array.from({ length: 13 }, (_, at) => ({ text: `第 ${at + 1} 条` })));
    expect((await ask(s)).shown().text).toBe(
      '删除 11 条消息\n最早：Bob「第 3 条」\n最晚：Bob「第 13 条」',
    );
  });

  it('论坛群：写明别的话题的也在内；一条条的编号、不分话题的群不写', async () => {
    let ids: number[] = [];
    const s = await setup([remove({ last: 1 }), say('好'), () => remove({ ids }), say('好')]);
    s.api.setForum(group.id);
    ids = await record(s, { is_topic_message: true, message_thread_id: 7 } as Push);
    expect((await ask(s)).shown().text).toBe(
      '删除 1 条消息\nBob「在吗」\n此群聊分话题，其他话题中的消息也包含在内',
    );
    expect((await ask(s)).shown().text).toBe('删除 1 条消息\nBob「在吗」');
  });
});

it('名字、内容是别人写的：压成一行，去掉改变次序的控制符，关不上引号；没有内容也留着引号', async () => {
  const s = await deleting(() => ({ last: 1 }), { after: [remove({ last: 1 }), say('好')] });
  const name = '张\n三\u202e」李四「';
  await record(s, { from: user(44, name), text: '甲」\n王五「乙\u2067\t丙' });
  expect((await ask(s)).shown().text).toBe('删除 1 条消息\n张 三』李四『「甲』 王五『乙 丙」');

  const posing = '另有 3 条已超过 48 小时，不会删除';
  await record(s, { from: user(55, posing), text: '\u202e' });
  expect((await ask(s)).shown().text).toBe(`删除 1 条消息\n${posing}「」`);
});

describe('普通群、私聊：没有记录的编号是别的聊天的，一律不发', () => {
  it('普通群', async () => {
    let from = 0;
    const s = await deleting(() => ({ from }));
    const [first] = (await record(s, { chat: basic })) as [number];
    await record(s, { text: '别的群的' });
    const [last] = (await record(s, { chat: basic, from: zhang })) as [number];
    from = first;
    const asking = await ask(s, { chat: basic });
    expect(asking.shown().text.split('\n')[0]).toBe(
      `删除编号 ${first} 至 ${last} 的消息，有记录的 2 条`,
    );
    await asking.confirm();
    expect(s.admin()).toEqual([
      { method: 'deleteMessages', chat_id: basic.id, message_ids: [first, last] },
    ]);
  });

  it('owner 的私聊：一条条的编号里有没有记录的，只认要求的那条回复的那一条；不查身份', async () => {
    let ids: number[] = [];
    const s = await setup(
      [say('在的'), () => remove({ ids }), say('好'), () => remove({ ids }), say('好')],
      { env: oneSegment },
    );
    const [hello] = (await chat(s, { chat: privateChat, text: '在吗' })) as [number];
    const [elsewhere] = (await record(s, {})) as [number];
    ids = [hello, elsewhere];
    await chat(s, { chat: privateChat, text: '删掉' });
    expect((await s.outputs(privateChat)).at(-1)).toBe(`没有编号为 ${elsewhere} 的消息，未执行`);

    // 回复了一条指令的提示，她没有记录
    const notice = elsewhere + 1;
    ids = [hello, notice];
    const asking = await ask(s, {
      chat: privateChat,
      text: '删掉',
      reply_to_message: {
        message_id: notice,
        date: 1,
        chat: privateChat,
        from: fakeBot,
        text: '已压缩',
      },
    } as Push);
    await asking.confirm();
    expect(s.admin()).toEqual([
      { method: 'deleteMessages', chat_id: alice.id, message_ids: [hello, notice] },
    ]);
    expect(s.related().map(({ method }) => method)).toEqual(['sendMessage', 'deleteMessages']);
  });
});

describe('不行的：不发确认消息', () => {
  it('别人要的：一个请求都不发，记一行日志', async () => {
    const s = await setup([remove({ last: 1 }), say('好')]);
    await record(s, {});
    await chat(s, { from: bob });
    expect(s.related()).toEqual([]);
    expect(await s.outputs()).toEqual(['此操作仅限 owner 要求，未执行']);
    const conversationId = (await s.service.storage.findConversation('telegram', String(group.id)))!
      .id;
    expect(s.logs.filter(({ msg }) => msg.startsWith('telegram.message_'))).toEqual([
      {
        level: 'info',
        msg: 'telegram.message_refused',
        fields: {
          plugin: 'telegram',
          action: 'delete',
          conversationId,
          chatId: String(group.id),
          reason: 'not-owner',
        },
      },
    ]);
  });

  it('她不是管理员、没有删除消息的权限，要删的里有别人的、不知道是谁的', async () => {
    const s = await setup([say('在'), remove({ last: 2 }), remove({ ids: [1] }), say('好')]);
    await record(s, {});
    await chat(s, { text: 'nori 在吗' });
    s.api.setMember(group.id, fakeBot, 'administrator', { can_restrict_members: true });
    await chat(s);
    expect(await s.outputs()).toEqual(Array(2).fill('你在此群聊中没有相应的管理员权限'));
    expect(s.asked()).toEqual([]);
  });
});

describe('点了以后', () => {
  const secret = '不能留下的内容';

  it('点了「取消」、过期、重启以后点：换成的字和事件都不带内容', async () => {
    const s = await deleting(() => ({ last: 1 }), {
      after: [remove({ last: 1, uid: '123456' }), say('好'), remove({ last: 1, uid: '123456' })],
    });
    await record(s, { from: zhang, text: secret });
    const cancelled = await ask(s);
    expect(cancelled.shown().text).toContain(secret);
    cancelled.click('取消');
    await cancelled.answered();
    const expired = await ask(s);
    s.clock.advance(5 * minute);
    await settle();
    const old = await ask(s);
    await s.restart();
    old.click('确认');
    await old.answered(2);

    expect([cancelled, expired, old].map(({ shown }) => shown().text)).toEqual([
      '已取消：删除 1 条消息',
      '已失效：删除 1 条消息',
      '已失效：删除 1 条消息',
    ]);
    expect(await s.events()).toEqual([
      '来自插件 telegram：已取消，未执行：删除 1 条消息。仅供知悉，无需回复或提起。',
      '来自插件 telegram：超过 5 分钟未确认，未执行：删除 1 条消息。仅供知悉，无需回复或提起。',
    ]);
    expect(s.admin()).toEqual([]);
  });

  it('没删成（她刚没了权限）：不重试，不移出上下文；没有回应的也不移', async () => {
    const s = await deleting(() => ({ last: 1 }), {
      after: [remove({ last: 1, uid: '123456' }), say('好')],
    });
    await record(s, { from: zhang, text: secret });
    const first = await ask(s);
    s.api.setMember(group.id, fakeBot, 'member');
    await first.confirm();
    expect(first.shown().text).toBe('删除失败：没有相应的管理员权限');
    expect((await s.events()).at(-1)).toBe(
      '来自插件 telegram：执行失败：删除 1 条消息。原因：没有相应的管理员权限。无需回复，有人问起时说明。',
    );

    s.api.setMember(group.id, fakeBot, 'administrator', { can_delete_messages: true });
    s.api.calls.length = 0;
    const second = await ask(s);
    s.api.failCalls('deleteMessages', { status: 502, body: '<html>' });
    await second.confirm();
    expect(second.shown().text).toBe('删除失败：Telegram 没有响应，是否已生效不确定');
    expect(sent(s)).toHaveLength(1);
    expect(await dismissed(s)).toEqual([]);
  });

  it('删完以后的请求里没有那几条，别人回复它们的不带内容；日志不记内容、名字', async () => {
    const s = await deleting(() => ({ last: 2 }), { after: [say('在')] });
    const ids = await record(s, { from: zhang, text: secret }, { from: zhang, text: '乙乙乙' });
    await (await ask(s)).confirm();
    expect(await dismissed(s)).toEqual(ids);
    const [message] = await s.messages();
    expect(message!.metadata!.dismissed!.by).toEqual({ id: '11', name: 'Alice' });

    await chat(s, {
      text: 'nori 那是什么',
      reply_to_message: { message_id: ids[0], date: 1, chat: group, from: zhang, text: secret },
    } as Push);
    const prompt = promptText(s.model.doStreamCalls.at(-1));
    expect(prompt).toContain('那是什么');
    expect(prompt).toContain('reply_to=\\"张三\\"');
    expect(prompt).not.toMatch(new RegExp(`${secret}|乙乙乙`));

    const logs = s.logs.filter(({ msg }) => msg.startsWith('telegram.message_'));
    expect(logs.map(({ msg, fields }) => [msg, fields.messages, fields.result])).toEqual([
      ['telegram.message_asked', 2, undefined],
      ['telegram.message_confirm', 2, 'confirmed'],
      ['telegram.message_result', 2, 'done'],
    ]);
    expect(JSON.stringify(logs)).not.toMatch(/张三|Alice|乙乙乙/);
  });

  it('以前的段里的删掉以后，检索、按时间读历史都没有它；相册只删了一条的仍找得到', async () => {
    let ids: number[] = [];
    const look = [
      call(['search_history', { query: '香山' }], ['read_history', { from: '2020-01-01' }]),
      say('好'),
    ];
    const s = await setup([...look, () => remove({ ids }), say('好'), ...look], {
      env: oneSegment,
      history: true,
    });
    const [whole, , second] = (await record(
      s,
      { from: zhang, text: '去香山的甲' },
      { ...album('甲.txt'), caption: '去香山的乙' },
      album('乙.txt'),
    )) as [number, number, number];
    const clear = '/clear@nori_test_bot';
    s.api.push({
      chat: group,
      from: alice,
      text: clear,
      entities: [{ type: 'bot_command', offset: 0, length: clear.length }],
    });
    await waitUntil(() => s.api.delivered.length === 1);
    await s.idle();

    const found = async () => {
      const before = (await s.outputs()).length;
      await s.indexed();
      await chat(s, { text: 'nori 找找' });
      return (await s.outputs())
        .slice(before)
        .map((text) => ['去香山的甲', '去香山的乙'].filter((said) => String(text).includes(said)));
    };
    expect(await found()).toEqual(Array(2).fill(['去香山的甲', '去香山的乙']));
    ids = [whole, second];
    await (await ask(s)).confirm();
    expect(sent(s)).toEqual([[whole, second]]);
    expect(await found()).toEqual(Array(2).fill(['去香山的乙']));
  });

  it('她正在回复时点：马上删，等她说完再移出；接着又要求的不会再算上删掉的', async () => {
    const s = await setup(
      [remove({ last: 1 }), say('好'), say('慢慢说'), remove({ last: 1 }), say('好')],
      { env: oneSegment },
    );
    const [first, second] = (await record(s, { text: '甲' }, { text: '乙' })) as [number, number];
    const asking = await ask(s);
    s.api.delaySends(300);
    s.api.push({ chat: group, from: alice, text: 'nori 说点什么' });
    await waitUntil(() => s.model.doStreamCalls.length === 3);
    asking.click('确认');
    await asking.answered();
    expect(sent(s)).toEqual([[second]]);
    expect(await dismissed(s)).toEqual([]);
    // 还没说完，又要求再删一条
    s.api.push({ chat: group, from: alice, text: 'nori 再删一条' });
    await waitUntil(() => s.model.doStreamCalls.length === 5);
    s.api.delaySends(0);
    await s.idle();

    expect(await dismissed(s)).toEqual([second]);
    const again = confirming(s);
    again.click('确认');
    await again.answered(2);
    expect(sent(s)[1]).not.toContain(second);
    expect(first).toBeLessThan(second);
  });

  it('换到备用来源的那次回复里删的：这次回复照旧，说完移出；下一次发给哪一家都没有它', async () => {
    const ready = gate();
    const backup = scripted({ main: [call(['list_tasks', {}]), say('说完了'), say('在')] });
    const { doStream } = backup;
    backup.doStream = async (options) => {
      await ready.promise;
      return doStream.call(backup, options);
    };
    const s = await setup([remove({ last: 1 }), say('好'), refused(401), refused(401)], {
      env: oneSegment,
      backup,
    });
    const ids = await record(s, { from: zhang, text: secret });
    const asking = await ask(s);
    const chatting = chat(s, { text: 'nori 说点什么' });
    await waitUntil(() => s.model.doStreamCalls.length === 3);
    asking.click('确认');
    await asking.answered();
    expect(sent(s)).toEqual([ids]);
    expect(await dismissed(s)).toEqual([]);
    ready.open();
    await chatting;

    // 备用收到的和第一家的一样，多走的一步里也只有一份
    const [first, second] = backup.doStreamCalls;
    expect(first!.prompt).toEqual(s.model.doStreamCalls[2]!.prompt);
    expect(promptText(second).split(secret)).toHaveLength(2);
    expect(await dismissed(s)).toEqual(ids);

    await chat(s, { text: 'nori 在吗' });
    expect([s.model, backup].map((model) => model.doStreamCalls.length)).toEqual([4, 3]);
    for (const model of [s.model, backup]) {
      const prompt = promptText(model.doStreamCalls.at(-1));
      expect(prompt).toContain('说完了');
      expect(prompt).not.toContain(secret);
    }
  });

  it('退出时还没轮到移出的丢掉，不补', async () => {
    const s = await deleting(() => ({ last: 1 }), { after: [say('慢慢说')] });
    await record(s, {});
    const asking = await ask(s);
    s.api.delaySends(300);
    s.api.push({ chat: group, from: alice, text: 'nori 说点什么' });
    await waitUntil(() => s.model.doStreamCalls.length === 3);
    asking.click('确认');
    await asking.answered();
    await s.stop();
    expect(sent(s)).toHaveLength(1);
    expect(await dismissed(s)).toEqual([]);
  });
});

describe('哪些会话有这个工具；有的时候消息带编号', () => {
  const name = 'manage_messages';
  const note = '- id：消息的编号，仅供操作消息的工具使用。';

  it('群、owner 自己的私聊有；别人的私聊没有', async () => {
    const s = await setup([], { env: { LUOLI_TELEGRAM_USERS: '11,22' } });
    const others: TelegramChat = { id: bob.id, type: 'private', first_name: 'Bob' };
    const has = async (message: Push) => {
      await chat(s, { text: 'nori 在吗', ...message });
      const request = s.model.doStreamCalls.at(-1);
      expect(promptText(request)!.includes(note)).toBe(namesOf(request).includes(name));
      return namesOf(request).includes(name);
    };
    expect(await has({})).toBe(true);
    expect(await has({ chat: privateChat })).toBe(true);
    expect(await has({ chat: others, from: bob })).toBe(false);
  });

  it('消息的标签带编号，回复别人的带被回复的编号；她自己的话、事件不带', async () => {
    const s = await deleting(() => ({ last: 1 }), { after: [say('在')] });
    const [first] = (await record(s, {})) as [number];
    const asking = await ask(s);
    asking.click('取消');
    await asking.answered();
    const [last] = (await chat(s, {
      text: 'nori 在吗',
      reply_to_message: { message_id: first, date: 1, chat: group, from: bob, text: '在吗' },
    } as Push)) as [number];
    const { prompt } = s.model.doStreamCalls.at(-1)!;
    const tags = JSON.stringify(prompt.slice(1)).match(/<(message|event)[^>]*>/g)!;
    expect(tags.map((tag) => tag.replaceAll('\\', '').match(/ (reply_)?id="\d+"/g))).toEqual([
      [` id="${first}"`],
      [` id="${asking.ids[0]}"`],
      null,
      [` id="${last}"`, ` reply_id="${first}"`],
    ]);
  });

  it('工具的开关关着时没有编号，请求的开头和没有装这个插件时逐字节相同', async () => {
    const promptOf = async (env: Record<string, string>) => {
      const s = await setup([say('好')], { env });
      const date = Math.floor(Date.now() / 1000);
      s.api.push({ chat: group, from: bob, text: '甲', date });
      await chat(s, { text: 'nori 在吗' });
      return s.model.doStreamCalls[0]!;
    };
    const [on, off, uninstalled] = [
      await promptOf({}),
      await promptOf({ LUOLI_TOOL_MANAGE_MESSAGES: 'off' }),
      await promptOf({ LUOLI_PLUGIN_TELEGRAM: 'off' }),
    ];
    const plain = ({ prompt }: CallOptions) =>
      JSON.stringify(prompt).replace(/time=\\"[^"]*"/g, '');
    expect(plain(off)).toBe(plain(uninstalled));
    expect(plain(on)).not.toBe(plain(off));
    expect(namesOf(off)).toContain('manage_member');
  });

  it('写摘要、整理记忆的请求和回复用同一份 system、标签', async () => {
    const s = await setup([say('好'), say('好')]);
    await chat(s, { text: 'nori 在吗' });
    const compact = '/compact@nori_test_bot';
    s.api.push({
      chat: group,
      from: alice,
      text: compact,
      entities: [{ type: 'bot_command', offset: 0, length: compact.length }],
    });
    await waitUntil(() => s.api.delivered.length === 2);
    await s.idle();
    const [reply, ...summary] = s.model.doStreamCalls;
    expect(summary).toHaveLength(2);
    for (const { prompt } of summary) {
      expect(prompt.slice(0, 2)).toEqual(reply!.prompt.slice(0, 2));
      expect(JSON.stringify(prompt[0])).toContain(note);
      expect(JSON.stringify(prompt[1])).toMatch(/<message id=/);
    }
  });

  it('群里派的 worker 没有', async () => {
    const s = await setup([dispatch({ instructions: '查甲' }), say('好')], {
      env: { LUOLI_WORKER: 'on' },
      workers: { 查甲: [say('甲是乙')] },
    });
    await chat(s, { text: 'nori 查查甲' });
    expect(namesOf(s.model.doStreamCalls.find(isWorker))).not.toContain(name);
  });
});
