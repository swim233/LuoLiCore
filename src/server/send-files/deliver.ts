import { errorKind, type FileStore, type Logger, type Trigger } from '../../core/index.js';
import type { PreparedFile } from './types.js';

// 投递（ADR-0024）：两个工具把分好的组交给会话所在平台的投递方，等它回来（同步的）才写结果。
// 网页会话的投递方在这里（存进文件存储），由核心服务登记；Telegram 的由 Telegram 前端启动时登记（第 5 步）；
// CLI 会话没有投递方，工具一开始就报错

/** 投递这一步没发出的原因（发给模型的原文，用户审过） */
export const deliveryReasons = {
  saveFailed: '保存失败',
  rejected: (status: number) => `发送失败（Telegram 返回 ${status}）`,
} as const;

/** 交给投递方的一次投递 */
export type DeliveryRequest = {
  conversationId: string;
  /** 分好的组（见 group.ts 的 groupFiles），照发送的先后；一组是一次发送 */
  groups: ReadonlyArray<readonly PreparedFile[]>;
  /** 说明文字（去掉了首尾空白）；没填时没有。显示在第一组下面 */
  caption?: string;
  /** 触发这次回复的消息（工具的 ctx.triggers），Telegram 引用它 */
  triggers: readonly Trigger[];
  /** 核心的中止、工具超时时触发：还没投递的不再投递 */
  signal: AbortSignal;
  /** 工具的日志（带着会话 id、回复 id、工具名）；不记文件名和内容 */
  logger: Logger;
};

/** 一个文件投递的结果：发出了（网页会话带文件存储里的地址），或者没发出和原因（见 deliveryReasons） */
export type FileOutcome = { sent: true; file?: string } | { sent: false; reason: string };

/** 一个平台的投递方：逐组、逐个文件给出结果，和 groups 一一对应。被中止时抛出 */
export type Deliverer = (request: DeliveryRequest) => Promise<FileOutcome[][]>;

/** 各平台的投递方 */
export type Deliveries = {
  /** 登记一个平台的投递方（同一个平台再登记换成新的） */
  register(platform: string, deliverer: Deliverer): void;
  /** 这个平台有没有投递方 */
  has(platform: string): boolean;
  /** 交给这个平台的投递方；没有投递方时抛错（内部错误，不是给模型看的原因） */
  deliver(platform: string, request: DeliveryRequest): Promise<FileOutcome[][]>;
};

export function createDeliveries(): Deliveries {
  const deliverers = new Map<string, Deliverer>();
  return {
    register: (platform, deliverer) => void deliverers.set(platform, deliverer),
    has: (platform) => deliverers.has(platform),
    async deliver(platform, request) {
      const deliverer = deliverers.get(platform);
      if (!deliverer) throw new Error(`没有登记 ${platform} 平台的投递方`);
      const outcomes = await deliverer(request);
      // 结果要和组一一对应（投递方写错了才会对不上：内部错误）
      const matches =
        outcomes.length === request.groups.length &&
        request.groups.every((group, at) => outcomes[at]?.length === group.length);
      if (!matches) throw new Error(`${platform} 平台的投递方给的结果和组对不上`);
      return outcomes;
    },
  };
}

/**
 * 网页会话的投递方：每个文件存进文件存储（同样的内容只存一份，一直留着），存成功的给出 `luoli-file:` 地址，
 * 存不进的原因是「保存失败」（记一行 send_file.save_failed：媒体类型、字节数、错误的类别）。逐组存，组里的
 * 同时存；被中止时还没存的组不再存
 */
export function createWebDeliverer({
  fileStore,
}: {
  fileStore: Pick<FileStore, 'save'>;
}): Deliverer {
  return async ({ groups, signal, logger }) => {
    const outcomes: FileOutcome[][] = [];
    for (const group of groups) {
      signal.throwIfAborted();
      outcomes.push(
        await Promise.all(
          group.map(async (file): Promise<FileOutcome> => {
            try {
              return {
                sent: true,
                file: await fileStore.save({ data: file.data, mediaType: file.mediaType }),
              };
            } catch (error) {
              logger.warn(
                { mediaType: file.mediaType, bytes: file.bytes, errorType: errorKind(error) },
                'send_file.save_failed',
              );
              return { sent: false, reason: deliveryReasons.saveFailed };
            }
          }),
        ),
      );
    }
    return outcomes;
  };
}
