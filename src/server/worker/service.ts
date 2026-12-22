import {
  runWorker,
  type ConversationSettingsSource,
  type FileStore,
  type InstalledTool,
  type Logger,
  type PromptSource,
  type Storage,
  type ToolContext,
  type WorkerResult,
} from '../../core/index.js';
import { sendFileToolNames } from '../send-files/tools.js';

// 做 worker 的那一层：给它配工具和设置，交给核心去做（runWorker），退出时等还在收尾的结束

export const workerToolName = 'run_worker';

/** 一个 worker 的总时限（毫秒） */
export const workerTimeoutMs = 600_000;

/** worker 没有的工具：不能再派 worker；往会话里发东西归洛璃 */
const withheld: ReadonlySet<string> = new Set([workerToolName, ...sendFileToolNames]);

/** 派一个 worker：谁派的（会话、回复、触发者、那次回复不带的工具）照工具上下文里的给 */
export type WorkerRequest = Pick<ToolContext, 'replyId' | 'triggers' | 'removedTools'> & {
  conversation: ToolContext['conversation'] & { id: string };
  instructions: string;
  /** 派它的那次工具调用的中止信号：回复被中止时跟着中止 */
  abortSignal: AbortSignal;
};

export type Workers = {
  /** 做一个 worker，做完才返回；从不因为模型、工具出错而抛出 */
  run(request: WorkerRequest): Promise<WorkerResult>;
  /** 等还没结束的都结束（回复被中止以后，它派的 worker 还要一小会儿收尾、记账） */
  settled(): Promise<void>;
};

export function createWorkers({
  storage,
  prompts,
  settings,
  fileStore,
  logger,
}: {
  storage: Pick<Storage, 'openConversation'>;
  prompts: PromptSource;
  /** 和会话同一个设置来源：开始时取一份，模型、重试、超时、此刻她能用的工具都照它 */
  settings: ConversationSettingsSource;
  fileStore: FileStore;
  logger: Logger;
}): Workers {
  const running = new Set<Promise<WorkerResult>>();

  async function run({ removedTools = [], ...request }: WorkerRequest): Promise<WorkerResult> {
    const current = settings();
    const removed = new Set([...current.disabledTools, ...removedTools]);
    const tools = (current.tools ?? []).filter(
      ({ definition: { name } }: InstalledTool) => !removed.has(name) && !withheld.has(name),
    );
    return runWorker({
      ...request,
      store: await storage.openConversation(request.conversation.id),
      settings: current,
      prompts,
      tools,
      timeoutMs: workerTimeoutMs,
      fileStore,
      logger,
    });
  }

  return {
    run(request) {
      const worker = run(request);
      running.add(worker);
      const forget = () => running.delete(worker);
      worker.then(forget, forget);
      return worker;
    },
    async settled() {
      await Promise.allSettled(running);
    },
  };
}
