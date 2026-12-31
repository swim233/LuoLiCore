import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  createRequestRecorder,
  modelFetch,
  openRequestLog,
  startRequestLogCleanup,
  type FileStore,
  type Logger,
  type RequestLog,
  type RequestRecorder,
  type Secrets,
} from '../core/index.js';
import { SettingsApplyError, type Settings } from './settings/settings.js';

/** 请求记录开没开、保留几天（0 为永久保留） */
export type RequestLogState = { enabled: boolean; retentionDays: number };

/** 准备好的一次切换：生效或放弃，二者只调一个 */
export type RequestLogChange = {
  /** 生效：接上或断开记录的那一层、改保留天数。不抛错（出错只记日志） */
  commit(): Promise<void>;
  /** 放弃：准备时打开的数据库关掉，别的都没动 */
  abort(): void;
};

export type RequestLogging = {
  /**
   * 交给 createModel 的 fetch，固定的一层：每次请求时看请求记录此刻开没开，开着经记录的那一层，
   * 关着直接发。开关请求记录不用重建模型对象
   */
  fetch: typeof globalThis.fetch;
  /** 此刻的开关和保留天数 */
  state(): RequestLogState;
  /**
   * 运行中切换（ADR-0016）：要打开时在这里先打开数据库，打不开抛错（消息里带着路径），什么都没变；
   * 返回生效、放弃两个口子。和现在一样时返回 undefined。一次只准备一个（调用方排成一串）
   */
  prepare(next: RequestLogState): RequestLogChange | undefined;
  /** 退出时调用：不再记新的请求，等已经开始的写入完成，停止定时清理，关闭数据库 */
  close(): Promise<void>;
};

/** 开着时：数据库、记录的那一层、定时清理（保留天数为 0 时没有） */
type Active = {
  log: RequestLog;
  recorder: RequestRecorder;
  cleanup?: { stop(): Promise<void> };
};

/**
 * 请求记录（ADR-0008）：建目录、打开数据库、包住 provider 的 fetch，保留天数不为 0 时立即清理一次、
 * 之后每天一次。关着时什么也不打开。启动时日志记一条 requests.open；打开失败时抛错，消息里带着
 * 数据库路径。运行中能开、关、改保留天数（prepare）
 */
export function openRequestLogging({
  path,
  state: initial,
  fileStore,
  logger,
  secrets,
  fetch: baseFetch = modelFetch,
}: {
  /** 数据库的路径（启动项，LUOLI_REQUESTS_DB） */
  path: string;
  /** 启动时的开关和保留天数 */
  state: RequestLogState;
  /** 会话用的文件存储：请求里的图片对上它的就只存引用 */
  fileStore: FileStore;
  logger: Logger;
  /** 出现在错误内容里时抹掉的秘密（API key 等），与日志同一份 */
  secrets: Pick<Secrets, 'redact'>;
  /** 实际发请求的 fetch，默认 modelFetch；测试用 */
  fetch?: typeof globalThis.fetch;
}): RequestLogging {
  let state = initial;
  let active: Active | undefined;
  let closed = false;

  const open = (retentionDays: number): RequestLog => {
    try {
      mkdirSync(dirname(path), { recursive: true });
      return openRequestLog({ path, fileStore, retentionDays });
    } catch (error) {
      throw new Error(`无法打开请求记录数据库（${path}）：${(error as Error).message}`, {
        cause: error,
      });
    }
  };
  const cleanupOf = (log: RequestLog, retentionDays: number) =>
    retentionDays > 0 ? startRequestLogCleanup(log, { logger }) : undefined;
  const attach = (log: RequestLog, retentionDays: number): Active => ({
    log,
    recorder: createRequestRecorder({ log, logger, secrets, fetch: baseFetch }),
    cleanup: cleanupOf(log, retentionDays),
  });
  /** 断开以后：等已经开始的写入完成，停掉定时清理，关数据库 */
  const shut = async ({ log, recorder, cleanup }: Active) => {
    await recorder.stop();
    await cleanup?.stop();
    log.close();
  };

  if (state.enabled) {
    active = attach(open(state.retentionDays), state.retentionDays);
    logger.info({ enabled: true, retentionDays: state.retentionDays, path }, 'requests.open');
  } else {
    logger.info({ enabled: false }, 'requests.open');
  }

  return {
    fetch: (input, init) => (active ? active.recorder.fetch : baseFetch)(input, init),
    state: () => state,
    prepare(next) {
      if (closed) throw new Error('请求记录已关闭');
      if (next.enabled === state.enabled && next.retentionDays === state.retentionDays) {
        return undefined;
      }
      // 关 → 开：先打开（可能失败），生效时才接上
      if (next.enabled && !active) {
        const log = open(next.retentionDays);
        return {
          async commit() {
            state = next;
            active = attach(log, next.retentionDays);
            logger.info(
              { enabled: true, retentionDays: next.retentionDays, path },
              'requests.open',
            );
          },
          abort: () => log.close(),
        };
      }
      // 开 → 关：断开以后新的请求直接发；正在写的写完再关
      if (!next.enabled && active) {
        const closing = active;
        return {
          async commit() {
            state = next;
            active = undefined;
            try {
              await shut(closing);
            } catch (error) {
              logger.error({ error: (error as Error).message }, 'requests.close_failed');
            }
            logger.info({}, 'requests.close');
          },
          abort() {},
        };
      }
      // 开着、改保留天数：马上按新的算，重新开始定时清理（不为 0 时立即清理一次）
      if (active) {
        const current = active;
        return {
          async commit() {
            state = next;
            await current.cleanup?.stop();
            current.log.setRetentionDays(next.retentionDays);
            current.cleanup = cleanupOf(current.log, next.retentionDays);
            logger.info({ retentionDays: next.retentionDays }, 'requests.retention');
          },
          abort() {},
        };
      }
      // 关着、改保留天数：只记下，打开时用
      return {
        async commit() {
          state = next;
        },
        abort() {},
      };
    },
    async close() {
      closed = true;
      if (!active) return;
      const closing = active;
      active = undefined;
      await shut(closing);
    },
  };
}

/**
 * 请求记录跟着设置开、关、改保留天数（ADR-0016）：每次修改先准备（要打开时先打开，打不开就什么都不存，
 * 回「请求记录打开失败」），写好设置文件以后生效，写文件失败时把刚打开的关掉。返回不再跟着的函数
 */
export function followRequestLog(
  settings: Pick<Settings, 'addEffect'>,
  logging: Pick<RequestLogging, 'prepare'>,
): () => void {
  return settings.addEffect((after) => {
    try {
      return logging.prepare({
        enabled: after.LUOLI_REQUEST_LOG,
        retentionDays: after.LUOLI_REQUEST_LOG_DAYS,
      });
    } catch (error) {
      throw new SettingsApplyError('请求记录打开失败', error);
    }
  });
}
