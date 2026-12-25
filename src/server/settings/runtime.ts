import type {
  ContextLimit,
  CaptionSettings,
  ConversationSettings,
  FileUploads,
  GistSettings,
  InstalledTool,
  MemoryMergeSettings,
  ReplyFormat,
  Secrets,
  SessionHeaders,
} from '../../core/index.js';
import type { RequestLogging } from '../../shared/request-log.js';
import type { TelegramSettings } from '../../telegram/config.js';
import { historyNotesFor } from '../history/tools.js';
import { memoryToolNames } from '../memories/rules.js';
import type { ConversationPlace } from '../memories/shared.js';
import { originalImageToolName } from '../original-image.js';
import { stopWorkerToolName, workerToolName } from '../worker/service.js';
import { workerEventNote } from '../worker/texts.js';
import { coreCatalog, unitMs, type SettingName, type SettingValues } from './definitions.js';
import { urlSecretsOf } from './mask-url.js';
import { modelHeaderSecrets, modelHeadersOf } from './model-headers.js';
import type { ModelSources, SourceEndpoint, StoredSource } from './model-sources.js';
import type { SourcesFor } from './source-lists.js';
import { toolEnabledFrom } from './plugin-settings.js';
import { SettingsApplyError, type Settings } from './settings.js';

/** 交给核心的模型对象 */
export type Model = ConversationSettings['model'];

/**
 * 这次不带的工具：记忆的开关关着时记忆的三个（在前），图像描述生成关着时查看原图，worker 的开关关着时分派、中止
 * worker，不管开关都不给的（见 UnavailableTools），加上开关关着的工具（去掉重复）。都没有时是
 * 空的，发给模型的请求和没有工具开关时相同
 */
function disabledOf(
  values: SettingValues,
  disabled: readonly string[],
  unavailable: readonly string[],
): readonly string[] {
  const off: readonly string[] = [
    ...(values.LUOLI_MEMORY ? [] : memoryToolNames),
    ...(values.LUOLI_IMAGE_CAPTIONS ? [] : [originalImageToolName]),
    ...(values.LUOLI_WORKER ? [] : [workerToolName, stopWorkerToolName]),
    ...unavailable,
  ];
  if (off.length === 0) return disabled;
  return [...new Set(off), ...disabled.filter((name) => !off.includes(name))];
}

/**
 * 一次回复的工具：toolsOf 给的清单，disabledTools 是这一次不给的（开关关着的，连同 unavailable）。
 * 交给核心的设置来源和设置页的工具说明都从这里取
 */
export function replyToolsFrom(
  settings: Pick<Settings, 'values'>,
  toolsOf: (conversation?: ConversationPlace) => ReplyTools,
  unavailable: UnavailableTools = () => [],
): (conversation?: ConversationPlace) => ReplyTools & { disabledTools: readonly string[] } {
  return (conversation) => {
    const reply = toolsOf(conversation);
    const withheld = unavailable(conversation);
    return { ...reply, disabledTools: disabledOf(settings.values(), reply.disabled, withheld) };
  };
}

/**
 * 不管开关、这一次都不给的工具：这次运行用不了的（search.db 打不开时检索、读取历史消息），这个会话没有的（位置的几个工具只在
 * 用户自己的会话里）。不知道是哪个会话时不给参数
 */
export type UnavailableTools = (conversation?: ConversationPlace) => readonly string[];

/**
 * 此刻她能不能分派 worker：总开关、它自己的开关都开着。只看设置，回复前的钩子会不会去掉它不知道（写事件的时候还没有
 * 那次回复）
 */
export function canDispatch(settings: Pick<Settings, 'values' | 'pluginValue'>): () => boolean {
  const toolEnabled = toolEnabledFrom(settings);
  return () => settings.values().LUOLI_WORKER && toolEnabled(workerToolName);
}

/**
 * 切段时整理记忆允许执行的工具（ADR-0026）：记忆的总开关和整理的开关都开着时，三个记忆工具里没被关掉的；
 * 否则是空的（不整理）
 */
function curateToolsOf(
  memory: boolean,
  curate: boolean,
  disabled: readonly string[],
): readonly string[] {
  if (!memory || !curate) return [];
  return memoryToolNames.filter((name) => !disabled.includes(name));
}

/** 建模型对象要的四样：地址、key、模型、附加的请求头（没设置时没有） */
export type ModelOptions = {
  baseURL: string;
  apiKey?: string;
  modelId: string;
  headers?: Readonly<Record<string, string>>;
};

/** 会话请求头的名称：值是 session id（见 sessionHeadersOf） */
const sessionHeaderName = 'X-Session-Id';

/**
 * 一个来源的接口和要用的模型，拼成建模型对象要的四样。会话请求头开着时，附加请求头里名称是 X-Session-Id 的那一行
 * （不分大小写）不要：以开关为准，每次调用另带 session id（见 sessionHeadersOf）。在这里就去掉，不靠 SDK 合并两份请求头
 * 的做法来保证线上只有一个 X-Session-Id（现在的版本先都转成小写、每次调用的盖过建模型时的；要是大小写不同的同名键两个都
 * 留下，发出去会合成「值1, 值2」）
 */
export function modelOptionsOf(endpoint: SourceEndpoint, modelId: string): ModelOptions {
  const headers = modelHeadersOf(
    endpoint.headers,
    endpoint.sessionHeader ? sessionHeaderName : undefined,
  );
  return {
    baseURL: endpoint.baseURL,
    apiKey: endpoint.apiKey,
    modelId,
    ...(headers ? { headers } : {}),
  };
}

/**
 * 会话请求头（交给核心的 sessionHeaders）：来源的开关开着时，拿 session id 换出 `X-Session-Id: <session id>`；关着时没有，
 * 请求不带它（附加请求头里写了同名的一行时照发那一行）
 */
export function sessionHeadersOf({
  sessionHeader,
}: Pick<SourceEndpoint, 'sessionHeader'>): SessionHeaders | undefined {
  if (!sessionHeader) return undefined;
  return (sessionId) => ({ [sessionHeaderName]: sessionId });
}

/**
 * 自动压缩要看的上限：第一个来源当前模型的，没有填时没有。只有一个来源时不看：没有别家可换，超过了也照发。看的是来源的先后，
 * 不看这一次先用哪一家：第一家暂停着时不变
 */
function contextLimitOf({ sources }: ModelSources): ContextLimit | undefined {
  if (sources.length === 1) return undefined;
  const [{ id, models, currentModel }] = sources;
  const tokens = models.find((model) => model.id === currentModel)?.contextLimit;
  return tokens == null ? undefined : { tokens, sourceId: id, modelId: currentModel };
}

/** 一个来源的一个模型的模型对象 */
export type ModelOf = (source: StoredSource, modelId: string) => Model;

/**
 * 模型对象按来源和模型缓存（ADR-0016）：地址、key、模型、附加请求头都没变时给同一个对象；有一样变了，下一次要的时候用
 * create 建新的。附加请求头按拆好、去掉同名的一行以后的比（见 modelOptionsOf）：会话请求头的开关变了，要不要去掉那一行
 * 跟着变。同一个来源的同一个模型只留最近的一个：旧的不专门清，正在用它的回复用到结束
 */
export function modelCache(create: (options: ModelOptions) => Model): ModelOf {
  const last = new Map<string, { key: string; model: Model }>();
  return (source, modelId) => {
    const options = modelOptionsOf(source, modelId);
    const key = JSON.stringify([
      options.baseURL,
      options.apiKey ?? null,
      options.modelId,
      options.headers ? Object.entries(options.headers) : null,
    ]);
    const slot = JSON.stringify([source.id, modelId]);
    let entry = last.get(slot);
    if (entry?.key !== key) last.set(slot, (entry = { key, model: create(options) }));
    return entry.model;
  };
}

/** 一个来源通过 Files API 发送图片用的上传；它的开关关着时没有 */
export type UploadsOf = (source: StoredSource) => FileUploads | undefined;

/**
 * 通过 Files API 发送图片：来源的开关关着时没有（照发图片的数据）；开着时给它的接口（地址、key、附加请求头，同模型对象，
 * 见 modelOptionsOf）和保留时间对应的上传，按这几样缓存，有一样变了下一次要的时候用 create 建新的。每个来源只留最近的
 * 一个，同 modelCache。上传记在主库里按账号（地址加 key）分，换了附加请求头、保留时间，已经上传的照样用
 */
export function fileUploadsCache(
  create: (options: ModelOptions & { days: number }) => FileUploads,
): UploadsOf {
  const last = new Map<string, { key: string; uploads: FileUploads }>();
  return (source) => {
    if (!source.filesApi) return undefined;
    const options = {
      ...modelOptionsOf(source, source.currentModel),
      days: source.filesApiDays,
    };
    const key = JSON.stringify([
      options.baseURL,
      options.apiKey ?? null,
      options.headers ? Object.entries(options.headers) : null,
      options.days,
    ]);
    let entry = last.get(source.id);
    if (entry?.key !== key) last.set(source.id, (entry = { key, uploads: create(options) }));
    return entry.uploads;
  };
}

/**
 * 这次回复、摘要用的工具（ADR-0023，见工具箱的 forReply）：tools 是此刻的工具清单，disabled 是开关关着的工具，
 * arrange 在能分派 worker 时换成她自己的那一份
 */
export type ReplyTools = {
  tools: readonly InstalledTool[];
  disabled: readonly string[];
  arrange?: ConversationSettings['arrangeTools'];
  /** 要用消息编号的工具（名字）：这一次给了其中一个时，用户消息带编号（核心的 messageIds） */
  messageIdTools?: ReadonlySet<string>;
};

/**
 * 交给核心的设置来源（ADR-0016）：每次调用都从当前的设置里取回复类的 12 项（秒、分钟换成毫秒），和此刻排好的几家模型来源
 * （sourcesFor，见 source-lists.ts；整理记忆和摘要另有一份），交给核心的都是明确的值，不靠「没给就用核心的
 * 默认值」。记忆的开关（ADR-0019）关着时，这次回复不带记忆，也不给记忆的三个工具（disabledTools）；图像描述生成
 * 关着时不给查看原图；worker 的开关关着时不给分派、中止 worker，能分派时格式说明里多一句讲它的事件（eventNote）；
 * 给了要用消息编号的工具时，用户消息带编号（messageIds）。
 * 工具清单总是给（ADR-0023，toolsOf）：此刻安装着的服务、凭据齐了的插件工具对应的那一份；创建会话时给核心的
 * 是全部可能出现的工具（只用来呈现历史），不能让核心退回去用它。能分派 worker 时她自己的那一份由 arrangeTools 换，
 * tools 仍是没换过的（worker 用它）。开关关着的工具接在 disabledTools 里（记忆的
 * 三个在前）。切段时整理记忆（ADR-0026）允许的工具见 curateToolsOf。unavailable 见 UnavailableTools。检索、读取历史消息这一次都给时，「之前的对话」
 * 那一节带上说明原文能查的附注（priorNotes），和工具清单取自同一份设置。核心在一次回复、一次摘要、一次估算上下文
 * 开始时调用它，分段的四项用到时调用它。conversation 是会话在哪里，她自己的那一份工具按它定（见 toolsOf、unavailable）；
 * 不给时照不知道是哪个会话处理
 */
export function conversationSource(
  settings: Pick<Settings, 'values' | 'modelSources'>,
  sourcesFor: SourcesFor,
  toolsOf: (conversation?: ConversationPlace) => ReplyTools,
  unavailable?: UnavailableTools,
): (conversation?: ConversationPlace) => ConversationSettings {
  const replyTools = replyToolsFrom(settings, toolsOf, unavailable);
  return (conversation) => {
    const values = settings.values();
    const modelSources = settings.modelSources();
    const sources = sourcesFor('reply', modelSources);
    const { tools, disabled, disabledTools, arrange, messageIdTools } = replyTools(conversation);
    const priorNotes = historyNotesFor(tools, disabledTools);
    const messageIds = tools.some(
      ({ definition: { name } }) => messageIdTools?.has(name) && !disabledTools.includes(name),
    );
    const contextLimit = contextLimitOf(modelSources);
    return {
      model: sources.sources[0].model,
      sources,
      summarySources: () => sourcesFor('summary', modelSources),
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
        ...(contextLimit ? { contextLimit } : {}),
      },
      memory: values.LUOLI_MEMORY,
      disabledTools,
      curateTools: curateToolsOf(values.LUOLI_MEMORY, values.LUOLI_MEMORY_CURATE, disabled),
      tools,
      ...(arrange ? { arrangeTools: arrange } : {}),
      ...(priorNotes ? { priorNotes } : {}),
      ...(disabledTools.includes(workerToolName) ? {} : { eventNote: workerEventNote }),
      ...(messageIds ? { messageIds } : {}),
    };
  };
}

/** worker 用的设置：和会话的一样，只有模型来源照 worker 的排 */
export function workerSource(
  conversationSettings: () => ConversationSettings,
  sourcesFor: SourcesFor,
): () => ConversationSettings {
  return () => {
    const sources = sourcesFor('worker');
    return { ...conversationSettings(), model: sources.sources[0].model, sources };
  };
}

/**
 * 交给核心的描述队列的设置来源（见核心的 captions.ts）：每次调用都从当前的设置里取图像描述生成的开关
 * （LUOLI_IMAGE_CAPTIONS）、重试次数，和排好的几家模型来源（和会话的设置来源用同一份缓存：同一张图回复和写描述只传
 * 一次），其中不支持图片的由核心去掉。核心在放进队列时看开关，开始写一张图时取一份
 */
export function captionSource(
  settings: Pick<Settings, 'values'>,
  sourcesFor: SourcesFor,
): () => CaptionSettings {
  return () => {
    const values = settings.values();
    const sources = sourcesFor('caption');
    return {
      enabled: values.LUOLI_IMAGE_CAPTIONS,
      model: sources.sources[0].model,
      sources,
      maxRetries: values.LUOLI_MAX_RETRIES,
    };
  };
}

/**
 * 合并往事用的设置（核心的 memory-merge.ts）：每次调用都从当前的设置里取排好的几家模型来源、重试次数、等首段和两段之间的
 * 时限、工具调用的时限（同整理记忆）。合并的请求不属于哪一段对话，核心不附加会话请求头。每次合并开始时取一份
 */
export function mergeSource(
  settings: Pick<Settings, 'values'>,
  sourcesFor: SourcesFor,
): () => MemoryMergeSettings {
  return () => {
    const values = settings.values();
    const sources = sourcesFor('merge');
    return {
      model: sources.sources[0].model,
      sources,
      maxRetries: values.LUOLI_MAX_RETRIES,
      timeouts: {
        firstChunkMs: values.LUOLI_FIRST_CHUNK_TIMEOUT * unitMs.seconds,
        chunkMs: values.LUOLI_CHUNK_TIMEOUT * unitMs.seconds,
        toolMs: values.LUOLI_TOOL_TIMEOUT * unitMs.seconds,
      },
    };
  };
}

/**
 * 概括用的设置（会话标题见 titles.ts，任务和 worker 的见 gists/service.ts）：每次调用都从当前的设置里取排好的几家模型来源、
 * 重试次数。每次开始时取一份
 */
export function gistSource(
  settings: Pick<Settings, 'values'>,
  sourcesFor: SourcesFor,
): () => GistSettings {
  return () => {
    const sources = sourcesFor('title');
    return {
      model: sources.sources[0].model,
      sources,
      maxRetries: settings.values().LUOLI_MAX_RETRIES,
    };
  };
}

/**
 * 定时合并往事开没开（到点时看一次）：记忆的总开关（LUOLI_MEMORY）和定期合并（LUOLI_MEMORY_MERGE）都开着
 */
export function mergeEnabled(settings: Pick<Settings, 'values'>): () => boolean {
  return () => {
    const values = settings.values();
    return values.LUOLI_MEMORY && values.LUOLI_MEMORY_MERGE;
  };
}

/**
 * 一个平台的会话用哪一种回复的排版说明（ADR-0020）：Telegram 会话在富文本开着时是 Markdown 与公式、
 * 关着时是纯文字；网页会话是 Markdown；CLI 会话是纯文字；别的平台不带。
 * 服务端不认识富文本接口、这次运行里退回普通消息时（自己搭的旧 Bot API 服务端）仍然照开关给
 */
export function replyFormatOf(platform: string, telegramRich: boolean): ReplyFormat | undefined {
  switch (platform) {
    case 'telegram':
      return telegramRich ? 'markdown-math' : 'plain';
    case 'web':
      return 'markdown';
    case 'cli':
      return 'plain';
    default:
      return undefined;
  }
}

/**
 * 交给会话管理的：按平台给出排版说明，Telegram 的富文本开关（LUOLI_TELEGRAM_RICH）每次都从当前的设置里取。
 * 核心在一次回复、一次摘要开始时取一次（见 createConversation 的 replyFormat），所以开关改了以后才开始的
 * 回复、摘要用新的
 */
export function replyFormats(
  settings: Pick<Settings, 'values'>,
): (platform: string) => ReplyFormat | undefined {
  return (platform) => replyFormatOf(platform, settings.values().LUOLI_TELEGRAM_RICH);
}

/**
 * 交给 Telegram 前端的设置（ADR-0016）：每次调用取当前设置里的这几项（秒、分钟换成毫秒，列表换成集合）。
 * 设置没变时（values() 还是同一份）给同一个对象，不为每条消息重建集合
 */
export function telegramSettings(settings: Pick<Settings, 'values'>): () => TelegramSettings {
  let last: { values: SettingValues; settings: TelegramSettings } | undefined;
  return () => {
    const values = settings.values();
    if (last?.values !== values) {
      last = {
        values,
        settings: {
          chats: new Set(values.LUOLI_TELEGRAM_CHATS),
          users: new Set(values.LUOLI_TELEGRAM_USERS),
          ...(values.LUOLI_TELEGRAM_OWNER === undefined
            ? {}
            : { owner: values.LUOLI_TELEGRAM_OWNER }),
          wakeWords: [...values.LUOLI_WAKE_WORDS],
          staleMs: values.LUOLI_TELEGRAM_STALE_MINUTES * unitMs.minutes,
          rich: values.LUOLI_TELEGRAM_RICH,
          usage: values.LUOLI_TELEGRAM_USAGE,
          waitMs: values.LUOLI_TELEGRAM_WAIT_SECONDS * unitMs.seconds,
          maxWaitMs: values.LUOLI_TELEGRAM_MAX_WAIT_SECONDS * unitMs.seconds,
        },
      };
    }
    return last.settings;
  };
}

/**
 * 连模型的密钥要记进秘密的：API key，附加请求头的整份文字和每个请求头的值（见 modelHeaderSecrets）
 */
export function modelSecretsOf(
  apiKey: string | undefined,
  headers: string | undefined,
): Array<string | undefined> {
  return [apiKey, ...modelHeaderSecrets(headers)];
}

/** 地址类（url）的项的名字：它们里面的凭据也记进秘密（ADR-0034，见 urlSecretsOf） */
const urlItemNames = coreCatalog.definitions
  .filter((definition) => definition.kind === 'url')
  .map((definition) => definition.name as SettingName);

/**
 * 设置里出现过的 API key（各模型来源的、向量服务的）、附加请求头，地址里的凭据（ADR-0034：用户名、密码、查询值，见
 * urlSecretsOf）都记进秘密（只增不减）：启动时设置文件里的和环境变量里的（被设置文件盖住的、不再用的也记），以后每次改成
 * 的在写设置文件、生效之前记
 */
export function trackModelSecrets(
  settings: Pick<Settings, 'values' | 'modelSources' | 'envRaw' | 'addEffect'>,
  secrets: Pick<Secrets, 'add'>,
): void {
  const add = (values: ReadonlyArray<string | undefined>) =>
    values.forEach((value) => secrets.add(value));
  const track = (values: SettingValues, { sources }: ModelSources) => {
    for (const { apiKey, headers, baseURL } of sources) {
      add([...modelSecretsOf(apiKey, headers), ...urlSecretsOf(baseURL)]);
    }
    add([values.LUOLI_EMBEDDING_API_KEY]);
    for (const name of urlItemNames) add(urlSecretsOf(values[name] as string | undefined));
  };
  add(modelSecretsOf(settings.envRaw('LUOLI_API_KEY'), settings.envRaw('LUOLI_MODEL_HEADERS')));
  add([settings.envRaw('LUOLI_EMBEDDING_API_KEY')]);
  for (const name of urlItemNames) add(urlSecretsOf(settings.envRaw(name)));
  track(settings.values(), settings.modelSources());
  settings.addEffect((after, next) => {
    track(after, next.modelSources);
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
