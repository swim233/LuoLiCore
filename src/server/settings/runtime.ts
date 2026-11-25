import type { ConversationSettings, ConversationSettingsSource } from '../../core/index.js';
import { unitMs } from './definitions.js';
import type { Settings } from './settings.js';

/**
 * 交给核心的设置来源（ADR-0016）：每次调用都从当前的设置里取回复类的 11 项（秒、分钟换成毫秒），
 * 交给核心的都是明确的值，不靠「没给就用核心的默认值」。模型对象由调用方给（这一步始终是启动时建的
 * 那一个）。核心在一次回复、一次摘要开始时调用它，分段的四项用到时调用它
 */
export function conversationSource(
  settings: Pick<Settings, 'values'>,
  model: ConversationSettings['model'],
): ConversationSettingsSource {
  return () => {
    const values = settings.values();
    return {
      model,
      maxRetries: values.LUOLI_MAX_RETRIES,
      timeouts: {
        firstChunkMs: values.LUOLI_FIRST_CHUNK_TIMEOUT * unitMs.seconds,
        chunkMs: values.LUOLI_CHUNK_TIMEOUT * unitMs.seconds,
        replyMs: values.LUOLI_REPLY_TIMEOUT * unitMs.seconds,
        toolMs: values.LUOLI_TOOL_TIMEOUT * unitMs.seconds,
      },
      maxSteps: values.LUOLI_MAX_STEPS,
      toolHistoryChars: values.LUOLI_TOOL_HISTORY_CHARS,
      segments: {
        idleMs: values.LUOLI_IDLE_MINUTES * unitMs.minutes,
        compressTokens: values.LUOLI_COMPRESS_TOKENS,
        keepMessages: values.LUOLI_KEEP_MESSAGES,
        summaryMaxChars: values.LUOLI_SUMMARY_MAX_CHARS,
      },
    };
  };
}
