import type { SourceSpec } from '../feeds-db.js';
import { parseJson, type JsonValue } from '../services/json.js';
import { ServiceError, type ServiceErrorKind, type ServiceLayer } from '../services/layer.js';
import {
  checkMonitor,
  isMatchSource,
  sourceSpec,
  type MonitorDescription,
  type MonitorPurpose,
} from './describe.js';
import { extractItems, type ItemsResult, type MonitorItem } from './items.js';
import { matches } from './where.js';

// 照描述真的查一次（ADR-0014）：经服务层调接口（算进当天的请求数）→ 正文解析成 JSON（数字不走样）→
// 取条目。试跑、建监听任务、引擎每次查都走这一段

/**
 * 查一次的结果。不通过时 step 说是哪一步：call 调接口出错（kind、status 是服务层的类别与状态码，
 * 引擎据此决定多久以后再试）；parse 正文不是 JSON；items 返回的样子和描述对不上。error 是给她看的说明。
 * 通过时 itemsMissing：items 指到的那一段不存在（或是 null），按 0 条处理
 */
export type FetchResult =
  | Fetched
  | { ok: false; step: 'call'; error: string; kind: ServiceErrorKind; status?: number }
  | { ok: false; step: 'parse' | 'items'; error: string };

/** 查通了：取到的条目、警告、items 的路径是不是不存在 */
export type Fetched = Extract<ItemsResult, { ok: true }>;

/**
 * 照来源（sourceSpec 算出来的，或者引擎存着的来源）查一次，取出条目；认新旧那一项是空的来源是条件成立的
 * 任务的，按整体取（ADR-0015）。服务层以外的错误（feeds.db 出错、程序的毛病）照样抛出
 */
export async function fetchItems(
  layer: Pick<ServiceLayer, 'call'>,
  spec: SourceSpec,
  { signal }: { signal?: AbortSignal } = {},
): Promise<FetchResult> {
  let response;
  try {
    response = await layer.call(spec.service, spec.endpoint, spec.params, { signal });
  } catch (error) {
    if (!(error instanceof ServiceError)) throw error;
    return {
      ok: false,
      step: 'call',
      error: error.message,
      kind: error.kind,
      ...(error.status === undefined ? {} : { status: error.status }),
    };
  }
  let data: JsonValue;
  try {
    data = parseJson(response.body);
  } catch {
    const type = response.mimeType ?? '未标明类型';
    const cut = response.truncated ? '，且过长、仅读取了前 1 MB' : '';
    return {
      ok: false,
      step: 'parse',
      error: `服务返回的正文不是 JSON（${type}${cut}）。监听任务仅支持返回 JSON 的接口`,
    };
  }
  const extracted = extractItems(data, {
    items: spec.items,
    key: spec.key,
    trigger: isMatchSource(spec) ? 'match' : 'new',
  });
  if (!extracted.ok) return { ok: false, step: 'items', error: extracted.error };
  return extracted;
}

/** 查一次没通过时的说法：是哪一步、为什么（服务层的说明原样带上） */
export function fetchFailureText(failure: Extract<FetchResult, { ok: false }>): string {
  switch (failure.step) {
    case 'call':
      return `调用接口出错。${failure.error}`;
    case 'parse':
      return failure.error;
    case 'items':
      return `返回数据的结构与描述不符。${failure.error}`;
  }
}

/** 试跑的结果：通过时有描述、条目、每条符不符合 where、提醒、是不是单个对象（只有条件成立的任务会是） */
export type TrialResult =
  | {
      ok: true;
      monitor: MonitorDescription;
      items: MonitorItem[];
      /** 和 items 一一对应：符不符合 where（没写 where 时都符合） */
      matched: boolean[];
      warnings: string[];
      single: boolean;
    }
  | { ok: false; step: 'describe'; error: string }
  | (FetchFailure & { step: FetchFailure['step'] });

type FetchFailure = Extract<FetchResult, { ok: false }>;

/**
 * 试跑：静态检查 → 真的查一次 → 取条目 → 对每条算条件。不通过时说是哪一步、为什么
 * （描述的问题逐条列出；服务层的说明原样带上）
 */
export async function runTrial(
  layer: Pick<ServiceLayer, 'services' | 'check' | 'call'>,
  input: unknown,
  { purpose, signal }: { purpose: MonitorPurpose; signal?: AbortSignal },
): Promise<TrialResult> {
  const checked = checkMonitor(input, { services: layer, purpose });
  if (!checked.ok) {
    return { ok: false, step: 'describe', error: checked.problems.join('\n') };
  }
  const { monitor } = checked;
  const fetched = await fetchItems(layer, sourceSpec(monitor), { signal });
  if (!fetched.ok) return fetched;
  return {
    ok: true,
    monitor,
    items: fetched.items,
    matched: fetched.items.map((item) => matches(item.data, monitor.where)),
    warnings: fetched.warnings,
    single: fetched.single,
  };
}
