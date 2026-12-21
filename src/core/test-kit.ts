import type { LanguageModel } from 'ai';
import {
  conversationDefaults,
  type ConversationSettings,
  type ConversationSettingsSource,
  type SessionHeaders,
} from './conversation.js';
import type { FileUploads } from './file-refs.js';
import type { PriorNotes } from './prompt.js';
import { segmentDefaults, type SegmentOptions } from './segments.js';

// 核心的测试共用的东西

/**
 * 一份定死的设置（测试里用）：设置来源每次给同一个对象，之后不变。只有 model 必给，没给的项用默认值
 * （conversationDefaults、segmentDefaults；工具的两个清单为空，会话请求头、Files API、附注没有）
 */
export function fixedSettings({
  model,
  maxRetries = conversationDefaults.maxRetries,
  timeouts = {},
  maxSteps = conversationDefaults.maxSteps,
  toolHistoryChars = conversationDefaults.toolHistoryChars,
  segments = {},
  memory = conversationDefaults.memory,
  disabledTools = [],
  curateTools = [],
  sessionHeaders,
  fileUploads,
  priorNotes,
}: {
  model: Exclude<LanguageModel, string>;
  maxRetries?: number;
  timeouts?: Partial<ConversationSettings['timeouts']>;
  maxSteps?: number;
  toolHistoryChars?: number;
  segments?: SegmentOptions;
  memory?: boolean;
  disabledTools?: readonly string[];
  curateTools?: readonly string[];
  sessionHeaders?: SessionHeaders;
  fileUploads?: FileUploads;
  priorNotes?: PriorNotes;
}): ConversationSettingsSource {
  const fixed: ConversationSettings = {
    model,
    maxRetries,
    timeouts: {
      firstChunkMs: timeouts.firstChunkMs ?? conversationDefaults.firstChunkMs,
      chunkMs: timeouts.chunkMs ?? conversationDefaults.chunkMs,
      replyMs: timeouts.replyMs ?? conversationDefaults.replyMs,
      toolMs: timeouts.toolMs ?? conversationDefaults.toolMs,
    },
    maxSteps,
    toolHistoryChars,
    segments: {
      idleMs: segments.idleMs ?? segmentDefaults.idleMs,
      compressTokens: segments.compressTokens ?? segmentDefaults.compressTokens,
      keepMessages: segments.keepMessages ?? segmentDefaults.keepMessages,
      summaryMaxChars: segments.summaryMaxChars ?? segmentDefaults.summaryMaxChars,
    },
    memory,
    disabledTools,
    curateTools,
    ...(sessionHeaders ? { sessionHeaders } : {}),
    ...(fileUploads ? { fileUploads } : {}),
    ...(priorNotes ? { priorNotes } : {}),
  };
  return () => fixed;
}
