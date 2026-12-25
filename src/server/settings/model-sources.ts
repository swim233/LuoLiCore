import { randomBytes } from 'node:crypto';
import type { FilesApiDays, ModelChoice, ModelPurpose, SourceModel } from '../types.js';
import {
  definitionOf,
  normalizeRaw,
  parseValue,
  problemText,
  type SettingDefinition,
  type SettingName,
  type SettingProblem,
  type SettingValues,
} from './definitions.js';
import { hasMaskMark, maskUrl } from './mask-url.js';
import type { UpdateProblem } from './settings.js';

// 模型来源：一个来源是一个接口地址和那里能用的几个模型，照先后使用。这里是它的规矩：读设置文件里的那一块、从原来的七项
// 合出一个、每一种修改改完是什么样。都是纯函数，存和生效在 settings.ts。
// 设置文件里那一块的写法就是 ModelSources 这个对象

/** 一个来源（带着密钥，不能原样交给面板） */
export type StoredSource = {
  readonly id: string;
  readonly name: string;
  readonly baseURL: string;
  readonly apiKey?: string;
  /** 附加请求头的整份文字，每行一个「名称: 值」 */
  readonly headers?: string;
  readonly models: readonly SourceModel[];
  readonly currentModel: string;
  readonly sessionHeader: boolean;
  readonly filesApi: boolean;
  readonly filesApiDays: FilesApiDays;
};

export type ModelSources = {
  /** 照使用的先后，至少一个 */
  readonly sources: readonly [StoredSource, ...StoredSource[]];
  /** 没有的用途是「与回复相同」 */
  readonly purposes: Readonly<Partial<Record<ModelPurpose, ModelChoice>>>;
};

/** 请求一个来源的接口要的：地址、key、附加请求头、附不附加会话请求头 */
export type SourceEndpoint = Pick<StoredSource, 'baseURL' | 'apiKey' | 'headers' | 'sessionHeader'>;

const maxSources = 20;
const maxModels = 200;
const defaultSourceId = 'default';

const purposeLabels: Record<ModelPurpose, string> = {
  caption: '图片描述',
  title: '标题与 worker 摘要',
  merge: '合并往事',
  worker: 'worker',
  summary: '整理记忆与摘要',
};

export const isModelPurpose = (name: string): name is ModelPurpose =>
  Object.hasOwn(purposeLabels, name);

// ─── 原来的七项 ────────────────────────────────────────────────────────────

/** 没有单独存着来源时，由这七项合出一个；存了以后它们不再用，接口里也看不到、改不了 */
const legacyNames = [
  'LUOLI_BASE_URL',
  'LUOLI_API_KEY',
  'LUOLI_MODEL_HEADERS',
  'LUOLI_MODEL',
  'LUOLI_SESSION_HEADER',
  'LUOLI_FILES_API',
  'LUOLI_FILES_API_DAYS',
] as const satisfies readonly SettingName[];

type LegacyName = (typeof legacyNames)[number];

export const isLegacyModelItem = (name: string): name is LegacyName =>
  (legacyNames as readonly string[]).includes(name);

/** 由七项（合并过、必填的两项有值）合出来的一个来源 */
export function sourcesFromItems(values: Pick<SettingValues, LegacyName>): ModelSources {
  const model = values.LUOLI_MODEL!;
  return {
    sources: [
      {
        id: defaultSourceId,
        name: '默认',
        baseURL: values.LUOLI_BASE_URL!,
        ...(values.LUOLI_API_KEY === undefined ? {} : { apiKey: values.LUOLI_API_KEY }),
        ...(values.LUOLI_MODEL_HEADERS === undefined
          ? {}
          : { headers: values.LUOLI_MODEL_HEADERS }),
        models: [{ id: model, contextLimit: null, images: true }],
        currentModel: model,
        sessionHeader: values.LUOLI_SESSION_HEADER,
        filesApi: values.LUOLI_FILES_API,
        filesApiDays: values.LUOLI_FILES_API_DAYS as FilesApiDays,
      },
    ],
    purposes: {},
  };
}

/** 七项此刻的值，照第一个来源：插件读设置时仍按这七个名字读 */
export function itemsFromSources({
  sources: [first],
}: ModelSources): Pick<SettingValues, LegacyName> {
  return {
    LUOLI_BASE_URL: first.baseURL,
    LUOLI_API_KEY: first.apiKey,
    LUOLI_MODEL_HEADERS: first.headers,
    LUOLI_MODEL: first.currentModel,
    LUOLI_SESSION_HEADER: first.sessionHeader,
    LUOLI_FILES_API: first.filesApi,
    LUOLI_FILES_API_DAYS: first.filesApiDays,
  };
}

// ─── 一个来源的各项 ────────────────────────────────────────────────────────

const textField = (name: string, maxChars: number): SettingDefinition => ({
  name,
  group: 'model',
  kind: 'text',
  maxChars,
});
const nameField = textField('name', 40);
const modelIdField = textField('model', 200);
/** 设置文件里的模型 id 照原来那一项的长度查：由七项合出来的可能比 200 长，不能存下以后就启动不了 */
const fileModelIdField = definitionOf('LUOLI_MODEL');

/** 还没查完的来源：必填的可能还没有 */
type Draft = Omit<StoredSource, 'name' | 'baseURL' | 'currentModel'> &
  Partial<Pick<StoredSource, 'name' | 'baseURL' | 'currentModel'>>;

const blank = (id: string): Draft => ({
  id,
  models: [],
  sessionHeader: false,
  filesApi: false,
  filesApiDays: 7,
});

type Field = keyof StoredSource;

/** 收集不合规的地方；同一个字段只记第一处（模型的那几处各记各的） */
class Problems {
  readonly list: UpdateProblem[] = [];
  add(name: string, problem: SettingProblem, item?: number): undefined {
    if (item !== undefined || !this.has(name)) {
      this.list.push({ name, problem, ...(item === undefined ? {} : { item }) });
    }
  }
  has(name: string): boolean {
    return this.list.some((entry) => entry.name === name);
  }
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** 一段文字照定义查：空的（只有空白的也算）是没有 */
function textOf(
  definition: SettingDefinition,
  value: unknown,
  fail: (problem: SettingProblem) => void,
): string | undefined {
  if (typeof value !== 'string') {
    fail({ code: 'type' });
    return undefined;
  }
  const raw = normalizeRaw(value);
  if (raw === undefined) return undefined;
  const parsed = parseValue(definition, raw, value);
  if (parsed.ok) return parsed.value as string;
  fail(parsed.problem);
  return undefined;
}

/** 接口给的模型 id：不是文字、空的、太长的加不进来源，是 undefined */
export const modelIdOf = (value: unknown): string | undefined =>
  textOf(modelIdField, value, () => {});

/** 上下文上限；不合规时 undefined */
function contextLimitOf(
  value: unknown,
  fail: (problem: SettingProblem) => void,
): number | null | undefined {
  if (value === null) return null;
  if (typeof value !== 'number') fail({ code: 'type' });
  else if (Number.isSafeInteger(value) && value >= 1000 && value % 1000 === 0) return value;
  else fail({ code: 'context-limit' });
  return undefined;
}

/** 几个模型：不合规的记下第几个。没写上限是不限，没写支不支持图片是支持 */
function modelsOf(value: unknown, problems: Problems, idField = modelIdField): SourceModel[] {
  if (!Array.isArray(value)) {
    problems.add('models', { code: 'type' });
    return [];
  }
  return value.flatMap((entry: unknown, index): SourceModel[] => {
    let ok = true;
    const fail = (problem: SettingProblem) => {
      ok = false;
      problems.add('models', problem, index + 1);
    };
    if (!isObject(entry)) {
      fail({ code: 'type' });
      return [];
    }
    const { id: rawId, contextLimit: rawLimit = null, images = true, ...rest } = entry;
    if (Object.keys(rest).length > 0) fail({ code: 'unknown' });
    const id = textOf(idField, rawId ?? '', fail);
    if (id === undefined && ok) fail({ code: 'required' });
    const contextLimit = contextLimitOf(rawLimit, fail);
    if (typeof images !== 'boolean') fail({ code: 'type' });
    return ok ? [{ id: id!, contextLimit: contextLimit!, images: images as boolean }] : [];
  });
}

/** 去掉重复的，留前面的 */
function unique(models: readonly SourceModel[]): SourceModel[] {
  const seen = new Set<string>();
  return models.filter(({ id }) => !seen.has(id) && seen.add(id));
}

/**
 * 把 body 里写的几项盖到 base 上；allowed 以外的字段是不认识的。fromFile：读的是设置文件，里面存的就是原值，地址里有 ***
 * 也照收，模型 id 的长度照文件的查
 */
function overlay(
  base: Draft,
  body: Readonly<Record<string, unknown>>,
  allowed: readonly Field[],
  problems: Problems,
  { fromFile = false } = {},
): Draft {
  const next: { -readonly [K in keyof Draft]: Draft[K] } = { ...base };
  for (const [key, value] of Object.entries(body)) {
    const field = allowed.find((name) => name === key);
    const fail = (problem: SettingProblem) => problems.add(key, problem);
    switch (field) {
      case undefined:
        fail({ code: 'unknown' });
        break;
      case 'id':
      case 'name':
      case 'currentModel': {
        const text = textOf(field === 'name' ? nameField : fileModelIdField, value, fail);
        if (field === 'id') next.id = text ?? '';
        else next[field] = text;
        break;
      }
      case 'baseURL': {
        // 面板只拿得到抹过的样子：原样送回来是没改；照着它改了别处、留着 *** 的不知道原值，不收
        const sent = typeof value === 'string' && !fromFile ? normalizeRaw(value) : undefined;
        if (sent !== undefined && base.baseURL !== undefined && sent === maskUrl(base.baseURL)) {
          break;
        }
        if (sent !== undefined && hasMaskMark(sent)) fail({ code: 'masked-url' });
        else next.baseURL = textOf(definitionOf('LUOLI_BASE_URL'), value, fail);
        break;
      }
      case 'apiKey':
        next.apiKey = textOf(definitionOf('LUOLI_API_KEY'), value, fail);
        break;
      case 'headers':
        next.headers = textOf(definitionOf('LUOLI_MODEL_HEADERS'), value, fail);
        break;
      case 'models':
        next.models = modelsOf(value, problems, fromFile ? fileModelIdField : modelIdField);
        break;
      case 'sessionHeader':
      case 'filesApi':
        if (typeof value === 'boolean') next[field] = value;
        else fail({ code: 'type' });
        break;
      case 'filesApiDays': {
        const parsed = parseValue(definitionOf('LUOLI_FILES_API_DAYS'), String(value));
        if (typeof value !== 'number') fail({ code: 'type' });
        else if (parsed.ok) next.filesApiDays = parsed.value as FilesApiDays;
        else fail(parsed.problem);
        break;
      }
    }
  }
  return next;
}

/** 必填的几项填了没有；都填了就是一个完整的来源。填错了的上面已经记过，不再说没填 */
function complete(draft: Draft, problems: Problems): StoredSource | undefined {
  for (const field of ['name', 'baseURL', 'currentModel'] as const) {
    if (draft[field] === undefined) problems.add(field, { code: 'required' });
  }
  if (draft.models.length === 0) problems.add('models', { code: 'required' });
  if (problems.list.length > 0) return undefined;
  const { id, name, baseURL, apiKey, headers, models, currentModel } = draft;
  const { sessionHeader, filesApi, filesApiDays } = draft;
  // 写进设置文件就是这个次序。没有的 key、附加请求头不留着一个 undefined 的键：比较有没有变也照有没有这个键
  return {
    id,
    name: name!,
    baseURL: baseURL!,
    ...(apiKey === undefined ? {} : { apiKey }),
    ...(headers === undefined ? {} : { headers }),
    models,
    currentModel: currentModel!,
    sessionHeader,
    filesApi,
    filesApiDays,
  };
}

const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

const tooManySources = {
  code: 'too-many',
  max: maxSources,
  text: `来源最多 ${maxSources} 个`,
} as const;
const tooManyModels = {
  code: 'too-many',
  max: maxModels,
  text: `模型最多 ${maxModels} 个`,
} as const;

// ─── 设置文件里的一块 ──────────────────────────────────────────────────────

const fieldLabels: Record<Field, string> = {
  id: ' id',
  name: '名称',
  baseURL: '接口地址',
  apiKey: ' API key',
  headers: '附加请求头',
  models: '模型',
  currentModel: '当前模型',
  sessionHeader: '附加会话请求头',
  filesApi: '通过 Files API 发送图片',
  filesApiDays: '文件保留时间',
};

/**
 * 读设置文件里的那一块（启动时）。有误时一次列全，每处一行，写明是第几个来源的哪一项，不带值
 */
export function parseModelSources(
  block: unknown,
): { ok: true; modelSources: ModelSources } | { ok: false; lines: string[] } {
  if (!isObject(block)) return { ok: false, lines: ['modelSources 须为一个 JSON 对象'] };
  const { sources: rawSources, purposes: rawPurposes = {}, ...rest } = block;
  const lines = Object.keys(rest).map((key) => `不认识的项 modelSources.${key}`);
  if (!Array.isArray(rawSources)) lines.push('modelSources.sources 须为一个 JSON 数组');
  if (!isObject(rawPurposes)) lines.push('modelSources.purposes 须为一个 JSON 对象');
  if (!Array.isArray(rawSources) || !isObject(rawPurposes)) return { ok: false, lines };
  if (rawSources.length === 0) lines.push(problemText({ code: 'last-source' }));
  if (rawSources.length > maxSources) lines.push(tooManySources.text);

  const sources: Draft[] = [];
  for (const [index, raw] of (rawSources as unknown[]).entries()) {
    const at = `第 ${index + 1} 个来源`;
    if (!isObject(raw)) {
      lines.push(`${at}须为一个 JSON 对象`);
      continue;
    }
    const problems = new Problems();
    const draft = overlay(blank(''), raw, Object.keys(fieldLabels) as Field[], problems, {
      fromFile: true,
    });
    if (draft.id === '') problems.add('id', { code: 'required' });
    const { name, currentModel } = draft;
    if (name !== undefined && sources.some((other) => sameName(other.name ?? '', name))) {
      problems.add('name', { code: 'name-taken' });
    }
    if (draft.models.length > maxModels) problems.add('models', tooManyModels);
    if (
      currentModel !== undefined &&
      !problems.has('models') &&
      !draft.models.some(({ id }) => id === currentModel)
    ) {
      problems.add('currentModel', { code: 'model-missing' });
    }
    const source = complete(draft, problems);
    for (const { name: field, problem, item } of problems.list) {
      const label = fieldLabels[field as Field] ?? ` ${field}`;
      const where = item === undefined ? `${at}的${label}` : `${at}的第 ${item} 个模型`;
      lines.push(`${where}：${problemText(problem)}`);
    }
    if (unique(draft.models).length < draft.models.length) lines.push(`${at}的模型重复`);
    if (draft.id !== '' && sources.some(({ id }) => id === draft.id)) lines.push(`${at}的 id 重复`);
    sources.push(source ?? draft);
  }

  const purposes: Partial<Record<ModelPurpose, ModelChoice>> = {};
  for (const [purpose, value] of Object.entries(rawPurposes)) {
    if (!isModelPurpose(purpose)) {
      lines.push(`不认识的项 modelSources.purposes.${purpose}`);
      continue;
    }
    const choice = choiceOf(value);
    const problem = choice ? choiceProblem(sources, purpose, choice) : { code: 'type' as const };
    if (problem) lines.push(`${purposeLabels[purpose]}：${problemText(problem)}`);
    else purposes[purpose] = choice!;
  }
  if (lines.length > 0) return { ok: false, lines };
  return {
    ok: true,
    modelSources: { sources: sources as unknown as ModelSources['sources'], purposes },
  };
}

// ─── 各用途 ────────────────────────────────────────────────────────────────

function choiceOf(value: unknown): ModelChoice | undefined {
  if (!isObject(value)) return undefined;
  const { source, model, ...rest } = value;
  if (typeof source !== 'string' || typeof model !== 'string') return undefined;
  return Object.keys(rest).length > 0 ? undefined : { source, model };
}

/** 一个用途选的模型合不合规 */
function choiceProblem(
  sources: ReadonlyArray<Pick<StoredSource, 'id' | 'models'>>,
  purpose: ModelPurpose,
  choice: ModelChoice,
): SettingProblem | undefined {
  const source = sources.find(({ id }) => id === choice.source);
  if (!source) return { code: 'source-missing' };
  const model = source.models.find(({ id }) => id === choice.model);
  if (!model) return { code: 'model-missing' };
  return purpose === 'caption' && !model.images ? { code: 'no-images' } : undefined;
}

// ─── 修改 ──────────────────────────────────────────────────────────────────

/** 一次修改改完以后的样子，和要另外交给面板的（result）；不合规时什么都不改 */
export type SourcesEdit<T> = (
  now: ModelSources,
) => { ok: true; next: ModelSources; result: T } | { ok: false; problems: UpdateProblem[] };

type Body = Readonly<Record<string, unknown>>;

const refused = (name: string, problem: SettingProblem) => ({
  ok: false as const,
  problems: [{ name, problem }],
});

const isMissing = { code: 'source-missing' } as const;

/** 改 id 是 id 的来源；change 给出改完以后的，不合规时记进 problems */
function editSource<T>(
  id: string,
  change: (source: StoredSource, problems: Problems, now: ModelSources) => [StoredSource, T],
): SourcesEdit<T> {
  return (now) => {
    const at = now.sources.findIndex((source) => source.id === id);
    if (at < 0) return refused('id', isMissing);
    const problems = new Problems();
    const [changed, result] = change(now.sources[at]!, problems, now);
    if (problems.list.length > 0) return { ok: false, problems: problems.list };
    const sources = now.sources.with(at, changed) as [StoredSource, ...StoredSource[]];
    return { ok: true, next: { ...now, sources }, result };
  };
}

export function addSource(body: Body): SourcesEdit<{ id: string }> {
  return (now) => {
    const problems = new Problems();
    if (now.sources.length >= maxSources) problems.add('id', tooManySources);
    const id = randomBytes(6).toString('hex');
    const allowed = ['name', 'baseURL', 'apiKey', 'headers', 'models'] as const;
    const draft = overlay(blank(id), body, allowed, problems);
    const models = unique(draft.models);
    if (models.length > maxModels) problems.add('models', tooManyModels);
    checkName(draft.name, now.sources, problems);
    // 没有模型时只说没填模型，不再说没填当前的模型
    const source = complete({ ...draft, models, currentModel: models[0]?.id ?? '' }, problems);
    if (!source) return { ok: false, problems: problems.list };
    return { ok: true, next: { ...now, sources: [...now.sources, source] }, result: { id } };
  };
}

function checkName(
  name: string | undefined,
  others: readonly StoredSource[],
  problems: Problems,
): void {
  if (name !== undefined && others.some((other) => sameName(other.name, name))) {
    problems.add('name', { code: 'name-taken' });
  }
}

export function patchSource(id: string, body: Body): SourcesEdit<undefined> {
  return editSource(id, (source, problems, now) => {
    const allowed = [
      'name',
      'baseURL',
      'apiKey',
      'headers',
      'currentModel',
      'sessionHeader',
      'filesApi',
      'filesApiDays',
    ] as const;
    const draft = overlay(source, body, allowed, problems);
    checkName(
      draft.name,
      now.sources.filter((other) => other.id !== id),
      problems,
    );
    const { currentModel } = draft;
    if (currentModel !== undefined && !source.models.some((model) => model.id === currentModel)) {
      problems.add('currentModel', { code: 'model-missing' });
    }
    return [complete(draft, problems) ?? source, undefined];
  });
}

export function removeSource(id: string): SourcesEdit<undefined> {
  return (now) => {
    if (!now.sources.some((source) => source.id === id)) return refused('id', isMissing);
    const [first, ...rest] = now.sources.filter((source) => source.id !== id);
    if (!first) return refused('id', { code: 'last-source' });
    return { ok: true, next: { ...now, sources: [first, ...rest] }, result: undefined };
  };
}

export function orderSources(body: Body): SourcesEdit<undefined> {
  return (now) => {
    const { ids, ...rest } = body;
    const [unknown] = Object.keys(rest);
    if (unknown !== undefined) return refused(unknown, { code: 'unknown' });
    if (!isStrings(ids)) return refused('ids', { code: 'type' });
    const sources = [...new Set(ids)].flatMap(
      (id) => now.sources.find((source) => source.id === id) ?? [],
    ) as [StoredSource, ...StoredSource[]];
    if (sources.length !== now.sources.length || ids.length !== sources.length) {
      return refused('ids', { code: 'order-stale' });
    }
    return { ok: true, next: { ...now, sources }, result: undefined };
  };
}

const isStrings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string');

/** 只许 allowed 这几个字段 */
function onlyFields(body: Body, allowed: readonly string[], problems: Problems): void {
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) problems.add(key, { code: 'unknown' });
  }
}

/** 已经有的跳过；added 是真的加了的 */
export function addModels(id: string, body: Body): SourcesEdit<{ added: string[] }> {
  return editSource(id, (source, problems) => {
    onlyFields(body, ['models'], problems);
    const given = modelsOf(body.models, problems);
    if (given.length === 0) problems.add('models', { code: 'required' });
    const added = unique(given).filter(
      (model) => !source.models.some((existing) => existing.id === model.id),
    );
    const models = [...source.models, ...added];
    if (added.length > 0 && models.length > maxModels) problems.add('models', tooManyModels);
    return [{ ...source, models }, { added: added.map((model) => model.id) }];
  });
}

export function patchModel(id: string, body: Body): SourcesEdit<undefined> {
  return editSource(id, (source, problems) => {
    onlyFields(body, ['model', 'contextLimit', 'images'], problems);
    const { model: modelId, contextLimit: rawLimit, images } = body;
    const model = source.models.find((entry) => entry.id === modelId);
    if (!model) problems.add('model', { code: 'model-missing' });
    const contextLimit =
      rawLimit === undefined
        ? undefined
        : contextLimitOf(rawLimit, (problem) => problems.add('contextLimit', problem));
    if (images !== undefined && typeof images !== 'boolean') {
      problems.add('images', { code: 'type' });
    }
    const changed = {
      ...(contextLimit === undefined ? {} : { contextLimit }),
      ...(typeof images === 'boolean' ? { images } : {}),
    };
    const models = source.models.map((entry) =>
      entry === model ? { ...entry, ...changed } : entry,
    );
    return [{ ...source, models }, undefined];
  });
}

/** 已经没有的不管 */
export function removeModels(id: string, body: Body): SourcesEdit<undefined> {
  return editSource(id, (source, problems) => {
    onlyFields(body, ['models'], problems);
    const { models: ids } = body;
    if (!isStrings(ids)) {
      problems.add('models', { code: 'type' });
      return [source, undefined];
    }
    if (ids.includes(source.currentModel)) problems.add('models', { code: 'model-in-use' });
    const models = source.models.filter((model) => !ids.includes(model.id));
    return [{ ...source, models }, undefined];
  });
}

export function choosePurpose(purpose: ModelPurpose, body: Body): SourcesEdit<undefined> {
  return (now) => {
    const { choice: value, ...rest } = body;
    const [unknown] = Object.keys(rest);
    if (unknown !== undefined) return refused(unknown, { code: 'unknown' });
    const purposes = { ...now.purposes };
    if (value === null) delete purposes[purpose];
    else {
      const choice = choiceOf(value);
      if (!choice) return refused('choice', { code: 'type' });
      const problem = choiceProblem(now.sources, purpose, choice);
      if (problem) return refused('choice', problem);
      purposes[purpose] = choice;
    }
    return { ok: true, next: { ...now, purposes }, result: undefined };
  };
}

/** 指着的来源、模型没有了，或者图片描述的改成了不支持图片：那一项改回「与回复相同」 */
export function withValidPurposes(now: ModelSources): ModelSources {
  const kept = Object.entries(now.purposes).filter(
    ([purpose, choice]) => !choiceProblem(now.sources, purpose as ModelPurpose, choice),
  );
  return { ...now, purposes: Object.fromEntries(kept) };
}

/** 改了什么，只有 id 和字段名（记日志用） */
export type SourcesDiff = {
  added?: string[];
  removed?: string[];
  /** 来源的 id → 变了的字段 */
  changed?: Record<string, string[]>;
  reordered?: true;
  purposes?: string[];
};

/** 前后比一遍；没有变时是空的 */
export function sourcesDiff(before: ModelSources, after: ModelSources): SourcesDiff {
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const idsIn = (list: ModelSources, other: ModelSources) =>
    list.sources.map(({ id }) => id).filter((id) => other.sources.some((item) => item.id === id));
  const added = after.sources.filter(({ id }) => !idsIn(before, after).includes(id));
  const removed = before.sources.filter(({ id }) => !idsIn(after, before).includes(id));
  const changed = after.sources.flatMap((source) => {
    const old = before.sources.find(({ id }) => id === source.id);
    if (!old) return [];
    const fields = (Object.keys(fieldLabels) as Field[]).filter(
      (field) => !same(old[field], source[field]),
    );
    return fields.length > 0 ? [[source.id, fields] as const] : [];
  });
  const purposes = (Object.keys(purposeLabels) as ModelPurpose[]).filter(
    (purpose) => !same(before.purposes[purpose], after.purposes[purpose]),
  );
  return {
    ...(added.length > 0 ? { added: added.map(({ id }) => id) } : {}),
    ...(removed.length > 0 ? { removed: removed.map(({ id }) => id) } : {}),
    ...(changed.length > 0 ? { changed: Object.fromEntries(changed) } : {}),
    ...(same(idsIn(before, after), idsIn(after, before)) ? {} : { reordered: true }),
    ...(purposes.length > 0 ? { purposes } : {}),
  };
}

// ─── 测试连接、获取模型列表 ────────────────────────────────────────────────

/** 两处的地址、key、附加请求头都一样 */
export const sameEndpoint = (a: SourceEndpoint, b: SourceEndpoint): boolean =>
  a.baseURL === b.baseURL && a.apiKey === b.apiKey && a.headers === b.headers;

/**
 * 草稿叠到存着的来源上（没给 source 时是新来源），给出要请求的接口。withModel：还要用哪个模型（测试连接），没写时是
 * 来源当前的
 */
export function endpointFromDraft(
  now: ModelSources,
  body: Body,
  { withModel }: { withModel: boolean },
):
  | { ok: true; endpoint: SourceEndpoint; model?: string }
  | { ok: false; problems: UpdateProblem[] } {
  const { source: id, ...fields } = body;
  const problems = new Problems();
  const stored = now.sources.find((source) => source.id === id);
  if (id !== undefined && !stored) problems.add('source', isMissing);
  const { model: rawModel, ...rest } = fields;
  const allowed = ['baseURL', 'apiKey', 'headers'] as const;
  const draft = overlay(stored ?? blank(''), withModel ? rest : fields, allowed, problems);
  const model =
    rawModel === undefined
      ? stored?.currentModel
      : textOf(modelIdField, rawModel, (problem) => problems.add('model', problem));
  if (id === undefined || stored) {
    if (draft.baseURL === undefined) problems.add('baseURL', { code: 'required' });
    if (withModel && model === undefined) problems.add('model', { code: 'required' });
  }
  if (problems.list.length > 0) return { ok: false, problems: problems.list };
  const { baseURL, apiKey, headers, sessionHeader } = draft;
  return {
    ok: true,
    endpoint: { baseURL: baseURL!, apiKey, headers, sessionHeader },
    ...(withModel ? { model: model! } : {}),
  };
}
