import type { FileStore, Logger } from '../core/index.js';
import type { AvatarEvent } from './types.js';
import { fileSrc } from './views.js';
import type { AvatarRecord, WebState } from './web-state.js';

// 头像（面板用）：群的、私聊对方的、群里发言人的。和平台无关：前端（现在只有 Telegram）见到一个对象时报告一声，
// 什么时候去取、排队、存文件、记进 web.db、告诉面板都在这里；去平台取一次的办法由前端接上来时给（connect）。
// 只在开着网页服务时有（web.db 也只在那时打开）

/** 一个有头像的对象：群（会话本身），或人（私聊的对方、群里的发言人）。id 是平台里的 id */
export type AvatarSubject = { kind: 'group' | 'person'; id: string };

/**
 * 前端报告的事：seen 见到了（来了它的新消息）；changed 平台说它换了头像（群换头像的服务消息）；
 * removed 平台说它删了头像
 */
export type AvatarChange = 'seen' | 'changed' | 'removed';

/**
 * 去平台取一次的结果：没有头像（没设、对 bot 隐藏了）；或者有，带平台给的唯一标识（没变就不下载）、媒体类型
 * 和下载的办法。取不到（请求失败）时抛错
 */
export type FetchedAvatar =
  | { kind: 'none' }
  | { kind: 'found'; key: string; mediaType: string; download: () => Promise<Uint8Array> };

/** 去平台取一个对象的头像 */
export type AvatarFetch = (subject: AvatarSubject) => Promise<FetchedAvatar>;

/** 前端报告见到了谁；马上返回，不等取头像 */
export type AvatarReport = (subject: AvatarSubject, change: AvatarChange) => void;

/** 什么时候再取（毫秒） */
export type AvatarTimings = {
  /** 人：离上次取超过这么久、又有他的新消息时重取 */
  personRefreshMs: number;
  /** 群：离上次取超过这么久、群里又有新消息时重取（错过了换头像的服务消息也能补上） */
  groupRefreshMs: number;
  /** 取失败以后，至少隔这么久、又见到时才再试 */
  retryMs: number;
};

const defaultAvatarTimings: Readonly<AvatarTimings> = Object.freeze({
  personRefreshMs: 24 * 3_600_000,
  groupRefreshMs: 7 * 24 * 3_600_000,
  retryMs: 3_600_000,
});

export type Avatars = ReturnType<typeof createAvatars>;

/**
 * 头像的服务。规矩：
 * - 还没取过的对象，见到就取；人离上次取超过一天、群超过七天，又见到时重取；上次失败了的，隔一小时以后见到才再试。
 * - 平台说换了头像：不看时间，重取；说删了：直接记成没有，不发请求。
 * - 同一时刻只取一个，排队。同一个对象已经在队里时，再见到、再说换了都不再排（排着的那项取到的就是最新的）；
 *   正在取时说换了，再排一次（这次可能取在换之前），再见到不排；删了总是排，并且先把它前面排着的拿掉。
 * - 唯一标识和上次的一样时不下载，只记下这次取过的时间。取失败只记日志，以前的头像留着。
 * - 显示的头像变了（有了、换了、没了）才调 onUpdate。
 * report 只做一次按主键的查找（web.db，同步）和几次内存里的查找，处理消息的路上不等取头像
 */
export function createAvatars({
  webState,
  fileStore,
  logger,
  onUpdate,
  now = () => new Date(),
  timings = defaultAvatarTimings,
}: {
  webState: Pick<WebState, 'avatar' | 'avatars' | 'putAvatar' | 'forgetAvatars'>;
  fileStore: Pick<FileStore, 'save'>;
  logger: Logger;
  /** 显示的头像变了；出错只记日志 */
  onUpdate?: (update: AvatarEvent) => void;
  /** 测试里换成假的时钟 */
  now?: () => Date;
  timings?: AvatarTimings;
}) {
  type Job = { platform: string; subject: AvatarSubject; change: AvatarChange };
  const fetchers = new Map<string, AvatarFetch>();
  const queue: Job[] = [];
  // 在队里的 seen、changed（平台:id）：再见到、再说换了都不再排
  const pending = new Set<string>();
  // 正在取的那一个：再见到不再排，说换了照排（这次可能取在换之前）
  let current: string | undefined;
  let draining = false;
  let running: Promise<void> = Promise.resolve();
  let closing = false;

  const keyOf = (platform: string, id: string) => `${platform}:${id}`;

  /** 见到时要不要取：没取过；上次失败、隔够了；上次成功（或没有头像）、离上次超过刷新的间隔 */
  function due(record: AvatarRecord | undefined, kind: AvatarSubject['kind']): boolean {
    if (!record) return true;
    const elapsed = now().getTime() - Date.parse(record.checkedAt);
    if (record.failed) return elapsed >= timings.retryMs;
    return elapsed > (kind === 'person' ? timings.personRefreshMs : timings.groupRefreshMs);
  }

  function report(platform: string, subject: AvatarSubject, change: AvatarChange): void {
    if (closing) return;
    try {
      const key = keyOf(platform, subject.id);
      if (change === 'removed') {
        // 删了：它前面排着的（还没取）作废，拿掉；之后再说换了的排在它后面，取到的才是最新的
        for (let at = queue.length - 1; at >= 0; at--) {
          if (keyOf(queue[at]!.platform, queue[at]!.subject.id) === key) queue.splice(at, 1);
        }
        pending.delete(key);
        queue.push({ platform, subject, change });
      } else {
        if (pending.has(key) || (current === key && change === 'seen')) return;
        if (change === 'seen' && !due(webState.avatar(platform, subject.id), subject.kind)) return;
        pending.add(key);
        queue.push({ platform, subject, change });
      }
      drain();
    } catch (error) {
      logger.error(
        { platform, kind: subject.kind, error: describe(error) },
        'avatar.report_failed',
      );
    }
  }

  /** 队里有活、还没在干时开始干：一个一个取，取完队里的为止 */
  function drain(): void {
    if (draining) return;
    draining = true;
    running = (async () => {
      try {
        while (!closing) {
          const job = queue.shift();
          if (!job) break;
          const key = keyOf(job.platform, job.subject.id);
          if (job.change !== 'removed') pending.delete(key);
          current = key;
          try {
            await run(job);
          } catch (error) {
            logger.error(
              { platform: job.platform, kind: job.subject.kind, error: describe(error) },
              'avatar.failed',
            );
          } finally {
            current = undefined;
          }
        }
      } finally {
        draining = false;
      }
    })();
  }

  async function run({ platform, subject, change }: Job): Promise<void> {
    const previous = webState.avatar(platform, subject.id);
    const base = { platform, id: subject.id, kind: subject.kind };
    if (change === 'removed') {
      save({ ...base, checkedAt: now().toISOString(), failed: false }, previous);
      return;
    }
    const fetch = fetchers.get(platform);
    if (!fetch) return;
    let next: AvatarRecord;
    try {
      const fetched = await fetch(subject);
      if (closing) return;
      if (fetched.kind === 'none') {
        next = { ...base, checkedAt: now().toISOString(), failed: false };
      } else if (previous?.file !== undefined && previous.key === fetched.key) {
        // 没换：不下载
        next = { ...previous, ...base, checkedAt: now().toISOString(), failed: false };
      } else {
        const data = await fetched.download();
        if (closing) return;
        const file = await fileStore.save({ data, mediaType: fetched.mediaType });
        if (closing) return;
        next = { ...base, file, key: fetched.key, checkedAt: now().toISOString(), failed: false };
      }
    } catch (error) {
      // 退出时连接池关掉，进行中的那次以出错结束：不算失败
      if (closing) return;
      logger.warn(
        { platform, kind: subject.kind, id: subject.id, error: describe(error) },
        'avatar.fetch_failed',
      );
      // 以前的头像留着，只记下这次失败的时间
      next = {
        ...base,
        ...(previous?.file === undefined ? {} : { file: previous.file, key: previous.key }),
        checkedAt: now().toISOString(),
        failed: true,
      };
    }
    save(next, previous);
  }

  /** 记下新的记录；显示的文件变了时告诉面板 */
  function save(next: AvatarRecord, previous: AvatarRecord | undefined): void {
    webState.putAvatar(next);
    if (next.file === previous?.file) return;
    logger.info(
      { platform: next.platform, kind: next.kind, id: next.id, avatar: next.file ? 'set' : 'none' },
      'avatar.updated',
    );
    try {
      onUpdate?.({
        platform: next.platform,
        id: next.id,
        ...(next.file === undefined ? {} : { src: fileSrc(next.file) }),
      });
    } catch (error) {
      logger.error({ platform: next.platform, error: describe(error) }, 'avatar.notify_failed');
    }
  }

  return {
    /**
     * 前端接上来：给出去平台取一次的办法，拿回报告见到了谁的函数（见 AvatarReport）。同一个平台再接一次时
     * 换成新的办法
     */
    connect(platform: string, fetch: AvatarFetch): AvatarReport {
      fetchers.set(platform, fetch);
      return (subject, change) => report(platform, subject, change);
    },

    /**
     * 要列出这些对象了（面板取名单，照给的先后）：当作见到了，但只取前 limit 个该取的，别的等下一次。
     * 出错只记日志
     */
    request(platform: string, subjects: readonly AvatarSubject[], limit: number): void {
      try {
        subjects
          .filter(({ kind, id }) => due(webState.avatar(platform, id), kind))
          .slice(0, limit)
          .forEach(({ kind, id }) => report(platform, { kind, id }, 'seen'));
      } catch (error) {
        logger.error({ platform, error: describe(error) }, 'avatar.request_failed');
      }
    },

    /** 去掉这一种对象里 id 不在 keep 里的记录；图片文件留着：按内容去重，不知道别处用没用。出错只记日志 */
    forget(platform: string, kind: AvatarSubject['kind'], keep: Iterable<string>): void {
      try {
        webState.forgetAvatars(platform, kind, keep);
      } catch (error) {
        logger.error({ platform, kind, error: describe(error) }, 'avatar.forget_failed');
      }
    },

    /** 一个对象此刻显示的头像（取文件的地址）；没有时为 undefined */
    src(platform: string, id: string): string | undefined {
      const file = webState.avatar(platform, id)?.file;
      return file === undefined ? undefined : fileSrc(file);
    },

    /** 有头像的全部对象：平台 → 平台里的 id → 取文件的地址 */
    all(): Record<string, Record<string, string>> {
      const result: Record<string, Record<string, string>> = {};
      for (const { platform, id, file } of webState.avatars()) {
        if (file === undefined) continue;
        (result[platform] ??= {})[id] = fileSrc(file);
      }
      return result;
    },

    /** 不再收报告，清掉队里的；正在取的那一个取完也不记（见 settled） */
    close(): void {
      closing = true;
      queue.length = 0;
      pending.clear();
    },

    /** 正在取的那一个结束（退出时在关 web.db 之前等它；测试里等队里的取完） */
    settled(): Promise<void> {
      return running;
    },
  };
}

/** 日志里的错误：类型和说法（平台的错误说法里没有下载地址；日志那一层另外再抹一遍 token） */
function describe(error: unknown): { type?: string; message: string } {
  return error instanceof Error
    ? { type: error.name, message: error.message }
    : { message: String(error) };
}
