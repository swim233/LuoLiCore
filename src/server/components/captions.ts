import { createOriginalImageTool, type OriginalImageDeps } from '../original-image.js';
import { originalImageToolName } from '../tool-names.js';
import { declareComponent } from './component.js';

declare module './component.js' {
  interface Offers {
    captions: { originals: OriginalImageDeps };
  }
}

/** 图像描述生成，还没迁：眼下只有查看原图要的几样（见 ../original-image.ts） */
export const captions = declareComponent({
  name: 'captions',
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
});
