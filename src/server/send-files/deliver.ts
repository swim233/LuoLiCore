import { errorKind, type FileStore, type Logger, type Trigger } from '../../core/index.js';
import type { PreparedFile } from './types.js';

// 投递（ADR-0024）：两个工具把分好的组交给会话所在平台的投递方，等它回来（同步的）才写结果。
// 网页会话的投递方在这里（存进文件存储），由核心服务登记；Telegram 的由核心服务在连上 Telegram 以后登记
// （src/server/telegram.ts）；CLI 会话没有投递方，工具一开始就报错

/** 投递这一步没发出的原因（发给模型的原文，用户审过） */
export const deliveryReasons = {
  saveFailed: '保存失败',
  /** Telegram 返回了错误（error_code） */
  rejected: (status: number) => `发送失败（Telegram 返回 ${status}）`,
  /** 连不上 Telegram：网络错误、连接超时等拿不到状态码的 */
  network: '发送失败：网络错误',
} as const;

/** 交给投递方的一次投递 */
export type DeliveryRequest = {
  conversationId: string;
  /**
   * 这次工具调用的 id（工具的 ctx.toolCallId）：Telegram 据此等这次回复里在这个调用之前说的话发出去，再发文件。
   * 测试里自己拼的工具上下文可以没有，这时不等
   */
  toolCallId?: string;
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

/** 开始准备（下载）时告诉投递方的：哪个会话、哪次工具调用 */
export type PrepareRequest = { conversationId: string; toolCallId?: string };

/**
 * 开始准备：工具查完参数、开始下载之前调用（Telegram 据此显示「正在发送文件」），返回收回的函数，投递结束、
 * 工具出错或被中止时调用（调几次都行）。只是显示用的，出错不影响投递
 */
export type Preparer = (request: PrepareRequest) => () => void;

/** 各平台的投递方 */
export type Deliveries = {
  /**
   * 登记一个平台的投递方（同一个平台再登记换成新的）；prepare 是可选的「开始准备」（网页会话不用）。返回撤掉的函数，只撤
   * 这一份
   */
  register(platform: string, deliverer: Deliverer, options?: { prepare?: Preparer }): () => void;
  /** 这个平台有没有投递方 */
  has(platform: string): boolean;
  /**
   * 开始准备（见 Preparer）；这个平台没登记「开始准备」时什么都不做。投递方的「开始准备」抛错时不往外抛，记一行
   * send_file.prepare_failed（logger 是工具的日志）
   */
  prepare(platform: string, request: PrepareRequest, logger: Logger): () => void;
  /** 交给这个平台的投递方；没有投递方时抛错（内部错误，不是给模型看的原因） */
  deliver(platform: string, request: DeliveryRequest): Promise<FileOutcome[][]>;
};

/** 这个平台的会话发不发得了文件（CLI 不能）；worker 有没有保存工具、她的 run_worker 讲不讲文件照它 */
export const canSendTo = (deliveries: Pick<Deliveries, 'has'>, platform: string | undefined) =>
  platform !== undefined && deliveries.has(platform);

export function createDeliveries(): Deliveries {
  const deliverers = new Map<string, { deliver: Deliverer; prepare?: Preparer }>();
  return {
    register(platform, deliver, options = {}) {
      const mine = { deliver, ...options };
      deliverers.set(platform, mine);
      return () => {
        if (deliverers.get(platform) === mine) deliverers.delete(platform);
      };
    },
    has: (platform) => deliverers.has(platform),
    prepare(platform, request, logger) {
      const prepare = deliverers.get(platform)?.prepare;
      if (!prepare) return () => {};
      let release: () => void;
      try {
        release = prepare(request);
      } catch (error) {
        // 只是显示用的，不影响投递；约定了不抛错，抛了留个痕迹
        logger.error(
          { platform, error: error instanceof Error ? error.message : String(error) },
          'send_file.prepare_failed',
        );
        return () => {};
      }
      let released = false;
      return () => {
        if (released) return;
        released = true;
        try {
          release();
        } catch {
          // 只是显示用的，收回出错不影响投递
        }
      };
    },
    async deliver(platform, request) {
      const deliverer = deliverers.get(platform);
      if (!deliverer) throw new Error(`没有登记 ${platform} 平台的投递方`);
      const outcomes = await deliverer.deliver(request);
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
