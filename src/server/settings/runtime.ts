import type {
  ConversationSettings,
  ConversationSettingsSource,
  Secrets,
} from '../../core/index.js';
import type { RequestLogging } from '../../shared/request-log.js';
import { unitMs, type SettingValues } from './definitions.js';
import { SettingsApplyError, type Settings } from './settings.js';

/** 交给核心的模型对象 */
export type Model = ConversationSettings['model'];

/** 建模型对象要的三样：地址、key、模型 */
export type ModelOptions = { baseURL: string; apiKey?: string; modelId: string };

/** 当前的接口三项（必填的两项合并以后一定有值） */
export function modelOptionsOf(values: SettingValues): ModelOptions {
  return {
    baseURL: values.LUOLI_BASE_URL!,
    apiKey: values.LUOLI_API_KEY,
    modelId: values.LUOLI_MODEL!,
  };
}

/**
 * 模型对象按地址、key、模型缓存（ADR-0016）：三样都没变时给同一个对象；有一样变了，下一次要的时候
 * 用 create 建新的。只留最近的一个：旧的不专门清，正在用它的回复用到结束
 */
export function modelCache(
  create: (options: ModelOptions) => Model,
): (values: SettingValues) => Model {
  let last: { key: string; model: Model } | undefined;
  return (values) => {
    const options = modelOptionsOf(values);
    const key = JSON.stringify([options.baseURL, options.apiKey ?? null, options.modelId]);
    if (last?.key !== key) last = { key, model: create(options) };
    return last.model;
  };
}

/**
 * 交给核心的设置来源（ADR-0016）：每次调用都从当前的设置里取回复类的 11 项（秒、分钟换成毫秒）和
 * 当前的接口三项对应的模型对象（modelOf，见 modelCache），交给核心的都是明确的值，不靠「没给就用核心的
 * 默认值」。核心在一次回复、一次摘要开始时调用它，分段的四项用到时调用它
 */
export function conversationSource(
  settings: Pick<Settings, 'values'>,
  modelOf: (values: SettingValues) => Model,
): ConversationSettingsSource {
  return () => {
    const values = settings.values();
    return {
      model: modelOf(values),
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

/**
 * 设置里出现过的 API key 都记进秘密（只增不减）：启动时设置文件里的和环境变量里的（被设置文件盖住的
 * 也记），以后每次改成的在写设置文件、生效之前记
 */
export function trackApiKeys(
  settings: Pick<Settings, 'items' | 'addEffect'>,
  secrets: Pick<Secrets, 'add'>,
): void {
  for (const item of settings.items()) {
    if (item.name !== 'LUOLI_API_KEY') continue;
    secrets.add(item.raw);
    secrets.add(item.fallback?.raw);
  }
  settings.addEffect((after) => {
    secrets.add(after.LUOLI_API_KEY);
    return undefined;
  });
}

/**
 * 请求记录跟着设置开、关、改保留天数（ADR-0016）：每次修改先准备（要打开时先打开，打不开就什么都不存，
 * 回「请求记录打开失败」），写好设置文件以后生效，写文件失败时把刚打开的关掉
 */
export function followRequestLog(
  settings: Pick<Settings, 'addEffect'>,
  logging: Pick<RequestLogging, 'prepare'>,
): void {
  settings.addEffect((after) => {
    try {
      return logging.prepare({
        enabled: after.LUOLI_REQUEST_LOG,
        retentionDays: after.LUOLI_REQUEST_LOG_DAYS,
      });
    } catch (error) {
      throw new SettingsApplyError('请求记录打开失败', error);
    }
  });
}
