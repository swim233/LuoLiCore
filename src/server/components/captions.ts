import { createCaptions } from '../captions.js';
import {
  createOriginalImageTool,
  createViewedImages,
  type OriginalImageDeps,
} from '../original-image.js';
import { originalImageToolName } from '../tool-names.js';
import { defineComponent } from './component.js';

declare module './component.js' {
  interface Offers {
    captions: { originals: OriginalImageDeps };
  }
}

/** 图像描述生成（见 ../captions.ts），和按编号查看原图（见 ../original-image.ts） */
export const captions = defineComponent({
  name: 'captions',
  title: '图像描述生成',
  affects:
    '不生成、不显示图片描述，也不提供「查看原图」；图片均以原图发送，不支持图片的模型无法得知其内容；已有的描述予以保留，图片收发不受影响',
  needs: ['storage', 'fileStore', 'prompts', 'settings', 'captionSettings', 'slots', 'replyActive'],
  tools: {
    groups: [
      {
        id: 'captions',
        title: '图像描述生成',
        // 同设置里 LUOLI_IMAGE_CAPTIONS 的说明（用户逐字审过，.grill/image-caption/final.md）
        desc: '开启时，图片以文字描述代替，减少每次请求上传的数据。仅触发回复的消息及其回复的消息中的图片附上原图，且仅在这次回复中；描述由回复所用的模型生成，同一张图仅生成一次。',
        tools: [originalImageToolName],
        master: 'LUOLI_IMAGE_CAPTIONS',
      },
    ],
    define: (captions) => [createOriginalImageTool(() => captions().originals)],
  },
  start(
    { storage, fileStore, prompts, settings, captionSettings, slots, replyActive },
    { bus, logger, drain, defer, run },
  ) {
    const { captioner, backfill } = createCaptions({
      storage,
      fileStore,
      prompts,
      settings: captionSettings,
      logger,
      // 看图层开着时当场换上
      onSettled: (url) => bus.emit('image:settled', { url }),
    });
    // 和会话管理一起停：队列不再接新的，正在写的中止
    drain(() => captioner.close());
    defer(slots.captionQueue.register(captioner));
    // 从关拨到开（改成开、关着时恢复成默认的开）时补写一遍，同启动时。拨到关不用做什么：放进队列、开始写一张图时都看开关
    let enabled = settings.values().LUOLI_IMAGE_CAPTIONS;
    bus.on('settings:changed', () => {
      const before = enabled;
      enabled = settings.values().LUOLI_IMAGE_CAPTIONS;
      if (!before && enabled) return backfill('switch');
    });
    // 每次启动都查一遍
    run(() => backfill('startup'));
    // 一次回复看过几张记在 viewed 里：工具清单重建了也接着用
    return { originals: { storage, fileStore, viewed: createViewedImages(replyActive) } };
  },
});
