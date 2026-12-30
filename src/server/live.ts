import type { Logger, MessageChunk, RecentReply, Usage } from '../core/index.js';
import type { RoundNotice } from '../telegram/access.js';
import { shortLine, type ErrorLine } from './error-line.js';
import type { ReplyWatcher } from './sessions.js';
import { createStreamParts, runningTool, type PartChange } from './stream-parts.js';
import { noSummaries, type Summarize } from './tool-summary.js';
import type {
  LastReply,
  LiveEvent,
  LivePart,
  LiveReply,
  LiveSnapshot,
  LiveState,
  LiveTask,
} from './types.js';

/** 逐字的文字、思考攒这么久（毫秒）再推一次 */
const flushMs = 50;

/** 推 live 事件：seq 由这里分配，调用方只给其余的字段 */
type Draft = LiveEvent extends infer E ? (E extends unknown ? Omit<E, 'seq'> : never) : never;

/**
 * 「此刻」：旁听会话管理里的每次回复，转成 live 事件推给面板；记着每个进行中回复的现场。
 *
 * - 现场只由推出去的事件改变：每个事件先改现场、再在同一个同步步骤里推出去。面板连上时拿到的现场
 *   （hello 里的 live）正好是此前全部事件的结果，之后的事件接着它往下，不丢不重。
 * - 逐字的文字与思考先攒在每个回复自己的缓冲里，最多 flushMs 毫秒（或这个回复有别的事件要推时）
 *   一并推出、写进现场；缓冲里的内容不在现场里，也还没推，所以连上的那一刻正好在攒也不会丢或重。
 * - 没有面板连着时照样维护现场，只是推出去的事件没人收。
 * - 旁听只做同步的小事（记下、拼字符串、排进各连接的队列），不拖慢前端读流；出错只记日志，
 *   不影响回复。
 */
export function createLive({
  broadcast,
  logger,
  lastReply,
  now = () => new Date(),
  delayMs = flushMs,
  redact = (text) => text,
  summarize = noSummaries,
  titleOf = () => undefined,
}: {
  /** 推一个 live 事件（服务里是 events.broadcast('live', …)） */
  broadcast: (event: LiveEvent) => void;
  logger: Logger;
  /** 启动时数据库里最近一次正常完成的回复 */
  lastReply?: RecentReply;
  now?: () => Date;
  /** 逐字片段攒多久；测试里可以调 */
  delayMs?: number;
  /** 抹掉错误说明里的 key、token */
  redact?: (text: string) => string;
  /** 工具调用给界面看的一句话和显示名（见 tool-summary.ts）；不给时都没有 */
  summarize?: Summarize;
  /** 触发回复的任务、worker 的标题，回复开始时取一次；不给时都没有 */
  titleOf?: (task: LiveTask) => string | undefined;
}) {
  // 按会话 id：每个会话同一时间最多一个进行中的回复（含等待合并的）
  const replies = new Map<string, LiveReply>();
  let seq = 0;
  let last: LastReply | undefined = lastReply && {
    conversationId: lastReply.conversationId,
    at: lastReply.endedAt,
  };

  const iso = () => now().toISOString();

  /** 另抄一份，带上标题 */
  function titled(task: LiveTask): LiveTask {
    const title = titleOf(task);
    return { ...structuredClone(task), ...(title === undefined ? {} : { title }) };
  }

  /** 旁听、通知（Telegram、排队）出错只记日志：会话 id 与错误 */
  function report(conversationId: string, failure: unknown): void {
    logger.error(
      {
        conversationId,
        error: failure instanceof Error ? `${failure.name}: ${failure.message}` : String(failure),
      },
      'live.failed',
    );
  }

  function emit(draft: Draft): void {
    seq++;
    broadcast({ ...draft, seq } as LiveEvent);
  }

  /** 回复还在进行的事件都带上的：会话、回复 id、时间、此刻的状态 */
  function progress(reply: LiveReply, at = iso()) {
    return {
      conversationId: reply.conversationId,
      ...(reply.replyId ? { replyId: reply.replyId } : {}),
      at,
      state: reply.state,
      ...(reply.state === 'tool' && reply.toolName ? { toolName: reply.toolName } : {}),
      ...(reply.state === 'tool' && reply.toolTitle ? { toolTitle: reply.toolTitle } : {}),
    };
  }

  /** 一次回复的旁听者（sessions.onReply 的返回）；tasks：任务到点触发的回复是哪几个任务 */
  function watch(conversationId: string, tasks?: readonly LiveTask[]): ReplyWatcher {
    const startedAt = iso();
    // 这次回复开始时现场里已有的那条（等待合并中的，或上一次回复刚结束时又被触发而建的）
    const before = replies.get(conversationId);
    let reply: LiveReply | undefined;
    let replyId: string | undefined;
    // 现场里的段（reply 的 parts）：回复开始以后才有东西，改一处推一个事件
    const parts: LivePart[] = [];
    const stream = createStreamParts({ parts, changed: show, now: iso, redact, summarize });
    // 还没推的逐字片段：都属于同一段
    let pending: { type: 'text-delta' | 'reasoning-delta'; id: string; delta: string } | undefined;
    let timer: NodeJS.Timeout | undefined;
    let finished = false;
    let aborted = false;
    let error: ErrorLine | undefined;
    let usage: Usage | undefined;
    // 正常完成，但「自行决定」的回复回了约定的标记（finish 段带着 discarded）
    let discarded = false;
    let failed = false;
    let ended = false;

    /**
     * 旁听出错只记一次日志（会话 id 与错误），之后的段照样处理。旁听的每个入口（收到一段、结束、
     * 合并计时器到点）都经过它：出错绝不能抛到会话管理或计时器里（计时器里抛出会让进程退出）
     */
    let reported = false;
    function reportOnce(failure: unknown): void {
      if (reported) return;
      reported = true;
      report(conversationId, failure);
    }
    const guarded =
      <A extends unknown[]>(run: (...args: A) => void) =>
      (...args: A) => {
        try {
          run(...args);
        } catch (failure) {
          reportOnce(failure);
        }
      };

    /** 回复开始：接着用等待合并的那条现场，或者新建一条 */
    function start(): LiveReply {
      if (reply) return reply;
      const existing = replies.get(conversationId);
      if (existing?.startedAt !== undefined) {
        // 同一个会话上一个回复的旁听者还没收尾（不该发生）：新的接替它，旧的不再推事件
        logger.warn({ conversationId }, 'live.replaced');
      }
      // 还没开始的那条（等待中）：
      // - 等待合并的（有等待时间），或这次回复开始之后才建的（开始了、还没出第一段时又被触发、
      //   网页又发了消息）：接着用它的等待时间、「又被触发」与排队；
      // - 这次回复开始之前就有、又没有等待时间的：上一次回复刚结束时又被触发而建的，这次就是
      //   「再回复一次」，不再带着它
      const pending = existing?.startedAt === undefined ? existing : undefined;
      const carry =
        pending !== undefined && (pending.waitingSince !== undefined || pending !== before);
      reply = {
        conversationId,
        ...(replyId ? { replyId } : {}),
        state: 'thinking',
        ...(pending?.waitingSince ? { waitingSince: pending.waitingSince } : {}),
        startedAt,
        again: carry && pending.again,
        ...(carry && pending.queuedFrom !== undefined ? { queuedFrom: pending.queuedFrom } : {}),
        parts,
        ...(tasks && tasks.length > 0 ? { tasks: tasks.map(titled) } : {}),
      };
      replies.set(conversationId, reply);
      emit({
        type: 'start',
        ...progress(reply, startedAt),
        again: reply.again,
        ...(reply.queuedFrom !== undefined ? { queuedFrom: reply.queuedFrom } : {}),
        ...(reply.tasks ? { tasks: reply.tasks } : {}),
      });
      return reply;
    }

    /** 改这次回复的状态；调用工具时记下工具名和它的显示名（有的话，ADR-0019），别的状态去掉这两项 */
    function setState(current: LiveReply, state: LiveState, toolName?: string): void {
      current.state = state;
      const title = state === 'tool' && toolName ? summarize.title(toolName) : undefined;
      if (state === 'tool' && toolName) current.toolName = toolName;
      else delete current.toolName;
      if (title !== undefined) current.toolTitle = title;
      else delete current.toolTitle;
    }

    /** 现场里的段变了一处：改这次回复的状态，推一个事件 */
    function show(change: PartChange): void {
      const current = reply!;
      switch (change.type) {
        case 'reasoning-start': {
          const { index, part } = change;
          setState(current, 'thinking');
          emit({
            type: 'reasoning-start',
            ...progress(current, part.startedAt),
            part: index,
            step: part.step,
          });
          return;
        }
        case 'reasoning-delta':
          setState(current, 'thinking');
          emit({
            type: 'reasoning-delta',
            ...progress(current),
            part: change.index,
            text: change.text,
          });
          return;
        case 'reasoning-end': {
          const { index, part } = change;
          emit({
            type: 'reasoning-end',
            ...progress(current, part.endedAt),
            part: index,
            startedAt: part.startedAt,
          });
          return;
        }
        case 'text-delta':
          setState(current, 'replying');
          emit({
            type: 'text-delta',
            ...progress(current),
            part: change.index,
            step: change.part.step,
            text: change.text,
          });
          return;
        case 'tool-start': {
          const { index, part } = change;
          setState(current, 'tool', part.name);
          emit({
            type: 'tool-start',
            ...progress(current, part.startedAt),
            part: index,
            step: part.step,
            callId: part.callId,
            name: part.name,
            input: part.input,
            ...(part.title !== undefined ? { title: part.title } : {}),
            ...(part.summary !== undefined ? { summary: part.summary } : {}),
          });
          return;
        }
        case 'tool-end': {
          const { index, part } = change;
          // 还有别的工具在跑就仍是调用工具（显示最近开始的那个），否则回到思考中
          const running = runningTool(parts);
          if (running) setState(current, 'tool', running.name);
          else setState(current, 'thinking');
          emit({
            type: 'tool-end',
            ...progress(current, part.endedAt),
            part: index,
            callId: part.callId,
            startedAt: part.startedAt,
            ok: part.ok!,
            ...(part.error !== undefined ? { error: part.error } : {}),
            ...(part.images ? { images: part.images } : {}),
            ...(part.output ? { output: part.output } : {}),
            ...(part.title !== undefined ? { title: part.title } : {}),
            ...(part.summary !== undefined ? { summary: part.summary } : {}),
            ...(part.skipped ? { skipped: part.skipped } : {}),
          });
          return;
        }
        case 'reset':
          for (const switched of current.switches ?? []) {
            switched.part = Math.min(switched.part, change.keep);
          }
          setState(current, 'thinking');
          emit({ type: 'reset', ...progress(current), step: change.step, keep: change.keep });
      }
    }

    /** 把攒着的逐字片段推出去、写进现场 */
    function flush(): void {
      clearTimeout(timer);
      timer = undefined;
      const chunk = pending;
      pending = undefined;
      if (chunk) stream.apply(chunk);
    }

    /** 攒一个逐字片段：和攒着的不是同一段时，先把攒着的推出去 */
    function hold({ type, id, delta }: NonNullable<typeof pending>): void {
      if (pending && (pending.type !== type || pending.id !== id)) flush();
      if (pending) {
        pending.delta += delta;
        return;
      }
      pending = { type, id, delta };
      timer = setTimeout(guarded(flush), delayMs);
      timer.unref();
    }

    /**
     * 被同一个会话的新回复接替了（见 start，不该发生）：这个旁听者不再推任何事件，
     * 否则面板会把它的事件算到新回复头上
     */
    function replaced(): boolean {
      if (!reply || replies.get(conversationId) === reply) return false;
      ended = true;
      clearTimeout(timer);
      return true;
    }

    function handle(chunk: MessageChunk): void {
      if (ended || replaced()) return;
      if (chunk.type === 'start') {
        replyId ??= chunk.messageId;
        start();
        return;
      }
      const current = start();
      switch (chunk.type) {
        case 'reasoning-delta':
          if (!chunk.delta) return;
          // 没有先说开始的那一段：现在开始
          if (!stream.reasoning(chunk.id)) {
            flush();
            stream.apply({ type: 'reasoning-start', id: chunk.id });
          }
          hold(chunk);
          return;
        case 'text-delta':
          if (chunk.delta) hold(chunk);
          return;
        case 'tool-output-available':
          if (chunk.preliminary) return;
          flush();
          stream.apply(chunk);
          return;
        case 'start-step':
        case 'finish-step':
        case 'reasoning-start':
        case 'reasoning-end':
        case 'text-start':
        case 'text-end':
        case 'tool-input-start':
        case 'tool-input-available':
        case 'tool-input-error':
        case 'tool-output-error':
        case 'tool-output-denied':
          flush();
          stream.apply(chunk);
          return;
        case 'data-retry': {
          flush();
          const { phase, attempt, maxRetries, statusCode } = chunk.data;
          current.retry = {
            phase,
            attempt,
            maxRetries,
            ...(statusCode !== undefined ? { statusCode } : {}),
            at: iso(),
          };
          setState(current, 'retry');
          emit({ type: 'retry', ...progress(current, current.retry.at), retry: current.retry });
          return;
        }
        case 'data-switch': {
          flush();
          const at = iso();
          const switched = { text: redact(chunk.data.text), at, part: parts.length };
          (current.switches ??= []).push(switched);
          setState(current, 'thinking');
          emit({ type: 'switch', ...progress(current, at), switch: { ...switched } });
          return;
        }
        case 'reset-step':
          // 失败那次的内容作废：攒着的不推，已推的截掉
          clearTimeout(timer);
          timer = undefined;
          pending = undefined;
          stream.apply(chunk);
          return;
        case 'finish':
          flush();
          finished = true;
          usage = chunk.messageMetadata?.usage;
          // 「自行决定」的回复回了约定的标记：什么都没发出、没写入
          discarded = chunk.messageMetadata?.discarded === true;
          return;
        case 'error':
          flush();
          failed = true;
          // 核心已经写成给人看的一句话，状态码另外带着，不从文字里认：对方的说明里可能有别的数字
          error ??= {
            text: shortLine(redact(chunk.errorText)),
            ...(chunk.statusCode === undefined ? {} : { statusCode: chunk.statusCode }),
          };
          return;
        case 'abort':
          flush();
          aborted = true;
          return;
        default:
          // 其余的段（message-metadata、来源、文件等）「此刻」不显示
          return;
      }
    }

    /** 回复结束：收尾还开着的思考与工具调用，推 end，从现场里去掉 */
    function end(): void {
      if (ended || replaced()) return;
      // 一个段都没收到就结束（如前端立刻取消）：等待合并中的也要收尾，否则什么都不推
      if (!reply) {
        if (replies.get(conversationId)?.startedAt !== undefined || !replies.has(conversationId)) {
          ended = true;
          return;
        }
        start();
      }
      const current = reply!;
      ended = true;
      // 收尾推的事件出错也要接着往下：这条一定从现场里去掉、一定推 end，不然它会一直停在现场里
      try {
        flush();
        stream.settle();
      } catch (failure) {
        reportOnce(failure);
      }
      const outcome = failed ? 'failed' : aborted || !finished ? 'aborted' : 'completed';
      const at = iso();
      if (outcome === 'completed') last = { conversationId, at };
      replies.delete(conversationId);
      emit({
        type: 'end',
        conversationId,
        ...(current.replyId ? { replyId: current.replyId } : {}),
        at,
        outcome,
        startedAt: current.startedAt!,
        ...(outcome === 'completed' && usage ? { usage } : {}),
        ...(outcome === 'failed' && error !== undefined
          ? { error: error.text, ...(error.statusCode ? { statusCode: error.statusCode } : {}) }
          : {}),
        ...(last ? { lastReply: last } : {}),
        ...(outcome === 'completed' && discarded ? { discarded: true as const } : {}),
      });
    }

    return { chunk: guarded(handle), end: guarded(end) };
  }

  return {
    /** 给 sessions.onReply：每次回复开始时调用，返回这次回复的旁听者 */
    listener: ({
      conversationId,
      tasks,
    }: {
      conversationId: string;
      tasks?: readonly LiveTask[];
    }): ReplyWatcher => watch(conversationId, tasks),

    /** Telegram 的等待合并、回复中又被触发、一轮结束（见 RoundNotice） */
    round(notice: RoundNotice): void {
      try {
        const { conversationId } = notice;
        const existing = replies.get(conversationId);
        if (notice.type === 'wait') {
          // 已经有进行中的（不该发生）：不改
          if (existing) return;
          const reply: LiveReply = {
            conversationId,
            state: 'waiting',
            waitingSince: iso(),
            again: false,
            parts: [],
          };
          replies.set(conversationId, reply);
          emit({ type: 'wait', ...progress(reply, reply.waitingSince) });
        } else if (notice.type === 'again') {
          if (existing) {
            if (existing.again) return;
            existing.again = true;
            emit({ type: 'again', ...progress(existing) });
            return;
          }
          // 上一次回复的流刚结束、Telegram 还在发最后几条时被触发：等着下一次回复。
          // 没有等待时间：不是等待合并，下一次回复开始时不再带着「又被触发」
          const reply: LiveReply = {
            conversationId,
            state: 'waiting',
            again: true,
            parts: [],
          };
          replies.set(conversationId, reply);
          emit({ type: 'again', ...progress(reply) });
        } else if (existing && existing.startedAt === undefined) {
          // 这一轮结束了，还在等待：等待被放弃，没有回复
          replies.delete(conversationId);
          emit({ type: 'cancel', conversationId, at: iso() });
        }
      } catch (failure) {
        report(notice.conversationId, failure);
      }
    },

    /**
     * 网页会话生成中又发了消息（排队）：现场里那条记上「又被触发」与排队的起点 fromSeq，推 again
     * （已经在排队时不变）。现场里没有这个会话（回复刚结束、补的那次还没开始）时新建一条等待中的
     */
    queue(conversationId: string, fromSeq: number): void {
      try {
        const existing = replies.get(conversationId);
        if (existing) {
          if (existing.again && existing.queuedFrom !== undefined) return;
          existing.again = true;
          existing.queuedFrom = fromSeq;
          emit({ type: 'again', ...progress(existing), queuedFrom: fromSeq });
          return;
        }
        const reply: LiveReply = {
          conversationId,
          state: 'waiting',
          again: true,
          queuedFrom: fromSeq,
          parts: [],
        };
        replies.set(conversationId, reply);
        emit({ type: 'again', ...progress(reply), queuedFrom: fromSeq });
      } catch (failure) {
        report(conversationId, failure);
      }
    },

    /**
     * 网页会话排队的补回复取消了：进行中的那条去掉「又被触发」与排队，推 dequeue；
     * 只是在等补回复的那条（还没开始）整条去掉，推 cancel
     */
    unqueue(conversationId: string): void {
      try {
        const existing = replies.get(conversationId);
        if (!existing || existing.queuedFrom === undefined) return;
        if (existing.startedAt === undefined) {
          replies.delete(conversationId);
          emit({ type: 'cancel', conversationId, at: iso() });
          return;
        }
        existing.again = false;
        delete existing.queuedFrom;
        emit({ type: 'dequeue', ...progress(existing) });
      } catch (failure) {
        report(conversationId, failure);
      }
    },

    /** 现场：全部进行中的回复（深拷贝），以及它包含到的最后一个事件的序号 */
    snapshot(): LiveSnapshot {
      return { seq, replies: structuredClone([...replies.values()]) };
    },

    /** 上次回复：启动时取自数据库，之后每次回复正常完成时更新 */
    get lastReply(): LastReply | undefined {
      return last;
    },
  };
}

export type Live = ReturnType<typeof createLive>;
