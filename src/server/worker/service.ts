import { generateId } from 'ai';
import {
  decideRound,
  errorFields,
  formatRef,
  parseRef,
  runWorker,
  sumUsage,
  type Captioner,
  type ConversationSettingsSource,
  type ConversationStore,
  type FileStore,
  type InstalledTool,
  type Logger,
  type PromptSource,
  type Storage,
  type ToolContext,
  type Trigger,
  type Usage,
  type WorkerResult,
} from '../../core/index.js';
import type { Gists } from '../gists/service.js';
import {
  saveFileName,
  saveTextFileName,
  sendFileName,
  sendTextFileName,
  workerToolName,
} from '../tool-names.js';
import type { ToolCatalog } from '../toolbox.js';
import type { SavedFiles } from '../send-files/saved-files.js';
import { prepareTextFiles } from '../send-files/text-files.js';
import type { SendFilesDeps } from '../send-files/tools.js';
import { canSendTo } from '../send-files/deliver.js';
import type { ReplyListener } from '../sessions.js';
import type { SessionEvent, SessionEvents } from '../session-events.js';
import type { DueTask } from '../tasks/due.js';
import { systemClock, type Clock } from '../clock.js';
import type { Summarize } from '../tool-summary.js';
import type { LiveTask, WorkerRow } from '../types.js';
import { createWorkerPanel, type WorkerPanel } from './panel.js';
import { createProcesses } from './process.js';
import {
  endedText,
  excerptOf,
  latestOf,
  saveTextNote,
  saveTextWhenShortening,
  stoppedEventText,
  voidedText,
  wholeConclusionName,
  wholeConclusionText,
  withFiles,
  workersTail,
} from './texts.js';
import type { WorkerEnding, WorkerOrigin, WorkerRecord, WorkersDb } from './workers-db.js';

// 做 worker 的那一层：给它配工具和设置，交给核心去做（runWorker）；60 秒没做完的转到后台，做完以后叫她来说；中止；核心服务
// 退出、重启时怎么办。正在做的在内存里，每个另在 workers.db 记一行。过程在 process.ts，给面板看的在 panel.ts。
//
// 一批：同一次回复派出、转到了后台的。那次回复结束了（不管怎么结束）、这一批也都结束了，才写一条事件、交给前端当作一次触发，
// 走任务到点那条路。中止的不算在里面。
//
// 说过没有（workers.db 的 told）：事件写在主库，told 写在 workers.db，两个库没有共同的事务。所以写事件之前先定好它的消息
// id、记在 workers.db；交给前端以后，下一次回复（它引起的，或者排着队被取消了、之后别人引起的，历史里都看得到事件）开始的
// 那一刻记「说过了」。没记的就是还没说：重启后拿 id 再写一次，主库里已经有的不会写第二遍、只补一次触发（见 session-events.ts
// 的 post）。停得久、已经被切出当前段的，她那次的请求里没有，换一个 id 另写一条（见 eventIdOf）
//
// 重启以前没做完的、没说的：建好时只记下是哪些，到 start（网页服务开好了）才动。又起了一个、因为端口被占用马上退出的，走不到
// 那里，不会动到正在运行的那个的记录；start 里现查又会把这次刚派出的算进去

/** 派出以后等多久（毫秒），没做完就转到后台 */
export const workerWaitMs = 60_000;

/** 一个 worker 的总时限（毫秒） */
export const workerTimeoutMs = 30 * 60_000;

/** 结束以后的记录留多久，多久清一次（毫秒） */
const keepMs = 30 * 24 * 3_600_000;
const pruneIntervalMs = 24 * 3_600_000;

/** 派一个 worker：谁派的（会话、回复、那次回复不带的工具）照工具上下文里的给，谁要求的照 originOf 给 */
export type WorkerRequest = Pick<ToolContext, 'replyId' | 'toolCallId' | 'removedTools'> & {
  conversation: ToolContext['conversation'] & { id: string };
  /** 谁要求的、什么引起的（见 originOf）；要求的时间由这里照最后那条消息的时间填 */
  origin: WorkerOrigin;
  instructions: string;
  /** 派它的那次工具调用的中止信号：还在等的时候跟着中止，转到后台以后不再管它 */
  abortSignal: AbortSignal;
};

/** 等到的结果，结论后面带着它存的文件；background 是转到后台了，stopped 是等的时候在面板上被中止了 */
export type DispatchResult =
  WorkerResult | { outcome: 'background'; ref: string } | { outcome: 'stopped' };

export type Workers = {
  /**
   * 这次回复里派 worker 是谁要求的、什么引起的：own 是这次回复的触发者（工具上下文里的）。由 worker 的事件引起的回复沿用
   * 原来那一批的
   */
  originOf(conversationId: string, own: readonly Trigger[]): WorkerOrigin;
  /**
   * 派一个 worker，最多等 60 秒：做完了给结果，没做完转到后台。会话所在的平台事后叫不到她时一直等到做完。从不因为模型、
   * 工具出错而抛出
   */
  dispatch(request: WorkerRequest): Promise<DispatchResult>;
  /** 中止这个会话在后台执行的几个；有一个编号不对就整个不做，给出不对的那几个 */
  stop(
    conversationId: string,
    refs: readonly string[],
  ): { ok: true; stopped: WorkerRecord[] } | { ok: false; unknown: string[] };
  /** 一次回复是不是还没完：它在进行，或者它派的 worker 还没结束（一次回复的各种次数按它决定丢不丢） */
  active(replyId: string): boolean;
  /** 会话管理要的（见 ../slots.ts 的 replyTail、replyUsage） */
  readonly session: {
    /** 请求末尾说明此刻有哪些在后台执行的一块；这个会话没有、这一次不能分派（tools 里没有分派的工具）时没有 */
    tail(conversationId: string, tools: readonly string[]): string | undefined;
    /** 触发这次回复的 worker 事件说的那几个一共花了多少 */
    usage(tasks: readonly LiveTask[] | undefined): Usage | undefined;
  };
  /** 给面板的（见 panel.ts），另有在面板上中止：编号写得不对、没有的是 missing，已经结束的是 ended */
  readonly panel: Pick<WorkerPanel, 'running' | 'detail' | 'ofReply' | 'titled'> & {
    stop(ref: string): { ok: true; row: WorkerRow } | { ok: false; reason: 'missing' | 'ended' };
  };
  /** 旁听每次回复：知道谁在进行、什么引起的、什么时候结束 */
  readonly replyListener: ReplyListener;
  /** 设置改了：会话不收了（移出白名单）的，在后台执行的停掉，不说 */
  settingsChanged(): Promise<void>;
  /**
   * 启动时调一次：上次没做完的作废，连同做完了还没说的叫她说一声；清掉很久以前的记录和它们存的文件，之后每天清一次。
   * 会话的平台要晚一点才能叫到她的（Telegram 还没连上），连上以后再说
   */
  start(): Promise<void>;
  /** 开始退出：不再写事件；后台的中止，记录里仍是执行中，留给下次启动 */
  close(): void;
  /** 等还没结束的都结束（中止以后还要一小会儿收尾、记账），正在写的事件、过程也写完，正在清的文件也清完 */
  settled(): Promise<void>;
};

/** 一个还没结束的 worker */
type Job = {
  /** 和库里的一起改：转到后台、结束 */
  worker: WorkerRecord;
  /** 转到后台了 */
  background: boolean;
  /** 被她、在面板上中止了，或者会话不收了：结果不再要 */
  stopped: boolean;
  abort: AbortController;
  /** 全部结束（记完了账） */
  done: Promise<unknown>;
};

/** 一次进行中的回复 */
type Replying = { replyId?: string; startedAt: string; tasks: readonly LiveTask[] };

const shutdownReason = () => new DOMException('核心服务正在退出', 'AbortError');

function endingOf(result: WorkerResult): WorkerEnding {
  switch (result.outcome) {
    case 'completed': {
      const { conclusion, usage } = result;
      return { status: 'completed', result: conclusion, ...(usage ? { usage } : {}) };
    }
    case 'failed':
      return { status: 'failed', result: result.reason };
    case 'aborted':
      return { status: 'aborted' };
  }
}

const isWorkerEvent = ({ event }: Pick<DueTask, 'event'>) =>
  event === 'worker' || event === 'worker-voided';

export function createWorkers({
  storage,
  db,
  sessionEvents,
  prompts,
  settings,
  fileStore,
  captions,
  saved,
  sendFiles,
  toolCatalog,
  redact,
  summarize,
  broadcast,
  gists,
  logger,
  clock = systemClock,
}: {
  storage: Pick<Storage, 'openConversation'>;
  db: WorkersDb;
  /** 事件经它写进会话、交给前端；能不能叫到她、会话还收不收也问它 */
  sessionEvents: Pick<SessionEvents, 'post' | 'lost' | 'reachable' | 'accepts' | 'onReady'>;
  prompts: PromptSource;
  /** 和会话同一个设置来源：开始时取一份，模型、重试、超时、此刻她能用的工具都照它 */
  settings: ConversationSettingsSource;
  fileStore: FileStore;
  /** 存着的图片的描述（没有时都当作没有）：发给不支持图片的模型时，工具结果里的图换成它 */
  captions?: Pick<Captioner, 'lookup'> | undefined;
  /** 它们存的文件 */
  saved: SavedFiles;
  /** 发送工具用的那一份：会话的平台发不发得了（开始时才取） */
  sendFiles: () => Pick<SendFilesDeps, 'deliveries' | 'platformOf'>;
  /** 工具目录：她的哪些工具它没有，只有它有的（两个保存文件的）（开始时才取） */
  toolCatalog: () => Pick<ToolCatalog, 'workerHas' | 'workerTools'>;
  /** 过程里工具的报错抹掉 key、token，工具调用的一句话和显示名：和「此刻」用同一个 */
  redact: (text: string) => string;
  summarize: Summarize;
  /** 推一个 worker 事件给面板 */
  broadcast: (row: WorkerRow) => void;
  /** 标题和摘要（见 gists/service.ts）；没开网页服务时没有 */
  gists?: Pick<Gists, 'dispatched' | 'completed' | 'ofWorker' | 'sweep'> | undefined;
  logger: Logger;
  clock?: Clock;
}): Workers {
  const jobs = new Map<string, Job>();
  const processes = createProcesses({ db, logger, now: () => clock.now(), redact, summarize });
  const panel = createWorkerPanel({
    db,
    saved,
    processes,
    current: jobs,
    broadcast,
    gists,
    clock,
    logger,
  });
  const replies = new Map<string, Replying>();
  /** 正在写事件的几批（派它们的回复的 id） */
  const telling = new Map<string, Promise<void>>();
  /** 正在写的「在面板上被中止了」的事件 */
  const noting = new Set<Promise<void>>();
  /** 事件写好、交给前端了，还没说过的（按会话）：编号，和它们的事件在历史里的序号（不知道时没有） */
  const handed = new Map<string, Array<{ refs: string[]; seq: number | undefined }>>();
  /** 等着会话的平台能叫到她的几批（派它们的回复的 id） */
  const waiting = new Set<string>();
  /** 每个会话上一次说成了的回复自己的序号：历史里比它小的都读到了 */
  const readTo = new Map<string, number>();
  let closing = false;
  let pruneTimer: unknown;
  let sweeping: Promise<void> | undefined;

  const now = () => clock.now().toISOString();
  const fieldsOf = ({ conversationId, workerId, replyId, ref }: WorkerRecord) => ({
    conversationId,
    replyId: workerId,
    parentReplyId: replyId,
    ref,
  });
  /** 还在后台执行的 */
  const inBackground = (test: (worker: WorkerRecord) => boolean) =>
    [...jobs.values()].filter((job) => job.background && !job.stopped && test(job.worker));
  const replying = (replyId: string) =>
    [...replies.values()].some((reply) => reply.replyId === replyId);

  // 上次运行没做完的、有该说还没说的（派它们的回复的 id）；这里只查，见开头
  const unfinished = db.running();
  const untold = db.untold();

  /** 触发这次回复的 worker 事件说的那几批 */
  function batchesOf(tasks: readonly LiveTask[] | undefined): WorkerRecord[][] {
    return (tasks ?? []).filter(isWorkerEvent).flatMap(({ ref }) => {
      const first = db.get(parseRef(ref) ?? '');
      return first
        ? [db.batch(first.replyId).filter(({ eventId }) => eventId === first.eventId)]
        : [];
    });
  }

  async function run(
    job: Job,
    store: ConversationStore,
    { conversation, replyId, removedTools = [], instructions }: WorkerRequest,
  ): Promise<WorkerResult> {
    const current = settings();
    const removed = new Set([...current.disabledTools, ...removedTools]);
    const hers = (current.tools ?? []).filter(({ definition }) => !removed.has(definition.name));
    // 存下来的由她凭编号发：她这一次发不了的，它也不能存。文本文件存了也是用 send_file 发，两个都要有
    const names = new Set(hers.map(({ definition }) => definition.name));
    // 发送文件的组件没启动时她没有 send_file，那时也没有这一份可取
    const files = names.has(sendFileName) ? sendFiles() : undefined;
    const sends =
      files !== undefined && canSendTo(files.deliveries, await files.platformOf(conversation.id));
    const savesText = sends && names.has(sendTextFileName);
    const saves: readonly string[] = [
      ...(sends ? [saveFileName] : []),
      ...(savesText ? [saveTextFileName] : []),
    ];
    const { workerHas, workerTools } = toolCatalog();
    const tools: InstalledTool[] = [
      ...hers.filter(({ definition }) => workerHas(definition.name)),
      ...workerTools.filter(({ definition }) => saves.includes(definition.name)),
    ];
    const { workerId } = job.worker;
    const owner = { workerId, conversationId: conversation.id };
    return runWorker({
      conversation,
      replyId,
      triggers: job.worker.origin.triggers,
      instructions,
      store,
      settings: current,
      prompts,
      tools,
      timeoutMs: workerTimeoutMs,
      watcher: processes.watch(job.worker, () => panel.changed(job.worker.ref)),
      ...(savesText
        ? {
            overflow: {
              note: saveTextNote,
              shorten: saveTextWhenShortening,
              async save(content: string) {
                const [file] = prepareTextFiles([{ filename: wholeConclusionName, content }]);
                return wholeConclusionText((await saved.save(owner, file!)).ref);
              },
            },
          }
        : {}),
      fileStore,
      captions,
      logger,
      abortSignal: job.abort.signal,
      workerId,
    });
  }

  /** 要求的时间：最后那条消息的时间（查不到时照给的） */
  async function timed(store: ConversationStore, origin: WorkerOrigin): Promise<WorkerOrigin> {
    const last = origin.triggers.at(-1);
    const at = last && (await store.entry(last.messageId))?.message.metadata?.createdAt;
    return at === undefined ? origin : { ...origin, at };
  }

  /** 开始做。结束时先记下来，再兑现 */
  function launch(
    job: Job,
    store: ConversationStore,
    request: WorkerRequest,
  ): Promise<WorkerResult> {
    jobs.set(job.worker.ref, job);
    panel.changed(job.worker.ref);
    const result = run(job, store, request).then(
      (ended) => {
        finish(job, endingOf(ended));
        return ended;
      },
      (error: unknown) => {
        finish(job, { status: 'failed', result: '内部错误' });
        throw error;
      },
    );
    job.done = result.catch((error: unknown) => {
      logger.error({ ...fieldsOf(job.worker), ...errorFields(error) }, 'worker.crashed');
    });
    gists?.dispatched(job.worker);
    return result;
  }

  /** 等它做完；到了 60 秒还没做完就转到后台。事后叫不到她的会话（CLI）一直等到做完 */
  async function wait(
    job: Job,
    result: Promise<WorkerResult>,
    waited: Promise<'waited'>,
    abortSignal: AbortSignal,
  ): Promise<DispatchResult> {
    const { ref, conversationId } = job.worker;
    if (!(await sessionEvents.reachable(conversationId))) return result;
    const first = await Promise.race([result, waited]);
    // 到时间的同时做完了、被中止了：照等到的结果
    if (first !== 'waited' || abortSignal.aborted || job.stopped || !jobs.has(ref)) return result;
    const at = now();
    db.toBackground(ref, at);
    job.background = true;
    job.worker = { ...job.worker, backgroundAt: at };
    panel.changed(ref);
    logger.info(fieldsOf(job.worker), 'worker.background');
    // 正在退出：留给下次启动认
    if (closing) job.abort.abort(shutdownReason());
    else void dropRefused([conversationId]);
    return { outcome: 'background', ref };
  }

  /**
   * 记下怎么结束的，看这一批是不是都结束了。退出时中止的后台的不记，留给下次启动认。记不进去时只记日志：还在等的照样
   * 拿到结论，后台的库里仍是执行中，下次启动时作废
   */
  function finish(job: Job, ending: WorkerEnding): void {
    const { ref, replyId, workerId } = job.worker;
    jobs.delete(ref);
    processes.end(workerId);
    if (job.stopped) {
      // 中止的那一刻已经推过；中止以后才走完的那一步现在算进去了
      panel.ended(job.worker);
      return;
    }
    if (closing && job.background && ending.status === 'aborted') return;
    const endedAt = now();
    job.worker = { ...job.worker, ...ending, endedAt };
    try {
      db.end(ref, endedAt, ending);
    } catch (error) {
      logger.error({ ...fieldsOf(job.worker), ...errorFields(error) }, 'worker.record_failed');
      panel.ended(job.worker);
      return;
    }
    gists?.completed(job.worker);
    panel.ended(job.worker);
    tell(replyId);
  }

  /** 一次回复派出的这一批该说了就去说：那次回复结束了、转到后台的都结束了、还没说过 */
  function tell(replyId: string): void {
    if (closing || replying(replyId) || telling.has(replyId)) return;
    if (inBackground((worker) => worker.replyId === replyId).length > 0) return;
    const untold = db
      .batch(replyId)
      .filter(({ status, told }) => told === undefined && !['aborted', 'running'].includes(status));
    if (untold.length === 0) return;
    const task = say(untold)
      .catch((error: unknown) => {
        const { conversationId } = untold[0]!;
        logger.error(
          { conversationId, parentReplyId: replyId, ...errorFields(error) },
          'worker.announce_failed',
        );
      })
      .finally(() => telling.delete(replyId));
    telling.set(replyId, task);
  }

  /**
   * 说这几个的事件用哪个消息 id，先记下再写。定过的照旧：没写进去的照它写，写过的不写第二遍。写过、她已经看不到了的换一个
   * 新的，另写一条（历史里多出一条旧的）
   */
  async function eventIdOf(workers: readonly WorkerRecord[]): Promise<string> {
    const { conversationId, eventId } = workers[0]!;
    if (eventId !== undefined && !(await sessionEvents.lost(conversationId, eventId))) {
      return eventId;
    }
    const id = generateId();
    db.setEvent(
      workers.map(({ ref }) => ref),
      id,
    );
    return id;
  }

  /** 写事件、叫她来说。做完的和作废的各写一条，合成一次触发 */
  async function say(workers: readonly WorkerRecord[]): Promise<void> {
    const { conversationId, replyId } = workers[0]!;
    const groups: Array<{ refs: string[]; event: SessionEvent }> = [];
    for (const [type, text, group] of [
      [
        'worker',
        (group: WorkerRecord[]) => endedText(group, saved.of),
        workers.filter(({ status }) => status !== 'voided'),
      ],
      ['worker-voided', voidedText, workers.filter(({ status }) => status === 'voided')],
    ] as const) {
      const [first] = group;
      if (!first) continue;
      const id = await eventIdOf(group);
      const quote = latestOf(group).origin.triggers.at(-1)?.platformMessageId;
      groups.push({
        refs: group.map(({ ref }) => ref),
        event: {
          id,
          own: true,
          event: { type },
          text: text(group),
          mode: group.every(({ origin }) => origin.decide) ? 'decide' : 'reply',
          about: {
            ref: formatRef(first.ref),
            action: excerptOf(first.instructions),
            ...(quote === undefined ? {} : { platformMessageId: quote }),
          },
        },
      });
    }
    // 等切段的时候开始退出了：留给下次启动
    if (closing) return;
    const { outcome, events } = await sessionEvents.post(
      conversationId,
      groups.map(({ event }) => event),
    );
    if (outcome === 'waiting') {
      waiting.add(replyId);
      return;
    }
    const skipped = (refs: readonly string[], reason: string) =>
      logger.warn(
        { conversationId, parentReplyId: replyId, workers: refs.length, reason },
        'worker.announce_skipped',
      );
    if (outcome === 'refused' || outcome === 'unreachable') {
      const refs = workers.map(({ ref }) => ref);
      // 不收了的不用说；叫不到她的留给下次启动
      if (outcome === 'refused') db.setTold(refs, 'refused');
      skipped(refs, outcome);
      return;
    }
    for (const [index, written] of events.entries()) {
      const { refs, event } = groups[index]!;
      if ('error' in written) {
        // 写不进去的留给下次启动
        const { type } = event.event;
        logger.error({ conversationId, type, error: written.error }, 'task.event_failed');
        skipped(refs, 'failed');
        continue;
      }
      // 什么时候算说过了见 replyListener；为它回的那次已经开始了的，再记一次也一样
      handed.set(conversationId, [
        ...(handed.get(conversationId) ?? []),
        { refs, seq: written.seq },
      ]);
      logger.info(
        { conversationId, parentReplyId: replyId, workers: refs.length },
        'worker.announced',
      );
    }
    markRead(conversationId);
  }

  /**
   * 交出去的里面，上一次说成了的回复读历史时已经读到的，记成说过了。写进历史和交出去之间有一小段，所以交出去时、回复
   * 结束时都看一次。不抛错
   */
  function markRead(conversationId: string): void {
    const to = readTo.get(conversationId) ?? 0;
    const waiting = handed.get(conversationId) ?? [];
    const read = waiting.filter(({ seq = Infinity }) => seq < to);
    if (read.length === 0) return;
    markTold(conversationId, () => read.flatMap(({ refs }) => refs));
    handed.set(
      conversationId,
      waiting.filter((item) => !read.includes(item)),
    );
  }

  /** 记成说过了。不抛错：记不进去时最多再说一遍 */
  function markTold(conversationId: string, refsOf: () => string[]): void {
    try {
      const refs = refsOf();
      if (refs.length > 0) db.setTold(refs, 'said');
    } catch (error) {
      logger.error({ conversationId, ...errorFields(error) }, 'worker.told_failed');
    }
  }

  /**
   * 后台的在面板上被中止了：写进会话，不触发。有人问起时她答得上，没人问就不提（用户定的）。她自己中止的不用写，工具的
   * 结果里有
   */
  function noteStopped(worker: WorkerRecord): void {
    const { conversationId } = worker;
    const fields = fieldsOf(worker);
    const type = 'worker-stopped';
    const task = sessionEvents
      .post(conversationId, [{ event: { type }, text: stoppedEventText(worker), mode: 'record' }])
      .then(({ outcome, events: [written] }) => {
        if (written && 'error' in written) {
          logger.error({ conversationId, type, error: written.error }, 'task.event_failed');
        }
        if (outcome !== 'delivered') {
          logger.warn({ ...fields, reason: outcome }, 'worker.note_skipped');
        }
      })
      .catch((error: unknown) => {
        logger.error({ ...fields, ...errorFields(error) }, 'worker.note_failed');
      })
      .finally(() => noting.delete(task));
    noting.add(task);
  }

  function halt(job: Job, reason: 'tool' | 'panel' | 'not_accepted'): void {
    const endedAt = now();
    db.end(job.worker.ref, endedAt, { status: 'aborted' });
    job.stopped = true;
    job.worker = { ...job.worker, status: 'aborted', endedAt };
    panel.ended(job.worker);
    if (reason === 'not_accepted') db.setTold([job.worker.ref], 'refused');
    logger.info({ ...fieldsOf(job.worker), reason }, 'worker.stopped');
    job.abort.abort(new DOMException('worker 被中止', 'AbortError'));
  }

  /** 会话不收了的，在后台执行的停掉。不抛错 */
  async function dropRefused(conversationIds: Iterable<string>): Promise<void> {
    try {
      for (const id of new Set(conversationIds)) {
        if (await sessionEvents.accepts(id)) continue;
        for (const job of inBackground(({ conversationId }) => conversationId === id)) {
          halt(job, 'not_accepted');
          tell(job.worker.replyId);
        }
      }
    } catch (error) {
      logger.error(errorFields(error), 'worker.drop_failed');
    }
  }

  function prune(): void {
    try {
      const count = db.prune(new Date(clock.now().getTime() - keepMs).toISOString());
      if (count > 0) logger.info({ count }, 'worker.pruned');
    } catch (error) {
      logger.error(errorFields(error), 'worker.prune_failed');
    }
    gists?.sweep();
    // 上面清掉的那些的文件这时没有记录了
    sweeping = saved.sweep().catch((error: unknown) => {
      logger.error(errorFields(error), 'worker_file.prune_failed');
    });
    pruneTimer = clock.setTimeout(prune, pruneIntervalMs);
  }

  // 前端连上了：等着它的现在说。正在写的可能在连上之前就问过了，等它写完再看
  const unlisten = sessionEvents.onReady(() => {
    for (const replyId of new Set([...waiting, ...telling.keys()])) {
      void Promise.resolve(telling.get(replyId)).then(() => {
        if (waiting.delete(replyId)) tell(replyId);
      });
    }
  });

  return {
    originOf(conversationId, own) {
      const reply = replies.get(conversationId);
      const batches = batchesOf(reply?.tasks);
      const inherited = batches.flat().map(({ origin }) => origin);
      const triggers = new Map(
        [...inherited.flatMap((origin) => origin.triggers), ...own].map((trigger) => [
          trigger.messageId,
          trigger,
        ]),
      );
      const tasks = (reply?.tasks ?? []).filter(
        (task) => task.event !== 'plugin' && !isWorkerEvent(task),
      );
      return {
        triggers: [...triggers.values()],
        fromTask:
          triggers.size === 0 && (tasks.length > 0 || inherited.some(({ fromTask }) => fromTask)),
        decide: decideRound(reply?.tasks, own),
        at:
          tasks.length === 0 && batches.length > 0
            ? latestOf(batches.flat()).origin.at
            : (reply?.startedAt ?? now()),
      };
    },

    async dispatch(request) {
      const { conversation, replyId, abortSignal } = request;
      // 前端读得慢时，开始的那一段可能还没经过旁听
      const reply = replies.get(conversation.id);
      if (reply) reply.replyId = replyId;
      const startedAt = now();
      let leave!: () => void;
      const waited = new Promise<'waited'>((resolve) => (leave = () => resolve('waited')));
      const timer = clock.setTimeout(leave, workerWaitMs);
      const abort = new AbortController();
      const follow = () => abort.abort(abortSignal.reason);
      if (abortSignal.aborted) follow();
      else abortSignal.addEventListener('abort', follow, { once: true });
      try {
        const store = await storage.openConversation(conversation.id);
        const job: Job = {
          worker: db.add({
            workerId: generateId(),
            conversationId: conversation.id,
            replyId,
            ...(request.toolCallId === undefined ? {} : { toolCallId: request.toolCallId }),
            origin: await timed(store, request.origin),
            instructions: request.instructions,
            startedAt,
          }),
          background: false,
          stopped: false,
          abort,
          done: Promise.resolve(),
        };
        const result = await wait(job, launch(job, store, request), waited, abortSignal);
        if (job.stopped && result.outcome !== 'background') return { outcome: 'stopped' };
        return result.outcome === 'completed'
          ? { ...result, conclusion: withFiles(result.conclusion, saved.of(job.worker.workerId)) }
          : result;
      } finally {
        clock.clearTimeout(timer);
        abortSignal.removeEventListener('abort', follow);
      }
    },

    stop(conversationId, refs) {
      const found: Job[] = [];
      const unknown: string[] = [];
      for (const text of refs) {
        const ref = parseRef(text);
        const [job] = inBackground(
          (worker) => worker.ref === ref && worker.conversationId === conversationId,
        );
        if (job) found.push(job);
        else unknown.push(ref === undefined ? text.trim() : formatRef(ref));
      }
      if (unknown.length > 0) return { ok: false, unknown: [...new Set(unknown)] };
      const stopped = [...new Set(found)];
      for (const job of stopped) halt(job, 'tool');
      for (const job of stopped) tell(job.worker.replyId);
      return { ok: true, stopped: stopped.map(({ worker }) => worker) };
    },

    panel: {
      running: panel.running,
      detail: panel.detail,
      ofReply: panel.ofReply,
      titled: panel.titled,
      stop(text) {
        const ref = parseRef(text) ?? '';
        const job = jobs.get(ref);
        if (!job || job.stopped) return { ok: false, reason: db.get(ref) ? 'ended' : 'missing' };
        halt(job, 'panel');
        if (job.background) {
          noteStopped(job.worker);
          tell(job.worker.replyId);
        }
        return { ok: true, row: panel.rowOf(job.worker) };
      },
    },

    active: (replyId) =>
      replying(replyId) || [...jobs.values()].some((job) => job.worker.replyId === replyId),

    session: {
      tail(conversationId, tools) {
        if (!tools.includes(workerToolName)) return undefined;
        const running = inBackground((worker) => worker.conversationId === conversationId);
        if (running.length === 0) return undefined;
        return workersTail(
          running.map(({ worker }) => worker),
          clock.now(),
        );
      },
      usage: (tasks) =>
        batchesOf(tasks)
          .flat()
          .reduce<Usage | undefined>((sum, { usage }) => sumUsage(sum, usage), undefined),
    },

    replyListener({ conversationId, tasks = [] }) {
      const reply: Replying = { startedAt: now(), tasks };
      replies.set(conversationId, reply);
      // 做完来说的那次回复开始了：说过了。之后这次回复出错、被中止都不重来，同任务到点。别的交出去的，要等哪次回复读历史时
      // 读到了、也说成了才算（见 markRead）
      markTold(conversationId, () =>
        batchesOf(tasks)
          .flat()
          .map(({ ref }) => ref),
      );
      return {
        chunk(chunk) {
          if (chunk.type === 'start' && chunk.messageId !== undefined) {
            reply.replyId = chunk.messageId;
          }
        },
        end(reach) {
          if (replies.get(conversationId) === reply) replies.delete(conversationId);
          if (reach?.said) {
            readTo.set(conversationId, reach.seq);
            markRead(conversationId);
          }
          if (reply.replyId !== undefined) tell(reply.replyId);
        },
      };
    },

    settingsChanged: () =>
      dropRefused(inBackground(() => true).map(({ worker }) => worker.conversationId)),

    async start() {
      prune();
      for (const worker of unfinished) {
        if (db.end(worker.ref, now(), { status: 'voided' })) {
          logger.warn(fieldsOf(worker), 'worker.voided');
        }
      }
      // 没转到过后台的（回复里还在等的）tell 不管
      for (const replyId of new Set([...untold, ...unfinished.map((worker) => worker.replyId)])) {
        tell(replyId);
      }
      await Promise.all(telling.values());
    },

    close() {
      closing = true;
      unlisten();
      if (pruneTimer !== undefined) clock.clearTimeout(pruneTimer);
      panel.close();
      for (const job of inBackground(() => true)) {
        job.abort.abort(shutdownReason());
      }
    },

    async settled() {
      await Promise.allSettled([...jobs.values()].map(({ done }) => done));
      await Promise.all([...telling.values(), ...noting, processes.close()]);
      await sweeping;
    },
  };
}
