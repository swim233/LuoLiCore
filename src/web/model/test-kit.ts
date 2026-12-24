import type {
  ModelSource,
  ModelSourcesState,
  PromptItem,
  SettingItem,
  SettingValue,
  SettingsProbeRequest,
  SettingsProbeResponse,
} from '../../server/types';
import type { Api, ModelSourcesApi } from './api';
import { settings } from './settings';

/* 数据层（model/）的测试共用的装置：假的接口、设置 store 的重置、等一轮事件循环。
   假接口里每个调用都挂起，记下送了什么，结果由测试喊 ok 或 fail。 */

/** 等一轮事件循环：让刚发出的请求先挂起、让 await 之后的代码跑完 */
export const tick = () => new Promise<void>((res) => setTimeout(res, 0));

/** 一次挂起的请求：测试喊 ok 让它成功，喊 fail 让它抛错 */
interface Deferred<R> {
  ok(result: R): void;
  fail(e: unknown): void;
}
/** 改设置（PATCH）：成功时给改完以后的各项 */
export interface SaveCall extends Deferred<SettingItem[]> {
  values: Record<string, SettingValue | null>;
}
/** 模型来源接口的一次请求：调的是哪个方法，送了什么（照方法的参数） */
export interface SourceCall extends Deferred<unknown> {
  method: keyof ModelSourcesApi;
  args: unknown[];
}

/** 一个模型来源，名字、地址按 id 编 */
export const modelSource = (id: string, over: Partial<ModelSource> = {}): ModelSource => ({
  id,
  name: id,
  baseURL: `https://${id}.example.invalid/v1`,
  apiKeySet: true,
  headersSet: false,
  models: [{ id: 'demo-chat', contextLimit: null, images: true }],
  currentModel: 'demo-chat',
  sessionHeader: false,
  filesApi: false,
  filesApiDays: 7,
  ...over,
});

/** 只有一个来源、各用途都没另选 */
export const MODELS: ModelSourcesState = { sources: [modelSource('main')], purposes: {} };
/** 测试凭据（服务、工具） */
export interface ProbeCall extends Deferred<SettingsProbeResponse> {
  req: SettingsProbeRequest;
}
/** 保存一个提示词 */
export interface PromptSaveCall extends Deferred<PromptItem> {
  id: string;
  text: string;
}
/** 恢复一个提示词的默认内容 */
export interface PromptRestoreCall extends Deferred<PromptItem> {
  id: string;
}

/**
 * 假的接口，用 bindApi 绑上：改设置、测试凭据、保存和恢复提示词、模型来源的各个调用挂起，记在 saves、probes、
 * promptSaves、promptRestores、sourceCalls 里；别的方法由 extra 给（没给的，被调用时就是没有这个方法）。每个用例开头 clear()
 */
export function fakeApi(extra: Partial<Api> = {}) {
  const saves: SaveCall[] = [];
  const probes: ProbeCall[] = [];
  const promptSaves: PromptSaveCall[] = [];
  const promptRestores: PromptRestoreCall[] = [];
  const sourceCalls: SourceCall[] = [];
  const modelSources = new Proxy({} as ModelSourcesApi, {
    get:
      (_target, method: keyof ModelSourcesApi) =>
      (...args: unknown[]) =>
        new Promise((ok, fail) => sourceCalls.push({ method, args, ok, fail })),
  });
  const api = {
    patchSettings: (values) =>
      new Promise((res, fail) => saves.push({ values, ok: (items) => res({ items }), fail })),
    probeSettings: (req) => new Promise((ok, fail) => probes.push({ req, ok, fail })),
    savePrompt: (id, text) => new Promise((ok, fail) => promptSaves.push({ id, text, ok, fail })),
    restorePrompt: (id) => new Promise((ok, fail) => promptRestores.push({ id, ok, fail })),
    modelSources,
    ...extra,
  } as Partial<Api> as Api;
  const clear = () => {
    for (const calls of [saves, probes, promptSaves, promptRestores, sourceCalls]) calls.length = 0;
  };
  return { api, saves, probes, promptSaves, promptRestores, sourceCalls, clear };
}

/** 服务端那样应用一次修改：密钥只记有没有设置（空字符串是清除），别的项写进设置文件 */
export function applyPatch(values: Record<string, SettingValue | null>): SettingItem[] {
  return Object.values(settings.get().items).map((it) => {
    if (!(it.name in values)) return it;
    const v = values[it.name];
    if (it.kind === 'secret') return { ...it, set: v !== '' } as SettingItem;
    return { ...it, source: 'file', value: v } as SettingItem;
  });
}

/** 把设置 store 整份重置成「已读到」的样子：items 是各项，over 盖掉别的字段 */
export function resetSettings(
  items: readonly SettingItem[],
  over: Partial<ReturnType<typeof settings.get>> = {},
) {
  settings.set({
    load: 'ready',
    loadError: '',
    items: Object.fromEntries(items.map((item) => [item.name, item])),
    modelSources: MODELS,
    startup: [],
    tools: [],
    toolGroups: [],
    services: [],
    plugins: [],
    kept: [],
    systemTimeZone: '',
    pending: {},
    errors: {},
    busy: {},
    flash: {},
    ...over,
  });
}
