import { ApiError } from '../model/api';
import { checkMemory, isEmptyMemory, tidyMemory } from '../model/memory-rules';
import type {
  MemoriesResponse,
  Memory,
  MemoryBackup,
  MemoryClearResponse,
  MemoryDeleteResponse,
  MemoryMergeEndEvent,
  MemoryMergeResult,
  MemoryMergeStartEvent,
  MemoryMergeStartResponse,
  MemoryUndoResponse,
} from '../../server/types';
import { devUi } from './demo-state';

/* 模拟的记忆（开发模式，ADR-0019）：形状和洛璃服务的八个接口一致，规矩也一样：每个会话最多 100 条（不算往事）、每条最多 200 字（按码点数，整理以后的）、
   内容相同的不收、编号是 6 位小写十六进制（不带 #，会话之内不重复，留底里的也算）、撤销的凭据 60 秒内能用一次、恢复有四种不成（留底没了、
   记忆已经不在、编号被占、已满）、留底留 30 天。面板的操作不留底，洛璃的改动（演示面板里的按钮）留底。
   往事：每个会话至多一条，单独放，不算在条数、查重里，最多 1500 字；修改、删除、清空、撤销、恢复都认它（用它的编号）。
   立即合并：马上回「已开始」并推 merge_start，等几秒后推 merge_end（真的要请求一次模型）；期间这个会话「正在合并」（列出记忆时带着，再点回 409）。
   结果由演示面板里的开关定（真合并、无需合并、正在合并、失败、很慢）；真合并照种子数据里写好的计划
   （哪几条是整条的事件、哪几条带着事件片段）把事件并入往事、删掉或改短那几条，留底，谁动的是「合并」；没有可动的就不等，随即推开始、结束。
   演示面板里还能触发一次「定时合并」（推的事件里 by 是 schedule，不经面板的按钮，面板上只看到按钮变化、不出提示条）。
   变了以后推 memory 事件（条数，不含往事），和真的一样。演示面板能让下一次操作出错、让读取失败（devUi）。 */

const LIMITS = {
  perConversation: 100,
  maxChars: 200,
  digestMaxChars: 1500,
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

/**
 * 一个会话里「合并」能动的（种子数据里写好的），编号 → 怎么动：keep 是删去事件片段以后的内容（更新这一条），没有 keep 是整条
 * 都是事件（删掉这一条）；line 是并入往事的一句（没有 line 时这一条不往往事里写，往事可能没变）
 */
export type MergePlan = Record<string, { line?: string; keep?: string }>;

/** 合并只动新增日期早于这么多天前的（和真的一样，14 天） */
const MERGE_DAYS = 14;
/** 立即合并要等多久（毫秒）：真的要请求一次模型，演示里等几秒，好看到「合并中…」 */
const MERGE_MS = 3000;
const MERGE_SLOW_MS = 20_000;

export class MockMemory {
  private mems = new Map<string, Memory[]>();
  private digests = new Map<string, Memory>();
  private plans = new Map<string, MergePlan>();
  /** 正在合并的会话（同一个会话同时只有一次） */
  private merging = new Set<string>();
  /** 合并做完的计时（整批换数据时丢掉） */
  private timers = new Set<ReturnType<typeof setTimeout>>();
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
    /** 合并开始、结束：推 merge_start、merge_end 事件 */
    private readonly events: {
      start(ev: MemoryMergeStartEvent): void;
      end(ev: MemoryMergeEndEvent): void;
    },
  ) {}

  count(convId: string): number {
    return (this.mems.get(convId) ?? []).length;
  }
  list(convId: string): Memory[] {
    return [...(this.mems.get(convId) ?? [])];
  }
  reset() {
    this.mems.clear();
    this.digests.clear();
    this.plans.clear();
    this.merging.clear();
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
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

  /** 灌种子数据：不推事件、不检查（注意编号要自己写成 6 位十六进制）；digest 是往事，plan 是合并时要动的 */
  seed(
    convId: string,
    memories: Memory[],
    backups: Omit<MemoryBackup, 'id'>[] = [],
    extra: { digest?: Memory; plan?: MergePlan } = {},
  ) {
    this.mems.set(convId, memories);
    if (extra.digest) this.digests.set(convId, extra.digest);
    if (extra.plan) this.plans.set(convId, extra.plan);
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
  /* ---------- 合并 ---------- */
  /** 合并能动的那几条：计划里有、新增日期早于 14 天前、动了以后内容会变的 */
  private hitsOf(convId: string): Memory[] {
    const plan = this.plans.get(convId);
    if (!plan) return [];
    const cutoff = Date.now() - MERGE_DAYS * DAY;
    return (this.mems.get(convId) ?? []).filter(
      (m) =>
        plan[m.ref] !== undefined &&
        Date.parse(m.createdAt) < cutoff &&
        plan[m.ref]!.keep !== m.content,
    );
  }
  /**
   * 照种子里写好的计划合并一次（只动新增日期早于 14 天前的），都没有可动的返回 null。动了的留底（谁动的是合并）；
   * 往事有新的一句就并进去（没有往事就新增一条，超过 1500 字时从最早的削起）；推 memory 事件
   */
  private mergeNow(convId: string): { digest: boolean; updated: number; deleted: number } | null {
    const plan = this.plans.get(convId);
    const list = this.mems.get(convId) ?? [];
    const hits = this.hitsOf(convId);
    if (!plan || !hits.length) return null;
    const now = new Date().toISOString();
    const before = this.digests.get(convId);
    const lines = hits.flatMap((m) => (plan[m.ref]!.line ? [plan[m.ref]!.line!] : []));
    for (const m of hits)
      this.pushBackup(convId, plan[m.ref]!.keep === undefined ? 'delete' : 'update', m, 'merge');
    let digest = false;
    if (lines.length) {
      const content = [...[before?.content, ...lines].filter(Boolean).join(' ')]
        .slice(-LIMITS.digestMaxChars)
        .join('');
      if (before) this.pushBackup(convId, 'update', before, 'merge');
      this.digests.set(
        convId,
        before
          ? { ...before, content, updatedAt: now, updatedBy: 'merge' }
          : {
              ref: this.newRef(convId),
              content,
              createdAt: now,
              updatedAt: now,
              createdBy: 'merge',
              updatedBy: 'merge',
              digest: true,
            },
      );
      digest = true;
    }
    const next = list.flatMap((m): Memory[] => {
      if (!hits.includes(m)) return [m];
      const keep = plan[m.ref]!.keep;
      return keep === undefined
        ? []
        : [{ ...m, content: keep, updatedAt: now, updatedBy: 'merge' }];
    });
    this.mems.set(convId, next);
    this.changed(convId, next.length);
    return {
      digest,
      updated: hits.filter((m) => plan[m.ref]!.keep !== undefined).length,
      deleted: hits.filter((m) => plan[m.ref]!.keep === undefined).length,
    };
  }

  /**
   * 立即合并（POST …/memories/merge）：马上回 202「已开始」，随即推 merge_start，等几秒后推 merge_end；期间这个会话「正在合并」
   * （再点、演示面板里点都回 409 merging）。结果由演示面板的开关定：真合并（没有可合并的就不等，随即推开始、结束，结果是无需合并）、
   * 无需合并、正在合并（让一次定时的合并在跑、马上回 409）、失败（等完推失败）、很慢（20 秒）
   */
  async merge(convId: string): Promise<MemoryMergeStartResponse> {
    await this.enter(convId);
    const mode = devUi.get().memoryMerge;
    // 「正在合并」档：让一次定时的合并在跑，这一次回 409；它做完时同样推 merge_end，按钮恢复
    if (mode === 'busy' && !this.merging.has(convId)) this.beginMerge(convId, 'schedule', 'real');
    if (mode === 'busy' || this.merging.has(convId)) throw fail('正在合并，请稍后', 409, 'merging');
    this.beginMerge(convId, 'panel', mode);
    return { result: 'started' };
  }

  /** 演示：每天定时的那次合并（不经面板，事件里 by 是 schedule）；这个会话已在合并时不做，返回开始了没有 */
  scheduleMerge(convId: string): boolean {
    if (!this.has(convId) || this.merging.has(convId)) return false;
    const mode = devUi.get().memoryMerge;
    this.beginMerge(convId, 'schedule', mode === 'busy' ? 'real' : mode);
    return true;
  }

  private beginMerge(
    convId: string,
    by: MemoryMergeStartEvent['by'],
    mode: ReturnType<typeof devUi.get>['memoryMerge'],
  ) {
    this.merging.add(convId);
    this.events.start({ conversationId: convId, by });
    const finish = () => {
      let result: MemoryMergeResult;
      if (mode === 'fail') result = { result: 'failed', reason: 'error' };
      else if (mode === 'nothing') result = { result: 'nothing', reason: 'declined' };
      else {
        const done = this.mergeNow(convId);
        result = done
          ? { result: 'merged', ...done }
          : { result: 'nothing', reason: 'no-candidates' };
      }
      // 先放开这个会话再推结束：收到结束马上再点不会撞上「正在合并」
      this.merging.delete(convId);
      this.events.end({ conversationId: convId, by, ...result });
    };
    if (mode === 'real' && !this.hitsOf(convId).length) return finish();
    const timer = setTimeout(
      () => {
        this.timers.delete(timer);
        finish();
      },
      mode === 'slow' ? MERGE_SLOW_MS : MERGE_MS,
    );
    this.timers.add(timer);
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
  private pushBackup(
    convId: string,
    kind: MemoryBackup['kind'],
    memory: Memory,
    by: MemoryBackup['changedBy'] = 'assistant',
  ) {
    const backups = this.backs.get(convId) ?? [];
    this.backs.set(convId, [
      {
        id: ++this.backupSeq,
        kind,
        changedAt: new Date().toISOString(),
        changedBy: by,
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
    const digest = this.digests.get(convId);
    return {
      memories: this.list(convId),
      ...(digest ? { digest } : {}),
      ...(this.merging.has(convId) ? { merging: true as const } : {}),
      backups,
      limits: { ...LIMITS },
    };
  }

  /** 整理、查空和长度（和核心服务的 tidyContent 同一套；往事的上限是 1500 字） */
  private tidy(text: string, max: number = LIMITS.maxChars): string {
    if (isEmptyMemory(text)) throw fail('记忆内容不能为空', 400, 'empty');
    const bad = checkMemory(text, max);
    if (bad?.code === 'too-long')
      throw fail(`记忆内容超过 ${max} 字（当前 ${bad.chars} 字）`, 400, 'too-long', {
        chars: bad.chars,
      });
    return tidyMemory(text);
  }

  /** 这个编号是往事的（大小写都认） */
  private digestOf(convId: string, ref: string): Memory | undefined {
    const d = this.digests.get(convId);
    return d && d.ref === ref.toLowerCase() ? d : undefined;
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
    const digest = this.digestOf(convId, ref);
    if (digest) {
      // 往事：上限 1500 字，不查内容相同
      const memory: Memory = {
        ...digest,
        content: this.tidy(text, LIMITS.digestMaxChars),
        updatedAt: new Date().toISOString(),
        updatedBy: 'panel',
      };
      this.digests.set(convId, memory);
      this.changed(convId, this.count(convId));
      return { memory };
    }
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
    const digest = this.digestOf(convId, ref);
    if (digest) {
      this.digests.delete(convId);
      this.changed(convId, this.count(convId));
      return { deleted: digest, undo: this.issue(convId, [digest]) };
    }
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

  /** 清空连往事一起清：被删的全部里往事在最后 */
  async clear(convId: string): Promise<MemoryClearResponse> {
    await this.enter(convId);
    const digest = this.digests.get(convId);
    const all = [...(this.mems.get(convId) ?? []), ...(digest ? [digest] : [])];
    this.mems.set(convId, []);
    this.digests.delete(convId);
    if (all.length) this.changed(convId, 0);
    return all.length ? { deleted: all, undo: this.issue(convId, all) } : { deleted: [] };
  }

  async undo(convId: string, token: string): Promise<MemoryUndoResponse> {
    await this.enter(convId);
    const t = this.tokens.get(token);
    if (!t || t.convId !== convId || Date.now() - t.at > UNDO_MS)
      throw fail('已无法撤销', 409, 'undo-expired');
    // 和真的服务一样：先查会不会超过上限、再查编号被占；不成时凭据不作废，成了才作废
    const list = this.mems.get(convId) ?? [];
    const back = t.items.find((m) => m.digest);
    const rest = t.items.filter((m) => !m.digest);
    // 往事不算在 100 条里；要放回往事时已经有了另一条往事，也算编号已被占用
    if (list.length + rest.length > LIMITS.perConversation) throw fail(FULL, 409, 'full');
    if (rest.some((m) => list.some((x) => x.ref === m.ref)) || (back && this.digests.has(convId)))
      throw fail('编号已被占用，无法撤销', 409, 'ref-taken');
    this.tokens.delete(token);
    const merged = [...list, ...rest].sort(
      (a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt),
    );
    this.mems.set(convId, merged);
    if (back) this.digests.set(convId, back);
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
    let memory: Memory;
    if (backup.memory.digest) {
      // 往事的留底：更新的把内容放回往事（往事已经不在了不成）；删除的放回往事（已经有了另一条往事不成）。不算在 100 条里
      const now = this.digests.get(convId);
      if (backup.kind === 'update') {
        if (!now) throw fail('此记忆已被删除，无法恢复', 409, 'memory-missing');
        memory = {
          ...now,
          content: backup.memory.content,
          updatedAt: backup.memory.updatedAt,
          updatedBy: backup.memory.updatedBy,
        };
      } else {
        if (now) throw fail('编号已被占用，无法恢复', 409, 'ref-taken');
        memory = backup.memory;
      }
      this.digests.set(convId, memory);
      this.backs.set(
        convId,
        backups.filter((b) => b !== backup),
      );
      this.changed(convId, this.count(convId));
      return { memory };
    }
    // 和真的服务一样的先后：删除的留底先查已满，再查编号被占；更新的留底那条记忆不在了不成
    if (backup.kind === 'delete' && list.length >= LIMITS.perConversation)
      throw fail(FULL, 409, 'full');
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
 * 灌种子数据：「读书会」群 17 条（两条接近 200 字，两条是面板写的，三条改过；
 * 整理写的两条、整理改的两条，其中一条是整理写又整理改的；合并改的一条）、一条往事（合并写的、合并又改过一次）、
 * 另有 10 条留底（四条删除、六条更新，其中一条更新的留底对应的记忆已经不在了；三条是整理改的：一删两更；
 * 三条是合并改的：往事的旧版、删掉的一条事件、改短的一条）；三条整条是事件或带着事件片段的（立即合并时并入往事）；
 * 与小雨的私聊 3 条（没有往事、没有合并过：和以前一模一样）；「星空观测站」只有往事、没有普通的记忆；
 * 「周末打球」两条，其中一条带着事件片段、合并时只改短这一条（往事不变）；别的会话没有。
 * 编号和内容对着模拟数据里读书会时间线里洛璃的记忆工具调用（新增 #3e1a9c、删除 #7b20f4 和 #c91d05）
 */
export function seedMemories(mock: MockMemory, has: (id: string) => boolean) {
  const now = Date.now();
  if (has('c-book')) {
    const upd = iso(now - 17 * MIN);
    // 几天前凌晨空闲切段时的一次整理（ADR-0026）：改了两条、删了一条
    const curated = ago(4, 3, 30);
    // 昨天凌晨 4 点的一次合并：往事重写了一次、一条事件删掉、一条带着事件片段的改短了
    const mergedAt = ago(1, 4, 0);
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
          { by: 'merge', at: mergedAt },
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
          'd2e6a9',
          '小明负责订餐订场地。11 月的聚会他垫了 200 元，说下次一起结算。',
          'assistant',
          ago(19, 20, 30),
        ],
        [
          'e90b13',
          '读书会有剧透规则：讨论到有人还没读完的书时，凡是涉及结局、人物生死、关键转折、凶手身份的内容，发言的开头必须先写「剧透」两个字，让没读完的人可以直接跳过。书虫说这是群里最重要的规矩，不分新人老人，洛璃自己发言时也要遵守；如果被人提醒漏了标注，要马上道歉并补上，不要辩解，也不要重复已经说出口的内容。新来的人可能不知道这条规矩，第一次遇到时友好地提醒一下就行，不用当众点名，也不用把规矩全文再贴一遍。',
          'assistant',
          ago(18, 21, 48),
        ],
        [
          'e5a1d0',
          '12 月第一个周六的线下聚会改到了下午 4 点，地点换成学校对面的书店二楼，阿澈说会提前到。',
          'assistant',
          ago(17, 19, 45),
        ],
        [
          'b8c3f7',
          '小红借走了书虫的《沙丘》第二册，说好两周内还；书虫把借书的事记在了群公告里。',
          'assistant',
          ago(16, 22, 10),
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
        // 合并改的：往事的旧版、删掉的一条事件、删去事件片段的一条
        {
          kind: 'update',
          changedAt: mergedAt,
          changedBy: 'merge',
          memory: {
            ...mem([
              '6d1e4c',
              '11 月上旬：读书会第一次线下聚会在老地方咖啡馆，聊了《挪威的森林》前半部分，小雨迟到，阿澈没来。11 月中旬：群里试过一次读书打卡，坚持了三天不了了之；书虫提议改成每周日晚线上讨论，大家同意。',
              'merge',
              ago(9, 4, 0),
            ]),
            digest: true,
          },
        },
        {
          kind: 'delete',
          changedAt: mergedAt,
          changedBy: 'merge',
          memory: mem([
            '1f6a02',
            '读书会 11 月 20 日的线上讨论改到了周六晚上，书虫说那天她要加班。',
            'assistant',
            ago(22, 13, 26),
          ]),
        },
        {
          kind: 'update',
          changedAt: mergedAt,
          changedBy: 'merge',
          memory: mem([
            '9d3f47',
            '小雨不吃辣，聚餐订餐时提醒她；她也不喝咖啡，咖啡馆聚会时她会点茶。11 月 22 日的聚餐她点了清汤锅。',
            'assistant',
            ago(24, 12, 40),
          ]),
        },
      ],
      {
        // 往事：九天前凌晨第一次合并写的，昨天凌晨又合并了一次（并进了十一月下旬的事）
        digest: {
          ...mem([
            '6d1e4c',
            '11 月上旬：读书会第一次线下聚会在老地方咖啡馆，聊了《挪威的森林》前半部分，小雨迟到，阿澈没来。11 月中旬：群里试过一次读书打卡，坚持了三天不了了之；书虫提议改成每周日晚线上讨论，大家同意。11 月下旬：线上讨论《沙丘》第一部，阿澈补了一段英文原文的赏析，讨论到很晚；读书会的线上讨论曾因书虫加班改到周六晚上。',
            'merge',
            ago(9, 4, 0),
            { by: 'merge', at: mergedAt },
          ]),
          digest: true,
        },
        // 立即合并时：两条整条是事件（删掉、并入往事），一条带着事件片段（改短、也并入往事）
        plan: {
          e5a1d0: { line: '12 月初的线下聚会改到书店二楼，下午 4 点开始，阿澈提前到场。' },
          b8c3f7: { line: '小红借走《沙丘》第二册，约定两周内归还。' },
          d2e6a9: {
            line: '小明垫付了一次聚会的 200 元，约定下次一起结算。',
            keep: '小明负责订餐订场地。',
          },
        },
      },
    );
  }
  if (has('c-star')) {
    // 只有往事、没有普通的记忆：条数是 0，「清空」仍能点
    mock.seed('c-star', [], [], {
      digest: {
        ...mem([
          'a90c5e',
          '10 月：站里组织了两次观测活动，一次看猎户座流星雨，一次带新人认星座；小林借走了望远镜的三脚架，约定月底归还。',
          'merge',
          ago(6, 4, 0),
        ]),
        digest: true,
      },
    });
  }
  if (has('c-ball')) {
    // 两条，其中一条带着事件片段：立即合并时只改短这一条，往事不变（提示条写「已合并：更新 1 条」）
    mock.seed(
      'c-ball',
      [
        mem([
          '2b7d90',
          '周末打球固定在周六上午 9 点，场地是体育馆三号场。',
          'assistant',
          ago(40, 10, 2),
        ]),
        mem([
          '4c1a68',
          '阿杰喜欢打后卫，膝盖不好，不要让他连打三场。上周六他崴了脚，这周先休息。',
          'assistant',
          ago(15, 11, 30),
        ]),
      ],
      [],
      { plan: { '4c1a68': { keep: '阿杰喜欢打后卫，膝盖不好，不要让他连打三场。' } } },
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
