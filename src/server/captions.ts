import type { Captioner, Logger, Storage } from '../core/index.js';
import type { Settings } from './settings/settings.js';

// 图片的描述在核心服务里的两处（核心的 captions.ts 管写）：启动时、图像描述生成从关拨到开时，把各会话当前段里还缺
// 描述的图放进队列，记在各自的会话下

/**
 * 补写全部会话当前段里还缺描述的图（见核心 Captioner 的 backfill），不等它们写完。storage 用包过一层的（模型调用写
 * 进去推给面板）。一个会话出错只记一行、接着补别的；结束时记一行 captions.backfill（原因、几个会话、放进去几张）。
 * 开关关着时核心什么都不放，结果是 0 张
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

/**
 * 图像描述生成（LUOLI_IMAGE_CAPTIONS）从关拨到开（改成开、关着时恢复成默认的开）时补写一遍，同启动时。拨到关不用
 * 做什么：核心放进队列、开始写一张图时都看开关
 */
export function followCaptionSwitch(
  settings: Pick<Settings, 'subscribe'>,
  backfill: () => Promise<void>,
): () => void {
  return settings.subscribe(({ before, after }) => {
    if (!before.LUOLI_IMAGE_CAPTIONS && after.LUOLI_IMAGE_CAPTIONS) void backfill();
  });
}
