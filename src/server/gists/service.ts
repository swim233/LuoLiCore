import {
  generateGist,
  parseRef,
  type GistResult,
  type GistSettings,
  type Logger,
  type PromptSource,
  type Storage,
  type Task,
} from '../../core/index.js';
import { cut } from '../clip.js';
import { systemClock, type Clock } from '../clock.js';
import type { LiveTask } from '../types.js';
import type { WorkerRecord, WorkersDb } from '../worker/workers-db.js';
import { titleLimit } from './limits.js';
import type { GistQueue } from './queue.js';
import type { GistKey, GistKind, GistStore } from './store.js';

// 任务的标题、worker 的标题和摘要：在后台让模型概括任务内容、工作说明、结论（核心的 generateGist），存在 web.db 里
// （store.ts），只给面板看，不进 prompt。没开网页服务时没有这一层。会话的标题另有一套规矩（见 titles.ts），只和这里合用
// 一个队。
//
// 任务由谁建、由谁改都从存储的写入通知里看到（taskChanged），worker 由做 worker 的那一层来叫（dispatched、completed）。
// 任务内容改了时不用在这里去掉旧标题：读的时候要给原文，对不上就读不出来

/** 每一种大约几个字以内；原文最多交前多少个字符（任务内容本来就短，到不了） */
const rules: Record<GistKind, { limit: number; maxSourceChars: number }> = {
  'task-title': { limit: titleLimit, maxSourceChars: 2000 },
  'worker-title': { limit: titleLimit, maxSourceChars: 2000 },
  'worker-summary': { limit: 50, maxSourceChars: 4000 },
};

/** 没有生成出来的，隔多久再试（毫秒） */
const retryMs = 60_000;

export type Gists = {
  /** 触发回复的任务、worker 事件的标题；插件的没有 */
  titleOf(task: Pick<LiveTask, 'id' | 'ref' | 'action' | 'event'>): string | undefined;
  taskTitle(task: Pick<Task, 'id' | 'action'>): string | undefined;
  /** 按编号，认得出的写法都行；没有、清理掉了的 worker 为 undefined */
  workerTitle(ref: string): string | undefined;
  /** worker 的那一行里的两项，有的才写 */
  ofWorker(worker: WorkerRecord): { title?: string; summary?: string };
  /** 新建、改动了一个任务 */
  taskChanged(taskId: number): void;
  /** 派出了一个 worker：生成标题 */
  dispatched(worker: WorkerRecord): void;
  /** 一个 worker 正常做完了：生成摘要。结论本来就短时当场就有 */
  completed(worker: WorkerRecord): void;
  /** worker 的记录清理过了：它们的标题、摘要跟着去掉 */
  sweep(): void;
  /** 网页服务开好以后调一次：补还在进行的任务的标题，上次没生成完的 worker 的 */
  start(): Promise<void>;
  /** 中止进行中的并等它们收尾；之后做完的 worker 只记下要生成，留给下次启动 */
  close(): Promise<void>;
};

/** 要生成的一个：正在请求、排着队，或者等着再试 */
type Job = {
  key: GistKey;
  source: string;
  conversationId: string;
  abort: AbortController;
  retry?: unknown;
};

/** 不用请求：只有一行，已经在字数以内 */
const fits = (source: string, limit: number) => {
  const text = source.trim();
  return !/[\r\n]/.test(text) && [...text].length <= limit;
};

const nameOf = ({ kind, id }: GistKey) => `${kind}:${id}`;
const taskKey = (id: number): GistKey => ({ kind: 'task-title', id: String(id) });

/**
 * 见文件开头。没有生成出来（出错、超时、没有主题）时隔 1 分钟再试，次数存着；被 close 中止的不算一次。出什么错都只记
 * 日志，不影响任务、worker 和面板
 */
export function createGists({
  store,
  storage,
  workersDb,
  prompts,
  settings,
  queue,
  logger,
  taskTitled,
  previewChanged,
  workerChanged,
  clock = systemClock,
}: {
  store: GistStore;
  storage: Pick<Storage, 'openConversation' | 'getTask' | 'listTasks'>;
  workersDb: Pick<WorkersDb, 'get' | 'refs'>;
  prompts: PromptSource;
  /** 每次请求开始时取一份 */
  settings: () => GistSettings;
  queue: GistQueue;
  logger: Logger;
  /** 任务的标题有了：让任务列表的那一行重新推一次 */
  taskTitled: (task: { conversationId: string; taskId: number }) => void;
  /** 会话列表的那一行可能变了：预览里也有标题，最后一条是说它的事件时 */
  previewChanged: (conversationId: string) => void;
  /** worker 的标题、摘要有了：推它的那一行 */
  workerChanged: (ref: string) => void;
  clock?: Clock;
}): Gists {
  const jobs = new Map<string, Job>();
  const running = new Set<Promise<void>>();
  let closing = false;

  const fieldsOf = ({
    key: { kind, id },
    conversationId,
  }: Pick<Job, 'key' | 'conversationId'>) => ({
    conversationId,
    gist: kind,
    ...(kind === 'task-title' ? { taskId: Number(id) } : { ref: id }),
  });

  function failed(fields: object, error: unknown): void {
    logger.error(
      {
        ...fields,
        error: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
      },
      'gist.failed',
    );
  }

  /** 读一个；读不了时当作没有 */
  function read(key: GistKey, source: string): string | undefined {
    try {
      return store.text(key, source);
    } catch (error) {
      failed({ gist: key.kind }, error);
      return undefined;
    }
  }

  function workerTitle(text: string): string | undefined {
    try {
      const ref = parseRef(text);
      const worker = ref === undefined ? undefined : workersDb.get(ref);
      return worker && store.text({ kind: 'worker-title', id: worker.ref }, worker.instructions);
    } catch (error) {
      failed({ gist: 'worker-title' }, error);
      return undefined;
    }
  }

  function drop(job: Job): void {
    jobs.delete(nameOf(job.key));
    clock.clearTimeout(job.retry);
    job.abort.abort();
  }

  /** 要有这一个：已经有了、正在生成、试完了的不动；照别的原文的作废，重新来 */
  function want({ key, source, conversationId }: Pick<Job, 'key' | 'source' | 'conversationId'>) {
    try {
      const current = jobs.get(nameOf(key));
      if (current?.source === source) return;
      if (current) drop(current);
      if (fits(source, rules[key.kind].limit)) {
        // 原文就够短：标题不用有，面板显示原文；结论直接当摘要
        if (key.kind !== 'worker-summary') store.remove(key);
        else if (store.begin(key, source) > 0) store.finish(key, source, source.trim());
        return;
      }
      if (store.begin(key, source) === 0 || closing) return;
      const job: Job = { key, source, conversationId, abort: new AbortController() };
      jobs.set(nameOf(key), job);
      enqueue(job);
    } catch (error) {
      failed(fieldsOf({ key, conversationId }), error);
    }
  }

  function enqueue(job: Job): void {
    const done = queue(() => attempt(job))
      .catch((error: unknown) => {
        // 写不进 web.db：次数没变，也不隔 1 分钟再试；等这个任务又有改动（只改时间、触发也算），或者下次启动
        jobs.delete(nameOf(job.key));
        failed(fieldsOf(job), error);
      })
      .finally(() => running.delete(done));
    running.add(done);
  }

  async function attempt(job: Job): Promise<void> {
    const { key, source, conversationId, abort } = job;
    if (abort.signal.aborted) return;
    const { limit, maxSourceChars } = rules[key.kind];
    let result: GistResult;
    try {
      result = await generateGist({
        conversationId,
        store: await storage.openConversation(conversationId),
        text: cut(source, maxSourceChars),
        limit,
        prompts,
        settings: settings(),
        logger,
        logFields: fieldsOf(job),
        abortSignal: abort.signal,
      });
    } catch (error) {
      // 打不开会话、取不到设置（generateGist 从不抛错）：也算试过一次
      failed(fieldsOf(job), error);
      result = { outcome: 'failed' };
    }
    // 中止的不算一次：退出，或者内容改了、任务取消了，已经不要它了
    if (abort.signal.aborted) return;
    if (result.outcome === 'titled') {
      jobs.delete(nameOf(key));
      if (store.finish(key, source, result.text)) announce(job);
    } else if (store.miss(key, source) > 0) {
      job.retry = clock.setTimeout(() => enqueue(job), retryMs);
    } else {
      jobs.delete(nameOf(key));
    }
  }

  /** 推给面板 */
  function announce({ key: { kind, id }, conversationId }: Job): void {
    if (kind === 'task-title') taskTitled({ conversationId, taskId: Number(id) });
    else workerChanged(id);
    if (kind !== 'worker-summary') previewChanged(conversationId);
  }

  function lookAt(task: Task): void {
    const key = taskKey(task.id);
    if (task.status === 'active') {
      want({ key, source: task.action, conversationId: task.conversationId });
    } else if (task.status === 'cancelled') {
      // 触发完了的接着生成：时间线里还有说它的事件
      const job = jobs.get(nameOf(key));
      if (job) drop(job);
    }
  }

  const gists: Gists = {
    titleOf({ id, ref, action, event }) {
      if (event === 'plugin') return undefined;
      if (event === 'worker' || event === 'worker-voided') return workerTitle(ref);
      return gists.taskTitle({ id, action });
    },
    taskTitle: ({ id, action }) => read(taskKey(id), action),
    workerTitle,
    ofWorker({ ref, instructions, status, result }) {
      const title = read({ kind: 'worker-title', id: ref }, instructions);
      const summary =
        status === 'completed' && result !== undefined
          ? read({ kind: 'worker-summary', id: ref }, result)
          : undefined;
      return { ...(title ? { title } : {}), ...(summary ? { summary } : {}) };
    },
    taskChanged(taskId) {
      // 正在退出的不管：任务都在主库里，下次启动会补
      storage
        .getTask(taskId)
        .then((task) => {
          if (task && !closing) lookAt(task);
        })
        .catch((error: unknown) => failed({ gist: 'task-title', taskId }, error));
    },
    dispatched({ ref, instructions, conversationId }) {
      want({ key: { kind: 'worker-title', id: ref }, source: instructions, conversationId });
    },
    completed({ ref, status, result, conversationId }) {
      if (status !== 'completed' || result === undefined) return;
      want({ key: { kind: 'worker-summary', id: ref }, source: result, conversationId });
    },
    sweep() {
      try {
        store.keepWorkers(workersDb.refs());
      } catch (error) {
        failed({}, error);
      }
    },
    async start() {
      try {
        const active = await storage.listTasks({ status: 'active' });
        if (closing) return;
        for (const task of active) lookAt(task);
        for (const { kind, id } of store.pending()) {
          const worker = kind === 'task-title' ? undefined : workersDb.get(id);
          if (!worker) continue;
          if (kind === 'worker-title') gists.dispatched(worker);
          else gists.completed(worker);
        }
      } catch (error) {
        failed({}, error);
      }
    },
    async close() {
      closing = true;
      for (const job of [...jobs.values()]) drop(job);
      await Promise.all(running);
    },
  };
  return gists;
}
