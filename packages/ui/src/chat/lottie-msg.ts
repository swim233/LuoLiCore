/* 页面（pic-motion.ts）和播动态贴纸的 worker（lottie.worker.ts）之间的消息。一张贴纸一个 worker。 */
export type ToLottie =
  /** 取 src、解开、画进 canvas；画好第一帧回 ready */
  | { type: 'open'; src: string; canvas: OffscreenCanvas }
  | { type: 'play'; on: boolean }
  | { type: 'ping'; id: number };

export type FromLottie =
  /** 脚本跑起来了，能应答了 */
  | { type: 'alive' }
  /** 文件取到了（下面该画出第一帧了） */
  | { type: 'fetched' }
  | { type: 'ready' }
  | { type: 'fail' }
  /** 一帧一帧画得太慢，当作播不了 */
  | { type: 'slow' }
  /** 播放库用掉的量超了上限，停住了 */
  | { type: 'over' }
  | { type: 'pong'; id: number };
