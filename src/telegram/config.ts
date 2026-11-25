/**
 * Telegram 前端自己的配置。由洛璃服务解析好交给它（src/server/config.ts）：Bot token、Bot API 地址是启动项，
 * 其余是设置（ADR-0016，定义在 src/server/settings/definitions.ts）
 */
export type TelegramConfig = {
  /** bot token，LUOLI_TELEGRAM_TOKEN。不得出现在任何输出与日志里 */
  token: string;
  /** 允许工作的群 id，LUOLI_TELEGRAM_CHATS */
  chats: ReadonlySet<string>;
  /** 允许私聊的用户 id，LUOLI_TELEGRAM_USERS */
  users: ReadonlySet<string>;
  /** 唤醒词，已转成小写，LUOLI_WAKE_WORDS，默认 nori */
  wakeWords: string[];
  /** 回复失败时发的提示，LUOLI_TELEGRAM_ERROR_TEXT */
  errorText: string;
  /**
   * 触发消息的发送时间早于这么久之前（毫秒）时只记录、不回复，如离线期间积压的消息。
   * LUOLI_TELEGRAM_STALE_MINUTES，单位分钟，默认 60
   */
  staleMs: number;
  /** Bot API 地址，LUOLI_TELEGRAM_API_URL，默认官方地址；测试时指向本地假接口 */
  apiUrl: string;
  /**
   * 回复发富文本消息（sendRichMessage），LUOLI_TELEGRAM_RICH。默认打开；设成 off 时发普通消息，
   * 和以前一样
   */
  rich: boolean;
  /**
   * 回复的最后一条消息末尾带一行用量（尾部），LUOLI_TELEGRAM_USAGE。默认打开；设成 off 时不带。
   * 和 rich 各管各的：富文本关着时尾部是普通消息里斜体的一行
   */
  usage: boolean;
  /**
   * 等待合并（毫秒）：触发后这么久内没有新消息才开始生成。LUOLI_TELEGRAM_WAIT_SECONDS，单位秒，默认 2
   */
  waitMs: number;
  /**
   * 最长等待（毫秒）：从第一条触发算起最多等这么久，不小于 waitMs。LUOLI_TELEGRAM_MAX_WAIT_SECONDS，
   * 单位秒，默认 8
   */
  maxWaitMs: number;
};
