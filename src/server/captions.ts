import { createCaptioner, type Captioner, type Logger, type Storage } from '../core/index.js';

// 图片的描述在核心服务里的一份：写描述的队列（核心的 captions.ts），和启动时、图像描述生成从关拨到开时的补写：把各会话当前段里
// 还缺描述的图放进队列，记在各自的会话下

/**
 * 一个进程一份，所有会话共用。用哪几家来源、开关、重试次数用到时现取。描述存在主库里，storage 用包过一层的：模型调用记在要这张图
 * 的会话下，推给面板
 */
export function createCaptions({
  storage,
  logger,
  ...options
}: Omit<Parameters<typeof createCaptioner>[0], 'storage' | 'logger' | 'timeoutMs'> & {
  storage: Storage;
  logger: Logger;
}) {
  const captioner = createCaptioner({ ...options, storage, logger });
  return {
    captioner,
    backfill: (reason: 'startup' | 'switch') =>
      backfillCaptions({ storage, captioner, logger, reason }),
  };
}

/**
 * 补写全部会话当前段里还缺描述的图（见核心 Captioner 的 backfill），不等它们写完。一个会话出错只记一行、接着
 * 补别的；结束时记一行 captions.backfill（原因、几个会话、放进去几张）。开关关着时核心什么都不放，结果是 0 张
 */
export async function backfillCaptions({
  storage,
  captioner,
  logger,
  reason,
}: {
  storage: Pick<Storage, 'overviews' | 'openConversation'>;
  captioner: Pick<Captioner, 'backfill'>;
  logger: Logger;
  /** startup：启动时；switch：开关从关拨到开 */
  reason: 'startup' | 'switch';
}): Promise<void> {
  let conversations = 0;
  let images = 0;
  try {
    for (const { id } of await storage.overviews({ textChars: 0 })) {
      try {
        const store = await storage.openConversation(id);
        images += await captioner.backfill({ conversationId: id, store });
        conversations++;
      } catch (error) {
        logger.warn(
          { conversationId: id, reason, error: (error as Error).message },
          'captions.backfill_failed',
        );
      }
    }
  } catch (error) {
    logger.error({ reason, error: (error as Error).message }, 'captions.backfill_failed');
    return;
  }
  logger.info({ reason, conversations, images }, 'captions.backfill');
}
