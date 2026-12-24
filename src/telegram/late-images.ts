import type { FileStore, Logger, Message, Storage } from '../core/index.js';
import type { DownloadFailure } from './adapter.js';
import type { Clock } from './arrivals.js';
import type { BotConversation, OpenConversation } from './bot.js';
import type { TelegramSettings } from './config.js';
import {
  checkImage,
  checkMotion,
  defaultTiming,
  downloadClock,
  fetchOnce,
  loadMotion,
  waitAfter,
  type Attempts,
  type Download,
  type DownloadHealth,
  type DownloadTiming,
  type ImageRef,
  type LateFile,
  type MotionRef,
  type Tried,
} from './images.js';
import { isAllowedChat } from './message.js';
import type { LateRow, TelegramDb } from './telegram-db.js';

/* 记下消息时没下载到的图片、贴纸的原文件，在后台接着试，拿到了补进那条消息（怎么放由核心管，见核心的 fill.ts）。
   - 一轮：第一次失败以后最多再试 retries 次，每次隔的时间翻倍；一轮都不成，从第一次失败起每过一天再来一轮，最多三轮，
     之后占位留着，不再试。停机、断开期间错过的，恢复以后接着做，错过几轮也只补一轮。
   - 连不上 Telegram 时不试，也不算次数。Telegram 让等一会儿（429）时，全部等着。
   - 同时最多两个；启动时已经到时间的一个个来，不和刚启动时别的事挤在一起。
   另管贴纸存在文件存储的哪里：同一张贴纸不重复下载。 */

/** 同时最多下载几个 */
const concurrency = 2;

/** 库读不了、写不了时，停这么久再接着，免得同一个一直重来 */
const brokenPauseMs = 60_000;

/** 不再试的原因：下载的、内容不对的，消息不在了、移出了上下文，会话不在白名单里了，别的错误 */
type GiveUpReason =
  DownloadFailure['reason'] | 'mismatch' | 'message-gone' | 'dismissed' | 'not-allowed' | 'error';

type Failure = Omit<DownloadFailure, 'reason'> & { reason: GiveUpReason };

export type LateImages = ReturnType<typeof createLateImages>;

export function createLateImages({
  db,
  storage,
  fileStore,
  open,
  download,
  health,
  settings,
  connected,
  logger,
  clock = downloadClock,
  timing: overrides,
}: {
  db: TelegramDb;
  storage: Pick<Storage, 'findConversation' | 'openConversation'>;
  /** 取以前存下的贴纸；没有时每次都下载 */
  fileStore?: Pick<FileStore, 'read'>;
  open: OpenConversation;
  download: Download;
  /** 和接收共用：这里补到了，接收就知道网络好了 */
  health?: DownloadHealth;
  settings: () => Pick<TelegramSettings, 'chats' | 'users'>;
  /** 此刻连得上 Telegram：最近一次拉取成功 */
  connected: () => boolean;
  logger: Logger;
  clock?: Clock;
  timing?: Partial<DownloadTiming>;
}) {
  const timing = { ...defaultTiming, ...overrides };
  // 正在下载的，按库里的 id
  const running = new Map<number, Promise<void>>();
  const stopping = new AbortController();
  // 什么时候开始的；还没开始时没有
  let startedAt: number | undefined;
  // 在这之前都等着
  let pausedUntil = 0;
  let cancelTimer = () => {};

  /** 到时间的开始下载，没到的排一个计时 */
  function pump(): void {
    cancelTimer();
    if (startedAt === undefined || stopping.signal.aborted || !connected()) return;
    try {
      startDue(startedAt);
    } catch (error) {
      logger.error({ error: describe(error) }, 'telegram.late_image_failed');
      cancelTimer = clock.later(pump, brokenPauseMs);
    }
  }

  function startDue(begun: number): void {
    for (;;) {
      const now = clock.now();
      const waiting = db.late().filter(({ id }) => !running.has(id));
      const due = waiting.filter(({ nextAt }) => Math.max(nextAt, pausedUntil) <= now);
      const next = due.find(({ nextAt }) => running.size === 0 || nextAt > begun);
      if (next && running.size < concurrency) {
        run(next);
        continue;
      }
      // 到时间了还没开始的，等正在下载的做完再看
      const later = waiting.filter((row) => !due.includes(row));
      if (later.length > 0) {
        const at = Math.max(Math.min(...later.map(({ nextAt }) => nextAt)), pausedUntil);
        cancelTimer = clock.later(pump, at - now);
      }
      return;
    }
  }

  function run(row: LateRow): void {
    const work = attempt(row)
      .catch((error: unknown) => {
        if (stopping.signal.aborted) return;
        // 文件存储、数据库出错：同没下载到
        logger.error({ ...fieldsOf(row), error: describe(error) }, 'telegram.late_image_failed');
        failed(row, { reason: 'error', retry: true });
      })
      .catch((error: unknown) => {
        pausedUntil = clock.now() + brokenPauseMs;
        logger.error({ ...fieldsOf(row), error: describe(error) }, 'telegram.late_image_failed');
      })
      .finally(() => {
        running.delete(row.id);
        pump();
      });
    running.set(row.id, work);
  }

  async function attempt(row: LateRow): Promise<void> {
    const { file } = row;
    const target = await targetOf(row);
    if ('refused' in target) return giveUp(row, { reason: target.refused });
    const got = await fetch(file.kind === 'image' ? file.image : file.motion);
    if ('failure' in got) {
      const { reason, retryAfterMs } = got.failure;
      // 断开了：等连上再说，不算这一次
      if ((reason === 'timeout' || reason === 'network') && !connected()) return;
      if (retryAfterMs) pausedUntil = clock.now() + retryAfterMs;
      return failed(row, got.failure);
    }
    const conversation = await open(target.conversationId, { checkIdleOnCreate: false });
    try {
      if (file.kind === 'image') await fillImage(row, file, got.data, conversation);
      else await fillMotion(row, file.motion, got.data, conversation);
    } finally {
      await conversation.close();
    }
  }

  const fetch = (file: ImageRef | MotionRef) =>
    fetchOnce(file, {
      download,
      stored,
      health,
      clock,
      ms: timing.lateAttemptMs,
      signal: stopping.signal,
    });

  /** 这条还该不该补，都在这里看：该补时是哪个会话，不该时是原因 */
  async function targetOf({
    chatId,
    messageId,
  }: LateRow): Promise<{ conversationId: string } | { refused: GiveUpReason }> {
    if (!isAllowedChat(chatId, settings())) return { refused: 'not-allowed' };
    const info = await storage.findConversation('telegram', chatId);
    const store = info && (await storage.openConversation(info.id));
    const message = await store?.findByPlatformMessageId(messageId);
    if (!info || !message) return { refused: 'message-gone' };
    if (message.metadata?.dismissed) return { refused: 'dismissed' };
    return { conversationId: info.id };
  }

  async function fillImage(
    row: LateRow,
    { at, image, platformMessageId }: Extract<LateFile, { kind: 'image' }>,
    data: Uint8Array,
    conversation: BotConversation,
  ): Promise<void> {
    const target = { platformMessageId: row.messageId, at };
    const loaded = checkImage(image, data);
    if (!loaded) {
      await conversation.fillImage({ ...target, text: image.fallback });
      return giveUp(row, { reason: 'mismatch' });
    }
    // 图补到了，顺带取原文件：没取到的另记一条，接着试
    const motion = image.motion && (await loadMotion(image.motion, tryMotion));
    const file = motion && 'file' in motion ? motion.file : undefined;
    const message = await conversation.fillImage({
      ...target,
      file: {
        ...loaded,
        ...(file ? { sticker: { ...loaded.sticker, motion: file } } : {}),
        ...(platformMessageId === undefined ? {} : { platformMessageId }),
      },
    });
    if (!message) return giveUp(row, { reason: 'message-gone' });
    if (image.motion && motion && 'failure' in motion) {
      const { failure, attempts } = motion;
      logger.warn({ ...fieldsOf(row), ...failure }, 'telegram.sticker_motion_failed');
      const late = { kind: 'motion', motion: image.motion } as const;
      if (attempts) db.addLate(row, [{ file: late, attempts }]);
    }
    filled(row, image, message);
  }

  /** 原文件的第一次 */
  async function tryMotion(motion: MotionRef): Promise<Tried> {
    const got = await fetch(motion);
    if ('data' in got) return got;
    const now = clock.now();
    const nextAt = now + waitAfter(1, got.failure, timing);
    return { ...got, attempts: { failures: 1, firstFailedAt: now, nextAt } };
  }

  async function fillMotion(
    row: LateRow,
    motion: MotionRef,
    data: Uint8Array,
    conversation: BotConversation,
  ): Promise<void> {
    const checked = checkMotion(motion, data);
    if ('failure' in checked) return giveUp(row, { reason: checked.failure.reason });
    const message = await conversation.fillStickerMotion({
      platformMessageId: row.messageId,
      motion: checked.file,
    });
    if (!message) return giveUp(row, { reason: 'message-gone' });
    filled(row, { motion }, message);
  }

  /** 补到了：删掉这一条，记下贴纸存在哪里 */
  function filled(row: LateRow, sticker: StickerFiles, message: Message): void {
    db.removeLate(row.id);
    rememberSticker(sticker, message);
    logger.info(
      { ...fieldsOf(row), attempts: row.totalFailures + 1, elapsedMs: elapsed(row) },
      'telegram.late_image_filled',
    );
  }

  /** 又失败了一次：排下一次；这一轮用完了等下一轮，几轮都用完了就不再试 */
  function failed(row: LateRow, failure: Failure): void {
    const failures = row.failures + 1;
    const next = { ...row, failures, totalFailures: row.totalFailures + 1 };
    if (!failure.retry) return giveUp(next, failure);
    const now = clock.now();
    if (failures <= timing.retries) {
      db.updateLate({ ...next, nextAt: now + waitAfter(failures, failure, timing) });
      return;
    }
    for (let round = 1; round <= timing.rounds; round++) {
      const nextAt = row.firstFailedAt + round * timing.roundMs;
      // 已经过去的（停机、断开时错过的）不补：刚试完的这一轮就算补的
      if (nextAt > now) return db.updateLate({ ...next, failures: 0, nextAt });
    }
    giveUp(next, failure);
  }

  function giveUp(row: LateRow, { reason, status }: Pick<Failure, 'reason' | 'status'>): void {
    db.removeLate(row.id);
    logger.warn(
      {
        ...fieldsOf(row),
        reason,
        ...(status === undefined ? {} : { status }),
        attempts: row.totalFailures,
        elapsedMs: elapsed(row),
      },
      'telegram.late_image_given_up',
    );
  }

  const elapsed = ({ firstFailedAt }: LateRow) => clock.now() - firstFailedAt;

  /** 以前存下的贴纸；没存过、文件不在了、读不出来时没有，照常下载 */
  async function stored(uniqueId: string): Promise<Uint8Array | undefined> {
    try {
      const url = db.sticker(uniqueId);
      return url === undefined ? undefined : await fileStore?.read(url);
    } catch (error) {
      logger.warn({ error: describe(error) }, 'telegram.sticker_unreadable');
      return undefined;
    }
  }

  /** 记下一张贴纸（连同原文件）存在文件存储的哪里：写进历史以后，照消息里的地址 */
  function rememberSticker({ uniqueId, motion }: StickerFiles, message: Message): void {
    const mark = message.metadata?.stickers?.[0];
    if (!mark) return;
    if (uniqueId !== undefined) db.putSticker(uniqueId, mark.url);
    if (motion?.uniqueId !== undefined && mark.motion !== undefined) {
      db.putSticker(motion.uniqueId, mark.motion);
    }
  }

  return {
    stored,
    rememberSticker,
    /** 一条消息记进历史以后，记下它还缺的几个文件，到时间就试 */
    add(
      message: { chatId: string; messageId: string },
      files: ReadonlyArray<{ file: LateFile; attempts: Attempts }>,
    ): void {
      db.addLate(message, files);
      pump();
    },
    /** 开始。离线积压处理完、已知的会话都打开以后才调，不和它们争 */
    start(): void {
      startedAt ??= clock.now();
      pump();
    },
    /** 连上了、断开了 */
    connectionChanged: pump,
    /** 马上停：正在下载的中止，不算次数，下次启动接着试 */
    async stop(): Promise<void> {
      stopping.abort();
      cancelTimer();
      await Promise.all(running.values());
    },
  };
}

/** 一张贴纸的两个文件的标识 */
type StickerFiles = { uniqueId?: string; motion?: { uniqueId?: string } };

/** 日志里认得出是哪一条、哪种文件；不带 file_id */
function fieldsOf({ chatId, messageId, file }: LateRow) {
  return { chatId, messageId, kind: file.kind === 'image' ? file.image.kind : 'sticker-motion' };
}

function describe(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}
