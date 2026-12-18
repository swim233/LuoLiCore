import { ApiError } from '../model/api';
import { checkMemory, isEmptyMemory, tidyMemory } from '../model/memory-rules';
import type {
  MemoriesResponse,
  Memory,
  MemoryBackup,
  MemoryClearResponse,
  MemoryDeleteResponse,
  MemoryUndoResponse,
} from '../../server/types';
import { devUi } from './demo-state';

/* 模拟的记忆（开发模式，ADR-0019）：形状和洛璃服务的七个接口一致，规矩也一样：每个会话最多 100 条、每条最多 200 字（按码点数，整理以后的）、
   内容相同的不收、编号是 6 位小写十六进制（不带 #，会话之内不重复，留底里的也算）、撤销的凭据 60 秒内能用一次、恢复有四种不成（留底没了、
   记忆已经不在、编号被占、已满）、留底留 30 天。面板的操作不留底，洛璃的改动（演示面板里的按钮）留底。
   变了以后推 memory 事件（条数），和真的一样。演示面板能让下一次操作出错、让读取失败（devUi）。 */

const LIMITS = {
  perConversation: 100,
  maxChars: 200,
  digestMaxChars: 1000,
  backupDays: 30,
} as const;
const UNDO_MS = 60_000;
const DAY = 864e5;
const LATENCY = 140;
const delay = (ms = LATENCY) => new Promise<void>((res) => setTimeout(res, ms));

/** 已满那句话（和真的服务一样，数照上限） */
const FULL = `此会话的记忆已达上限（${LIMITS.perConversation} 条）`;
const fail = (message: string, status: number, code: string, extra: object = {}) =>
  new ApiError(message, status, undefined, { code, ...extra } as never);

export class MockMemory {
  private mems = new Map<string, Memory[]>();
  private backs = new Map<string, MemoryBackup[]>();
  private tokens = new Map<string, { convId: string; items: Memory[]; at: number }>();
  private backupSeq = 0;
  private refSeq = 0;
  /** 演示：下一次操作出错（用掉就恢复） */
  failNext = false;

  constructor(
    private readonly has: (convId: string) => boolean,
    /** 一个会话的记忆变了：推 memory 事件（条数） */
    private readonly changed: (convId: string, count: number) => void,
  ) {}

  count(convId: string): number {
    return (this.mems.get(convId) ?? []).length;
  }
  list(convId: string): Memory[] {
    return [...(this.mems.get(convId) ?? [])];
  }
  reset() {
    this.mems.clear();
    this.backs.clear();
    this.tokens.clear();
    this.backupSeq = 0;
    this.failNext = false;
  }

  /** 编号：6 位小写十六进制，会话之内不重复（留底里的也算） */
  private newRef(convId: string): string {
    const used = new Set([
      ...(this.mems.get(convId) ?? []).map((m) => m.ref),
      ...(this.backs.get(convId) ?? []).map((b) => b.memory.ref),
    ]);
    for (;;) {
      const ref = ((Math.imul(++this.refSeq + 7, 0x9e3779b1) >>> 8) & 0xffffff)
        .toString(16)
        .padStart(6, '0');
      if (!used.has(ref)) return ref;
    }
  }

  /** 灌种子数据：不推事件、不检查（注意编号要自己写成 6 位十六进制） */
  seed(convId: string, memories: Memory[], backups: Omit<MemoryBackup, 'id'>[] = []) {
    this.mems.set(convId, memories);
    this.backs.set(
      convId,
      backups.map((b) => ({ ...b, id: ++this.backupSeq })),
    );
  }

  /* ---------- 洛璃的改动（演示面板的按钮）：留底 ---------- */
  assistantAdd(convId: string, content: string): Memory | null {
    const list = this.mems.get(convId) ?? [];
    const text = tidyMemory(content);
    if (!this.has(convId) || list.length >= LIMITS.perConversation) return null;
    if (list.some((m) => m.content === text)) return null;
    const now = new Date().toISOString();
    const memory: Memory = {
      ref: this.newRef(convId),
      content: text,
      createdAt: now,
      updatedAt: now,
      createdBy: 'assistant',
      updatedBy: 'assistant',
    };
    this.mems.set(convId, [...list, memory]);
    this.changed(convId, list.length + 1);
    return memory;
  }
  /** 洛璃删一条（不给编号删最后一条），留底 */
  assistantDelete(convId: string, ref?: string): Memory | null {
    const list = this.mems.get(convId) ?? [];
    const target = ref ? list.find((m) => m.ref === ref) : list.at(-1);
    if (!target) return null;
    this.mems.set(
      convId,
      list.filter((m) => m !== target),
    );
    this.pushBackup(convId, 'delete', target);
    this.changed(convId, list.length - 1);
    return target;
  }
  /** 洛璃更新一条（不给编号更新第一条），留底 */
  assistantUpdate(convId: string, content: string, ref?: string): Memory | null {
    const list = this.mems.get(convId) ?? [];
    const target = ref ? list.find((m) => m.ref === ref) : list[0];
    if (!target) return null;
    const text = tidyMemory(content);
    if (list.some((m) => m !== target && m.content === text)) return null;
    const updated: Memory = {
      ...target,
      content: text,
      updatedAt: new Date().toISOString(),
      updatedBy: 'assistant',
    };
    this.mems.set(
      convId,
      list.map((m) => (m === target ? updated : m)),
    );
    this.pushBackup(convId, 'update', target);
    this.changed(convId, list.length);
    return updated;
  }
  /** 一直加到满 100 条 */
  fill(convId: string) {
    const list = [...(this.mems.get(convId) ?? [])];
    const now = Date.now();
    let i = 0;
    while (list.length < LIMITS.perConversation) {
      const at = new Date(now - (LIMITS.perConversation - list.length) * 60_000).toISOString();
      list.push({
        ref: this.newRef(convId),
        content: `演示用的第 ${++i} 条记忆，用来看满了以后的样子。`,
        createdAt: at,
        updatedAt: at,
        createdBy: 'assistant',
        updatedBy: 'assistant',
      });
      this.mems.set(convId, list);
    }
    this.mems.set(convId, list);
    this.changed(convId, list.length);
  }
  private pushBackup(convId: string, kind: MemoryBackup['kind'], memory: Memory) {
    const backups = this.backs.get(convId) ?? [];
    this.backs.set(convId, [
      {
        id: ++this.backupSeq,
        kind,
        changedAt: new Date().toISOString(),
        changedBy: 'assistant',
        memory,
      },
      ...backups,
    ]);
  }

  /* ---------- 接口 ---------- */
  /** 每个接口开头都过一遍：延迟、演示要出的错、没有这个会话 */
  private async enter(convId: string, read = false) {
    await delay();
    if (read && devUi.get().memoryRead === 'fail') throw new ApiError('请求失败（HTTP 500）', 500);
    if (!read && this.failNext) {
      this.failNext = false;
      throw new ApiError('请求失败（HTTP 500）', 500);
    }
    if (!this.has(convId)) throw fail('没有这个会话', 404, 'no-conversation');
  }

  async memories(convId: string): Promise<MemoriesResponse> {
    await this.enter(convId, true);
    const since = Date.now() - LIMITS.backupDays * DAY;
    const backups = (this.backs.get(convId) ?? [])
      .filter((b) => Date.parse(b.changedAt) >= since)
      .sort((a, b) => b.id - a.id);
    return { memories: this.list(convId), backups, limits: { ...LIMITS } };
  }

  /** 整理、查空和长度（和核心服务的 tidyContent 同一套） */
  private tidy(text: string): string {
    if (isEmptyMemory(text)) throw fail('记忆内容不能为空', 400, 'empty');
    const bad = checkMemory(text, LIMITS.maxChars);
    if (bad?.code === 'too-long')
      throw fail(`记忆内容超过 ${LIMITS.maxChars} 字（当前 ${bad.chars} 字）`, 400, 'too-long', {
        chars: bad.chars,
      });
    return tidyMemory(text);
  }

  async add(convId: string, text: string): Promise<{ memory: Memory }> {
    await this.enter(convId);
    const content = this.tidy(text);
    const list = this.mems.get(convId) ?? [];
    const same = list.find((m) => m.content === content);
    if (same) throw fail('已有内容相同的记忆', 409, 'duplicate', { ref: same.ref });
    if (list.length >= LIMITS.perConversation) throw fail(FULL, 409, 'full');
    const now = new Date().toISOString();
    const memory: Memory = {
      ref: this.newRef(convId),
      content,
      createdAt: now,
      updatedAt: now,
      createdBy: 'panel',
      updatedBy: 'panel',
    };
    this.mems.set(convId, [...list, memory]);
    this.changed(convId, list.length + 1);
    return { memory };
  }

  async update(convId: string, ref: string, text: string): Promise<{ memory: Memory }> {
    await this.enter(convId);
    const content = this.tidy(text);
    const list = this.mems.get(convId) ?? [];
    const target = list.find((m) => m.ref === ref.toLowerCase());
    if (!target) throw fail('没有这一条记忆', 404, 'missing');
    const same = list.find((m) => m !== target && m.content === content);
    if (same) throw fail('已有内容相同的记忆', 409, 'duplicate', { ref: same.ref });
    const memory: Memory = {
      ...target,
      content,
      updatedAt: new Date().toISOString(),
      updatedBy: 'panel',
    };
    this.mems.set(
      convId,
      list.map((m) => (m === target ? memory : m)),
    );
    this.changed(convId, list.length);
    return { memory };
  }

  private issue(convId: string, items: Memory[]): string {
    const token = `undo-${++this.refSeq}-${Math.random().toString(36).slice(2, 8)}`;
    this.tokens.set(token, { convId, items, at: Date.now() });
    return token;
  }

  async delete(convId: string, ref: string): Promise<MemoryDeleteResponse> {
    await this.enter(convId);
    const list = this.mems.get(convId) ?? [];
    const target = list.find((m) => m.ref === ref.toLowerCase());
    if (!target) throw fail('没有这一条记忆', 404, 'missing');
    this.mems.set(
      convId,
      list.filter((m) => m !== target),
    );
    this.changed(convId, list.length - 1);
    return { deleted: target, undo: this.issue(convId, [target]) };
  }

  async clear(convId: string): Promise<MemoryClearResponse> {
    await this.enter(convId);
    const list = this.mems.get(convId) ?? [];
    this.mems.set(convId, []);
    if (list.length) this.changed(convId, 0);
    return list.length ? { deleted: list, undo: this.issue(convId, list) } : { deleted: [] };
  }

  async undo(convId: string, token: string): Promise<MemoryUndoResponse> {
    await this.enter(convId);
    const t = this.tokens.get(token);
    if (!t || t.convId !== convId || Date.now() - t.at > UNDO_MS)
      throw fail('已无法撤销', 409, 'undo-expired');
    // 和真的服务一样：先查会不会超过上限、再查编号被占；不成时凭据不作废，成了才作废
    const list = this.mems.get(convId) ?? [];
    if (list.length + t.items.length > LIMITS.perConversation) throw fail(FULL, 409, 'full');
    if (t.items.some((m) => list.some((x) => x.ref === m.ref)))
      throw fail('编号已被占用，无法撤销', 409, 'ref-taken');
    this.tokens.delete(token);
    const merged = [...list, ...t.items].sort(
      (a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt),
    );
    this.mems.set(convId, merged);
    this.changed(convId, merged.length);
    return { memories: t.items };
  }

  async restore(convId: string, backupId: number): Promise<{ memory: Memory }> {
    await this.enter(convId);
    const since = Date.now() - LIMITS.backupDays * DAY;
    const backups = this.backs.get(convId) ?? [];
    const backup = backups.find((b) => b.id === backupId && Date.parse(b.changedAt) >= since);
    if (!backup) throw fail('此改动记录已不存在', 404, 'backup-missing');
    const list = this.mems.get(convId) ?? [];
    // 和真的服务一样的先后：删除的留底先查已满，再查编号被占；更新的留底那条记忆不在了不成
    if (backup.kind === 'delete' && list.length >= LIMITS.perConversation)
      throw fail(FULL, 409, 'full');
    let memory: Memory;
    if (backup.kind === 'update') {
      const target = list.find((m) => m.ref === backup.memory.ref);
      if (!target) throw fail('此记忆已被删除，无法恢复', 409, 'memory-missing');
      // 内容、改动的时间、谁最后改的都换回留底里的（小字回到原来的样子，看不出面板恢复过）
      memory = {
        ...target,
        content: backup.memory.content,
        updatedAt: backup.memory.updatedAt,
        updatedBy: backup.memory.updatedBy,
      };
      this.mems.set(
        convId,
        list.map((m) => (m === target ? memory : m)),
      );
    } else {
      if (list.some((m) => m.ref === backup.memory.ref))
        throw fail('编号已被占用，无法恢复', 409, 'ref-taken');
      memory = backup.memory;
      this.mems.set(
        convId,
        [...list, memory].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt)),
      );
    }
    this.backs.set(
      convId,
      backups.filter((b) => b !== backup),
    );
    this.changed(convId, this.count(convId));
    return { memory };
  }
}

/* ---------- 种子数据 ---------- */

const MIN = 60e3;
const HOUR = 60 * MIN;
const D = 24 * HOUR;
/** 几天前的几点几分（本机时间） */
const ago = (days: number, hh: number, mm: number): string => {
  const d = new Date(Date.now() - days * D);
  d.setHours(hh, mm, 0, 0);
  return d.toISOString();
};
const iso = (ms: number) => new Date(ms).toISOString();

type Row = [
  ref: string,
  content: string,
  by: Memory['createdBy'],
  at: string,
  upd?: { by: Memory['createdBy']; at: string },
];
const mem = ([ref, content, by, at, upd]: Row): Memory => ({
  ref,
  content,
  createdAt: at,
  updatedAt: upd?.at ?? at,
  createdBy: by,
  updatedBy: upd?.by ?? by,
});

/**
 * 灌种子数据：「读书会」群 14 条（两条接近 200 字，两条是面板写的，两条改过；
 * 整理写的两条、整理改的两条，其中一条是整理写又整理改的）、另有 7 条留底（三条删除、四条更新，
 * 其中一条更新的留底对应的记忆已经不在了；三条是整理改的：一删两更）；与小雨的私聊 3 条；别的会话没有。
 * 编号和内容对着模拟数据里读书会时间线里洛璃的记忆工具调用（新增 #3e1a9c、删除 #7b20f4 和 #c91d05）
 */
export function seedMemories(mock: MockMemory, has: (id: string) => boolean) {
  const now = Date.now();
  if (has('c-book')) {
    const upd = iso(now - 17 * MIN);
    // 几天前凌晨空闲切段时的一次整理（ADR-0026）：改了两条、删了一条
    const curated = ago(4, 3, 30);
    mock.seed(
      'c-book',
      [
        [
          '5c0e21',
          '书虫是群主，每月的书目由她来定；大家想推荐新书，先发给她，不要直接在群里发起投票。',
          'assistant',
          ago(26, 21, 14),
        ],
        [
          '9d3f47',
          '小雨不吃辣，聚餐订餐时提醒她；她也不喝咖啡，咖啡馆聚会时她会点茶。',
          'assistant',
          ago(24, 12, 40),
        ],
        [
          'a3f9c2',
          '阿澈在外地出差较多，工作日白天通常不回消息，晚上 9 点以后比较活跃；他错过的讨论，等他上线后简单补一句就行。',
          'assistant',
          ago(22, 22, 5),
          { by: 'panel', at: ago(9, 9, 10) },
        ],
        [
          '1b84e6',
          '群里默认用中文交流，讨论英文原著时可以夹英文原文，但不用特意逐句翻译。',
          'curate',
          ago(21, 3, 40),
        ],
        [
          'c27a50',
          '每周日晚上 8 点是读书会的线上讨论，7 点 50 分提醒大家上线。',
          'assistant',
          ago(20, 19, 2),
        ],
        [
          'e90b13',
          '读书会有剧透规则：讨论到有人还没读完的书时，凡是涉及结局、人物生死、关键转折、凶手身份的内容，发言的开头必须先写「剧透」两个字，让没读完的人可以直接跳过。书虫说这是群里最重要的规矩，不分新人老人，洛璃自己发言时也要遵守；如果被人提醒漏了标注，要马上道歉并补上，不要辩解，也不要重复已经说出口的内容。新来的人可能不知道这条规矩，第一次遇到时友好地提醒一下就行，不用当众点名，也不用把规矩全文再贴一遍。',
          'assistant',
          ago(18, 21, 48),
        ],
        [
          '48d6b7',
          '每周五晚上是群里的桌游时间，七点半开始，大家在线上开一局，这个时段不聊读书的话题。',
          'assistant',
          ago(15, 20, 17),
          { by: 'assistant', at: upd },
        ],
        [
          '7f15ca',
          '对洛璃的长期要求：回复尽量简短，一般不超过三句话，除非有人明确要求展开。',
          'assistant',
          ago(14, 23, 9),
        ],
        [
          'b2c9d4',
          '不在群里主动评论政治话题；有人问起时只讲事实、不站队。',
          'curate',
          ago(12, 3, 15),
          { by: 'curate', at: curated },
        ],
        [
          '06ea38',
          '推荐书时先用一句话说明为什么适合群里正在读的这一本，再给书名，一次最多推荐三本。',
          'assistant',
          ago(10, 22, 26),
          { by: 'curate', at: curated },
        ],
        ['d8a371', '默认按上海的天气回答，除非对方明确说了别的城市。', 'panel', ago(7, 10, 3)],
        [
          '2fb09e',
          '书虫的生日是 3 月 14 日，当天要在群里提醒大家一起祝福，不要提前一天或晚一天；去年大家合寄了一张明信片，她很喜欢，今年她说想办一次线上聚会，具体时间还没定。如果有人提起这件事，可以帮忙把大家的空闲时间收集起来，整理成一张简单的表格，再发在群里请书虫确认，不用一个个私聊去问；订餐、订场地的事交给小明负责，洛璃只负责提醒和记录大家的决定。',
          'assistant',
          ago(5, 21, 55),
        ],
        [
          'f60c85',
          '群里不接受匿名的投票链接，遇到请直接忽略，也不要替大家点开。',
          'panel',
          ago(3, 9, 41),
        ],
        [
          '3e1a9c',
          '读书会下次线下聚会定在周六下午 3 点，老地方咖啡馆',
          'assistant',
          iso(now - 3 * HOUR + 2 * MIN),
        ],
      ].map((r) => mem(r as Row)),
      [
        {
          kind: 'update',
          changedAt: curated,
          changedBy: 'curate',
          memory: mem(['b2c9d4', '不在群里评论政治话题。', 'curate', ago(12, 3, 15)]),
        },
        {
          kind: 'update',
          changedAt: curated,
          changedBy: 'curate',
          memory: mem([
            '06ea38',
            '推荐书时先给书名，一次最多推荐五本。',
            'assistant',
            ago(10, 22, 26),
          ]),
        },
        {
          kind: 'delete',
          changedAt: curated,
          changedBy: 'curate',
          memory: mem([
            '3a7d58',
            '阿澈的快递寄到公司，收件人写他的全名。',
            'assistant',
            ago(23, 20, 9),
          ]),
        },
        {
          kind: 'update',
          changedAt: ago(2, 20, 12),
          changedBy: 'assistant',
          memory: mem([
            'e4ab12',
            '小红下周出差，周末的聚会她可能来不了。',
            'assistant',
            ago(12, 20, 5),
          ]),
        },
        {
          kind: 'update',
          changedAt: upd,
          changedBy: 'assistant',
          memory: mem([
            '48d6b7',
            '每周六晚上是群里的桌游时间，七点半开始，大家在线上开一局，这个时段不聊读书的话题。',
            'assistant',
            ago(15, 20, 17),
          ]),
        },
        {
          kind: 'delete',
          changedAt: iso(now - 114 * MIN),
          changedBy: 'assistant',
          memory: mem(['7b20f4', '读书会每周日晚上 9 点线上讨论', 'assistant', ago(19, 21, 3)]),
        },
        {
          kind: 'delete',
          changedAt: iso(now - 114 * MIN),
          changedBy: 'assistant',
          memory: mem(['c91d05', '书单放在共享文档里', 'assistant', ago(11, 22, 40)]),
        },
      ],
    );
  }
  if (has('c-dm')) {
    mock.seed('c-dm', [
      mem([
        '41e07b',
        '小雨希望被叫「小雨」，不用加「同学」或「姐姐」。',
        'assistant',
        ago(30, 22, 37),
      ]),
      mem(['8c5d29', '她睡得晚，周末早上 10 点前不要提醒她任何事。', 'assistant', ago(16, 23, 12)]),
      mem([
        'ad03f6',
        '她在备考，聊到学习压力时先听她说，不要急着给建议。',
        'assistant',
        ago(6, 22, 58),
      ]),
    ]);
  }
}

/** 演示面板里「洛璃新增一条」轮流用的内容 */
export const DEMO_ADDS = [
  '小雨周三晚上有课，那天不要约她。',
  '阿澈喜欢科幻，推荐书时优先给他科幻类。',
  '群里的聚会费用采用 AA，小明负责收款。',
  '书虫不喜欢在群里被 @，有事直接发消息就行。',
  '下个月的书目暂定为《三体》。',
];
