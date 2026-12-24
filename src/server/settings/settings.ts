import type { Logger } from '../../core/index.js';
import type { Env } from '../../shared/config.js';
import type { SettingSource } from '../types.js';
import {
  canonicalRaw,
  coreCatalog,
  createCatalog,
  defaultFor,
  defaultOf,
  isSettingName,
  normalizeRaw,
  parseValue,
  problemText,
  rawFromValue,
  type PluginSettingDefinition,
  type SettingCatalog,
  type SettingName,
  type SettingProblem,
  type SettingValues,
} from './definitions.js';
import { writeSettingsFile } from './file.js';
import { hasMaskMark, maskUrl } from './mask-url.js';
import { blockOfIn, noKept, pluginOrderOf, type FileLayout, type KeptSettings } from './layout.js';
import {
  isLegacyModelItem,
  itemsFromSources,
  sourcesDiff,
  sourcesFromItems,
  withValidPurposes,
  type ModelSources,
  type SourcesDiff,
  type SourcesEdit,
} from './model-sources.js';

// 三层（ADR-0016）：默认值、环境变量、设置文件，后面的盖过前面的。
// 一项的原始值：设置文件里有这个键就用设置文件里的（值是空字符串时就是「未设置」，用默认值，不退回环境变量），
// 没有时用环境变量里的。校验分三处，问题一次列全：环境变量里设了的每一项（被设置文件盖住的也查，
// 恢复时要退回它）；设置文件里的每一项；合并以后（必填的两项有值、等待合并不大于最长等待）。
// 插件的项（ADR-0023）照定义表（SettingCatalog）一起合并、校验；原有的项和插件的项分两份给出：
// 前者的名字和值有静态的类型，后者按名字取。
// 模型的接口那七项（见 model-sources.ts）合出一个模型来源；第一次改来源以后，来源单独存在设置文件的一块里，这七项哪一层的都
// 不再看

/** 一项此刻的样子：名字 N，解析好的值的类型 V */
type StateOf<N extends string, V> = {
  readonly name: N;
  readonly source: SettingSource;
  /** 生效的原始值（去掉了首尾空白）；未设置（用默认值）时没有 */
  readonly raw?: string;
  /** 解析好的值；未设置时是默认值 */
  readonly value: V;
  /** 来历是 file 时：从设置文件里拿掉以后（恢复）是什么 */
  readonly fallback?: {
    readonly source: 'env' | 'default';
    readonly raw?: string;
    readonly value: V;
  };
};

/** 原有的一项设置此刻的样子 */
export type SettingState<N extends SettingName = SettingName> = StateOf<N, SettingValues[N]>;

/** 插件的一项的值（ADR-0023）：凭据是字符串（未设置时 undefined），整数是数字，开关是布尔 */
export type PluginValue = string | number | boolean | undefined;

/**
 * 插件的一项此刻的样子（名字、值的类型是运行时的）。能由文件给出的凭据另带 file：那个环境变量的名字、
 * 启动时设没设（不带路径）
 */
export type PluginSettingState = StateOf<string, PluginValue> & {
  readonly file?: { readonly env: string; readonly set: boolean };
};

/** 解析时的一项（原有的、插件的都是） */
type AnyState = StateOf<string, unknown> & {
  readonly file?: { readonly env: string; readonly set: boolean };
};

/** 设置文件里一个键的问题（不是哪一项的值不合规） */
export type FileKeyIssue =
  | { kind: 'not-string'; name: string }
  | { kind: 'unknown'; key: string }
  | { kind: 'startup'; key: string };

/** 一项的值不合规（name 是表里的名字，原有的、插件的都可能） */
export type SettingIssue = { name: string; problem: SettingProblem };

export type ResolveResult =
  | {
      ok: true;
      /** 原有的项，照表里的次序 */
      items: SettingState[];
      /** 插件的项，照表里的次序 */
      plugin: PluginSettingState[];
    }
  | {
      ok: false;
      /** 环境变量里设了、不合规的项（照表里的次序） */
      env: SettingIssue[];
      /** 设置文件里的问题：表里的项照表里的次序在前，不认识的键照文件里的次序在后 */
      file: Array<SettingIssue | FileKeyIssue>;
      /** 合并以后的问题 */
      merged: SettingIssue[];
    };

/**
 * 合并三层，得出每一项的值和来历。file 是设置文件里的对象（没有设置文件时不给）；
 * startupNames：启动项的名字，写进设置文件时单独说一句；catalog：定义表（插件的项接在原有的后面），
 * 不给时只有原有的项；ownSources：模型来源已经单独存着，接口那七项不查、不在结果里
 */
export function resolveSettings({
  env,
  file,
  systemUser,
  startupNames = [],
  catalog = coreCatalog,
  ownSources = false,
}: {
  env: Env;
  file?: Readonly<Record<string, unknown>>;
  systemUser: () => string;
  startupNames?: readonly string[];
  catalog?: SettingCatalog;
  ownSources?: boolean;
}): ResolveResult {
  const definitions = ownSources
    ? catalog.definitions.filter(({ name }) => !isLegacyModelItem(name))
    : catalog.definitions;
  const envIssues: SettingIssue[] = [];
  const fileIssues: Array<SettingIssue | FileKeyIssue> = [];
  const keyIssues: FileKeyIssue[] = [];
  const merged: SettingIssue[] = [];

  // 设置文件里表里有的键：值是字符串的留下来
  const fromFile = new Map<string, string>();
  const notString = new Set<string>();
  for (const [key, value] of Object.entries(file ?? {})) {
    if (!catalog.get(key)) {
      keyIssues.push({ kind: startupNames.includes(key) ? 'startup' : 'unknown', key });
    } else if (typeof value !== 'string') {
      notString.add(key);
    } else {
      fromFile.set(key, value);
    }
  }

  const states: AnyState[] = [];
  // 生效的那一层合规的项（合并以后的检查只看它们）
  const valid = new Map<string, AnyState>();
  for (const definition of definitions) {
    const { name } = definition;
    const defaultValue = defaultFor(definition, systemUser);
    // 能由文件给出的凭据：那个环境变量（启动项）设没设
    const fileEnv = catalog.pluginOf(name)?.fileEnv;
    const fileInfo = fileEnv
      ? { file: { env: fileEnv, set: normalizeRaw(env[fileEnv]) !== undefined } }
      : {};

    const envRaw = normalizeRaw(env[name]);
    let envValue: unknown;
    let envOk = true;
    if (envRaw !== undefined) {
      const parsed = parseValue(definition, envRaw, env[name]);
      if (parsed.ok) envValue = parsed.value;
      else {
        envOk = false;
        envIssues.push({ name, problem: parsed.problem });
      }
    }
    const below =
      envRaw === undefined
        ? ({ source: 'default', value: defaultValue } as const)
        : ({ source: 'env', raw: envRaw, value: envValue } as const);

    if (notString.has(name)) {
      fileIssues.push({ kind: 'not-string', name });
      continue;
    }
    if (!fromFile.has(name)) {
      if (!envOk) continue;
      const state: AnyState = { name, ...below, ...fileInfo };
      states.push(state);
      valid.set(name, state);
      continue;
    }

    const fileRaw = normalizeRaw(fromFile.get(name));
    let state: AnyState;
    if (fileRaw === undefined) {
      // 写成空的：算未设置、用默认值，不退回环境变量；keepEmpty 的项（向量服务的两个前缀）就是空的
      const keepEmpty = definition.kind === 'text' && definition.keepEmpty === true;
      state = {
        name,
        source: 'file',
        value: keepEmpty ? '' : defaultValue,
        fallback: below,
        ...fileInfo,
      };
    } else {
      const parsed = parseValue(definition, fileRaw, fromFile.get(name));
      if (!parsed.ok) {
        fileIssues.push({ name, problem: parsed.problem });
        continue;
      }
      state = {
        name,
        source: 'file',
        raw: fileRaw,
        value: parsed.value,
        fallback: below,
        ...fileInfo,
      };
    }
    states.push(state);
    valid.set(name, state);
  }
  fileIssues.push(...keyIssues);

  // 合并以后：必填的有值；等待合并不大于最长等待
  for (const definition of definitions) {
    const state = valid.get(definition.name);
    if (definition.required && state && state.raw === undefined) {
      merged.push({ name: definition.name, problem: { code: 'required' } });
    }
  }
  const wait = valid.get('LUOLI_TELEGRAM_WAIT_SECONDS');
  const maxWait = valid.get('LUOLI_TELEGRAM_MAX_WAIT_SECONDS');
  if (wait && maxWait && (wait.value as number) > (maxWait.value as number)) {
    merged.push({ name: 'LUOLI_TELEGRAM_WAIT_SECONDS', problem: { code: 'wait-order' } });
  }

  if (envIssues.length > 0 || fileIssues.length > 0 || merged.length > 0) {
    return { ok: false, env: envIssues, file: fileIssues, merged };
  }
  // 原有的项的值照定义表解析，类型就是 SettingValues 里写的；插件的项的值是字符串、数字、布尔或未设置
  return {
    ok: true,
    items: states.filter((state) => isSettingName(state.name)) as SettingState[],
    plugin: states.filter((state) => !isSettingName(state.name)) as PluginSettingState[],
  };
}

/** 一项设置的问题写成一行（启动时打到终端）：变量名接原因；不带值 */
export function issueLine(issue: SettingIssue | FileKeyIssue): string {
  if (!('kind' in issue)) return `${issue.name} ${problemText(issue.problem)}`;
  switch (issue.kind) {
    case 'not-string':
      return `${issue.name} 的值须为字符串`;
    case 'unknown':
      return `不认识的项 ${issue.key}`;
    case 'startup':
      return `${issue.key} 是启动项，不可写在设置文件中`;
  }
}

/**
 * 一次成功的修改：改了哪几项、恢复了哪几项（按请求里的次序，原有的项、插件的项都可能），原有的项改之前
 * 和之后的值（插件的项此刻的值从 pluginItems、pluginValue 取）
 */
export type SettingsChange = {
  /** 设置文件里写了新值的项 */
  readonly changed: readonly string[];
  /** 从设置文件里拿掉的项 */
  readonly restored: readonly string[];
  readonly before: SettingValues;
  readonly after: SettingValues;
};

/** 一次修改改完以后的样子（还没存）：原有的项的值、插件的各项、模型来源（检查、副作用用） */
export type SettingsNext = {
  readonly values: SettingValues;
  readonly plugin: readonly PluginSettingState[];
  readonly modelSources: ModelSources;
};

/**
 * 修改时的额外检查（ADR-0023：一个服务的凭据一起检查）：拿改完以后的样子和这次请求动了哪几项（名字），
 * 给出不过的项（没有时是空的）。在逐项校验、两项之间的约束都过了以后调用；有不过的，整个请求不存。
 * 只读，不做别的事
 */
export type SettingsCheck = (
  next: SettingsNext,
  touched: readonly string[],
) => readonly UpdateProblem[];

/** 修改里不过的一项：name 是请求里的名字（不认识的也照原样）；item 是模型来源的 models 里的第几个（从 1 数） */
export type UpdateProblem = { name: string; problem: SettingProblem; item?: number };

/**
 * 修改的结果。ok 时 change 是这次的变化；这次没有让任何一项变（值和原来存的一样、恢复一个本来就不在
 * 设置文件里的项）时没有 change，什么都没做。不 ok 时什么都没动，problems 一次列全
 */
export type UpdateResult =
  { ok: true; change?: SettingsChange } | { ok: false; problems: UpdateProblem[] };

/** 改模型来源的结果：result 是这次修改另外给的（如新来源的 id），diff 是改了什么，没有变时是空的 */
export type SourcesUpdateResult<T> =
  { ok: true; result: T; diff: SourcesDiff } | { ok: false; problems: UpdateProblem[] };

/**
 * 只看不存（向量服务的测试连接、测试凭据）的结果：ok 时 values 是把送来的叠到当前的设置上以后原有的项的值，plugin 是
 * 插件的各项叠好以后的样子
 */
export type PreviewResult =
  | { ok: true; values: SettingValues; plugin: readonly PluginSettingState[] }
  | { ok: false; problems: UpdateProblem[] };

/** 写设置文件失败：内存里的设置没变。message 是系统给的原因（不带值） */
export class SettingsWriteError extends Error {
  constructor(readonly cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.name = 'SettingsWriteError';
  }
}

/**
 * 生效之前要先做、可能失败的事没做成（如请求记录打不开）：什么都没存。reason 是给人看的一句
 * （「请求记录打开失败」），message 是系统给的原因
 */
export class SettingsApplyError extends Error {
  constructor(
    readonly reason: string,
    readonly cause: unknown,
  ) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.name = 'SettingsApplyError';
  }
}

/**
 * 一次修改带出来的副作用（打开、关闭请求记录，记下新的 API key……）：拿改完以后的值准备，返回生效、
 * 放弃两个口子；和现在一样、没有要做的事时返回 undefined。准备失败抛 SettingsApplyError（别的错照原样
 * 抛给 update 的调用方）
 */
export type SettingsEffect = (
  after: SettingValues,
  next: SettingsNext,
) => PreparedEffect | undefined;

/**
 * 准备好的副作用：写好设置文件、换好内存以后生效；写文件失败、别的副作用准备失败时放弃。两个都不抛错（出错由副作用
 * 自己记日志）；万一抛了，记一行 settings.effect_failed，不影响别的副作用和修改本身
 */
export type PreparedEffect = {
  commit(): Promise<void> | void;
  abort(): void;
};

/**
 * 当前的设置：各项的原始值、解析好的值、来历。启动时定下来，运行中经 update 改（ADR-0016）；
 * 用到设置的地方都在用到时取当时的值
 */
export type Settings = {
  /** 设置文件的路径（照 LUOLI_SETTINGS_FILE，没设时在数据库所在目录下） */
  readonly path: string;
  /**
   * 定义表：原有的项加上插件的项（ADR-0023）。插件的工具的开关、服务的三项在插件注册以后才进表、卸载以后
   * 出表（ADR-0030，见 define），取的是此刻的
   */
  readonly catalog: SettingCatalog;
  /** 原有的项此刻的样子，照表里的次序。模型的接口那七项只在来源还没有单独存着时有 */
  items(): readonly SettingState[];
  /** 原有的项此刻解析好的值。模型的接口那七项总是有，是第一个来源的 */
  values(): SettingValues;
  /** 模型来源和各用途选的模型 */
  modelSources(): ModelSources;
  /** 一项在启动时的环境变量里的原始值，被设置文件盖住的、不再用的也给（记要抹掉的秘密用） */
  envRaw(name: SettingName): string | undefined;
  /** 插件的项此刻的样子，照表里的次序（ADR-0023） */
  pluginItems(): readonly PluginSettingState[];
  /** 插件的一项此刻解析好的值（按名字取）；不是插件的项、未设置的凭据是 undefined */
  pluginValue(name: string): PluginValue;
  /** 一项的默认值（LUOLI_WEB_NAME 是系统用户名）；没有默认值的是 undefined */
  defaultOf<N extends SettingName>(name: N): SettingValues[N];
  /**
   * 修改：values 是「名字 → 新的值」（写法同 GET 的 items，见 rawFromValue）或「名字 → null」（恢复：
   * 从设置文件里拿掉，退回环境变量里的值或默认值）。空字符串、空数组在设置文件里写成 ""，算未设置、
   * 用默认值，不退回环境变量。
   * 原有的项、插件的项（ADR-0023）都收。
   * 先校验（不认识的、启动项、类型、和启动时同一套解析，改完以后两项之间的约束，再是登记的额外检查，见
   * addCheck），问题一次列全，有一项不过就都不动；都过了才准备副作用（见 addEffect）、写设置文件（没动的
   * 插件的项照内存里的原样写回）、换掉内存里的、让副作用生效、通知订阅的人。
   * 修改一个一个做：从校验到生效在同一串里，同时来的两次都落得下，后一次看得到前一次的结果。
   * 副作用准备失败时抛 SettingsApplyError，写文件失败时抛 SettingsWriteError；都是什么都没变
   * （准备好的副作用已放弃）
   */
  update(values: Readonly<Record<string, unknown>>): Promise<UpdateResult>;
  /**
   * 改模型来源：edit 拿此刻的来源给出改完以后的。和 update 排在同一串里，写文件、副作用、通知、失败时都同它；没有变时
   * 什么都不做。第一次有变化时，此刻合出来的来源连同修改写进设置文件单独的一块，原来的七项在同一次写里去掉
   */
  updateModelSources<T>(edit: SourcesEdit<T>): Promise<SourcesUpdateResult<T>>;
  /**
   * 只看不存：照 update 的规矩校验（不跑额外检查），把送来的叠到当前的设置上，给出叠好以后的值。only 是允许
   * 送的项（原有的、插件的项都可以），别的名字（含不认识的）回 not-testable。不写文件、不换内存、不准备副作用、
   * 不通知
   */
  preview(values: Readonly<Record<string, unknown>>, only: readonly string[]): PreviewResult;
  /**
   * 登记一个副作用：之后的每次修改都先用改完以后的值准备它（见 update）。按登记的先后准备、生效。
   * 返回取消登记的函数
   */
  addEffect(effect: SettingsEffect): () => void;
  /** 登记一个额外检查（见 SettingsCheck）：之后的每次修改都跑。返回取消登记的函数 */
  addCheck(check: SettingsCheck): () => void;
  /**
   * 订阅成功的修改（内存已经换好、副作用生效以后，在修改的那一串里调用）。订阅者自己处理出错：
   * 它抛的错这里只记一行 settings.listener_failed，不影响修改本身和别的订阅者。返回取消订阅的函数
   */
  subscribe(listener: (change: SettingsChange) => void): () => void;
  /**
   * 照现在的写法（插件的项在各自的块里，ADR-0030）把设置文件整份写一次，内容不变（启动时迁移老的写法用）。
   * 排在修改的那一串里。写失败时抛 SettingsWriteError，内存里的不变
   */
  rewrite(): Promise<void>;
  /**
   * 换掉插件的项的定义（ADR-0030：插件注册、撤销了工具和服务以后），排在修改的那一串里。设置文件里的值不丢：
   * 出表的项的值转成原样留着的（写回它的块里），留着的键这次进了表、写在它所属的块里（或在最外层等着认领）的
   * 转成生效的。新进表的项在设置文件、环境变量里的值不合规时当作没写（文件里的原样留着），各给一条
   * （dropped）；claimed 是这次从最外层认领的（老的写法，调用方照新的写法重写一次文件）。不通知订阅的人
   */
  define(plugin: readonly PluginSettingDefinition[]): Promise<DefineResult>;
  /**
   * 在修改的那一串里做一件事（ADR-0030：数据目录的插件重新加载），不和一次修改交错；task 拿到的 define 当场换定义
   * （同上面的 define，不再排队）
   */
  exclusive<T>(
    task: (define: (plugin: readonly PluginSettingDefinition[]) => DefineResult) => Promise<T>,
  ): Promise<T>;
  /** 此刻原样留着的部分（启动时打提示用，面板列出留着的设置） */
  kept(): KeptSettings;
  /**
   * 删掉原样留着的一处（ADR-0030，面板删留着的设置）：block 是块名（最外层等着认领的是 undefined），keys 是要删的
   * 键（不给时这一处留着的全删）。只动留着的部分：给的键里不是留着的不管，生效的项删不了。排在修改的那一串里，
   * 删完整份写回；写失败抛 SettingsWriteError，内存里的不变。删了的返回 true 并通知 subscribeKept 的订阅者；
   * 一个都没删到时返回 false，什么都不做
   */
  forget(target: { block?: string; keys?: readonly string[] }): Promise<boolean>;
  /**
   * 订阅留着的部分被删（forget 删成以后，在修改的那一串里调用；订阅者自己处理出错，抛了同 subscribe）。返回取消
   * 订阅的函数
   */
  subscribeKept(listener: () => void): () => void;
  /**
   * 登记一个生效的步骤（ADR-0030：插件按新的配置重新安装）：每次有变化的修改在写好设置文件、换好内存以后、
   * 副作用生效以前调用，等它做完。给出问题时这次修改作废：设置文件和内存改回去，准备好的副作用放弃，回这些问题
   * （它自己负责把它那边改回去）。返回取消登记的函数
   */
  addApplier(applier: SettingsApplier): () => void;
  /** 等已经排上的修改都做完（退出时，关请求记录之前） */
  settled(): Promise<void>;
};

/** 见 Settings 的 addApplier */
export type SettingsApplier = (change: SettingsChange) => Promise<readonly UpdateProblem[]>;

/** 换定义时当作没写的一项：值从哪一层来、名字、原因（不带值） */
export type DroppedSetting = { source: 'file' | 'env'; name: string; problem: SettingProblem };

/** 见 Settings 的 define */
export type DefineResult = { dropped: DroppedSetting[]; claimed: string[] };

export function createSettings({
  path,
  items,
  plugin = [],
  catalog: initialCatalog = coreCatalog,
  systemUser,
  env: startEnv = {},
  file = {},
  modelSources,
  startupNames = [],
  plugins,
  kept: initialKept = noKept,
  write = writeSettingsFile,
  rollbackFailed = () => {},
  logger,
}: {
  path: string;
  /** resolveSettings 得出的原有的各项 */
  items: readonly SettingState[];
  /** resolveSettings 得出的插件的各项（没有插件时不给） */
  plugin?: readonly PluginSettingState[];
  /** 定义表（同 resolveSettings 用的那一份）；不给时只有原有的项 */
  catalog?: SettingCatalog;
  systemUser: () => string;
  /** 启动时的环境变量（恢复时退回它） */
  env?: Env;
  /**
   * 启动时设置文件里的内容，平的（块里的项已经拿出来；都是表里的项、值都是字符串）；没有设置文件时是空的
   */
  file?: Readonly<Record<string, string>>;
  /** 启动时设置文件里单独存着的模型来源；没有时由接口那七项合出一个 */
  modelSources?: ModelSources;
  /** 找到的插件，照插件名的次序（写文件时块照它排）；不给时照定义表里插件出现的先后 */
  plugins?: readonly string[];
  /** 启动时读到的、原样写回的部分（见 splitSettingsFile） */
  kept?: KeptSettings;
  /** 启动项的名字（含能由文件给出的凭据的 fileEnv）：改它们时回 startup */
  startupNames?: readonly string[];
  /** 写设置文件；测试里可以换 */
  write?: typeof writeSettingsFile;
  /** 修改作废、改回设置文件时写失败（见 addApplier）：记日志用 */
  rollbackFailed?: (error: unknown) => void;
  /**
   * 副作用、订阅者违约抛错时记日志用（见 PreparedEffect、subscribe）；核心服务的 logger 比设置晚建，所以用到时再取。
   * 不给时不记
   */
  logger?: () => Pick<Logger, 'error'>;
}): Settings {
  let current = [...items];
  // 单独存着的模型来源；还没有时，此刻用的由七项合出来
  let stored = modelSources;
  let sources = stored ?? sourcesFromItems(valuesOf(current));
  let values = valuesOf(current, sources);
  let currentPlugin = [...plugin];
  let pluginValues = pluginValuesOf(currentPlugin);
  let catalog = initialCatalog;
  // 启动时的环境变量（恢复时退回它）；换定义时新进表的项在这里的值不合规的去掉（当作没设）
  const env: Env = { ...startEnv };
  let kept = initialKept;
  const blockOrder = plugins ?? pluginOrderOf(catalog);
  // 设置文件的排法：键照定义表的次序，插件的项在各自的块里，块照插件名的次序，留着的部分原样写回
  const layoutOf = (keptNow = kept, storedNow = stored): FileLayout => ({
    order: catalog.definitions.map((definition) => definition.name),
    blockOf: blockOfIn(catalog),
    // 运行中新找到的插件（数据目录里新放进来的）接在启动时找到的后面
    plugins: [
      ...blockOrder,
      ...pluginOrderOf(catalog).filter((name) => !blockOrder.includes(name)),
    ],
    kept: keptNow,
    ...(storedNow ? { modelSources: storedNow } : {}),
  });
  /** 留着的部分里有没有这一项（块里的、最外层的；换定义时值不合规转回留着的就在这里） */
  const isKept = (name: string) =>
    Object.hasOwn(kept.top ?? {}, name) ||
    [...kept.keys.values()].some((entries) => Object.hasOwn(entries, name));
  /** 去掉留着的这几项（存了新值、恢复了以后，文件里原来那个不合规的值不再写回） */
  const withoutKept = (names: readonly string[]): KeptSettings => {
    const drop = new Set(names);
    const strip = (entries: Readonly<Record<string, unknown>>) =>
      Object.fromEntries(Object.entries(entries).filter(([name]) => !drop.has(name)));
    const keys = new Map(
      [...kept.keys]
        .map(([block, entries]) => [block, strip(entries)] as const)
        .filter(([, entries]) => Object.keys(entries).length > 0),
    );
    const top = strip(kept.top ?? {});
    return {
      blocks: kept.blocks,
      keys,
      ...(Object.keys(top).length > 0 ? { top } : {}),
    };
  };
  let layout = layoutOf();
  // 设置文件里此刻的内容：表里的名字 → 原始值（写回文件时整份写，插件的项也在里面）
  let saved = new Map<string, string>(
    Object.entries(file).filter(([key]) => catalog.get(key) && !(stored && isLegacyModelItem(key))),
  );
  const listeners = new Set<(change: SettingsChange) => void>();
  const keptListeners = new Set<() => void>();
  const effects: SettingsEffect[] = [];
  const checks: SettingsCheck[] = [];
  const appliers: SettingsApplier[] = [];

  /** 约定了不抛错的（副作用的生效、放弃，订阅者）抛了：记一行，不往外抛 */
  const logUnexpected = (msg: string, error: unknown, fields: object = {}) =>
    logger?.().error(
      { ...fields, error: error instanceof Error ? error.message : String(error) },
      msg,
    );

  // 修改排成一串
  let queue: Promise<unknown> = Promise.resolve();

  /** 排进修改的那一串：前面的做完才做；出错只交给这一次的调用方，不挡后面的 */
  function serial<T>(task: () => T | Promise<T>): Promise<T> {
    const run = queue.then(task);
    queue = run.catch(() => {});
    return run;
  }

  /** 登记进 list，返回取消登记的函数 */
  function register<T>(list: T[], item: T): () => void {
    list.push(item);
    return () => {
      const index = list.indexOf(item);
      if (index >= 0) list.splice(index, 1);
    };
  }

  /**
   * 校验一次修改：逐项查（only 给了时别的名字回 not-testable），再看改完以后两项之间的约束。
   * 过了时给出改完以后设置文件里的内容、合并好的各项、这次请求里动了哪几项
   */
  function check(
    request: Readonly<Record<string, unknown>>,
    only?: readonly string[],
  ):
    | {
        ok: true;
        next: Map<string, string>;
        items: SettingState[];
        plugin: PluginSettingState[];
        touched: string[];
      }
    | { ok: false; problems: UpdateProblem[] } {
    const problems: UpdateProblem[] = [];
    const next = new Map(saved);
    const touched: string[] = [];
    for (const [key, value] of Object.entries(request)) {
      if (only && !only.includes(key)) {
        problems.push({ name: key, problem: { code: 'not-testable' } });
        continue;
      }
      // 原有的项、插件的项都照定义表认；模型的接口那七项只能经模型来源改
      const definition = isLegacyModelItem(key) ? undefined : catalog.get(key);
      if (!definition) {
        problems.push({
          name: key,
          problem: { code: startupNames.includes(key) ? 'startup' : 'unknown' },
        });
        continue;
      }
      if (value === null) {
        next.delete(key);
        touched.push(key);
        continue;
      }
      // 地址（ADR-0034）：接口里只给抹过凭据的样子。原样送回那个样子（没动地址、连同别的项一起送回来）
      // 算没改，这一项不动；照着它改了别处、留着 *** 的，不知道 *** 该是什么，拒收
      if (definition.kind === 'url' && typeof value === 'string') {
        const currentRaw = current.find((state) => state.name === key)?.raw;
        const shown = currentRaw === undefined ? undefined : maskUrl(currentRaw);
        const sent = normalizeRaw(value);
        if (shown !== undefined && shown !== currentRaw && sent === shown) continue;
        if (sent !== undefined && sent !== shown && hasMaskMark(sent)) {
          problems.push({ name: key, problem: { code: 'masked-url' } });
          continue;
        }
      }
      const converted = rawFromValue(definition, value);
      if (!converted.ok) {
        problems.push({ name: key, problem: converted.problem });
        continue;
      }
      const raw = normalizeRaw(converted.raw);
      if (raw !== undefined) {
        const parsed = parseValue(definition, raw, converted.raw);
        if (!parsed.ok) {
          problems.push({ name: key, problem: parsed.problem });
          continue;
        }
      }
      // 存规范的写法（两种列表规范过、去了重）
      next.set(key, canonicalRaw(definition, raw) ?? '');
      touched.push(key);
    }

    // 改完以后（只算过了的那几项）：两项之间的约束。问题记在这次请求里改的那一项上
    const resolved = resolveSettings({
      env,
      file: Object.fromEntries(next),
      systemUser,
      startupNames,
      catalog,
      ownSources: stored !== undefined,
    });
    if (!resolved.ok) {
      const flagged = new Set(problems.map((entry) => entry.name));
      for (const issue of [...resolved.env, ...resolved.file, ...resolved.merged]) {
        if ('kind' in issue) continue;
        let entry: UpdateProblem = issue;
        if (issue.problem.code === 'wait-order') {
          const movedMax =
            touched.includes('LUOLI_TELEGRAM_MAX_WAIT_SECONDS') &&
            !touched.includes('LUOLI_TELEGRAM_WAIT_SECONDS');
          entry = movedMax
            ? { name: 'LUOLI_TELEGRAM_MAX_WAIT_SECONDS', problem: { code: 'max-wait-order' } }
            : issue;
        }
        if (!flagged.has(entry.name)) {
          problems.push(entry);
          flagged.add(entry.name);
        }
      }
    }
    if (problems.length > 0 || !resolved.ok) return { ok: false, problems };
    // 登录通知（ADR-0034）：这次修改动了它、改完以后有值时，须在改完以后的私聊白名单里（启动时、以后从白名单里删掉
    // 不查：发不出只记日志）
    const values = valuesOf(resolved.items, sources);
    if (
      touched.includes('LUOLI_LOGIN_NOTIFY') &&
      values.LUOLI_LOGIN_NOTIFY !== undefined &&
      !values.LUOLI_TELEGRAM_USERS.includes(values.LUOLI_LOGIN_NOTIFY)
    ) {
      return {
        ok: false,
        problems: [{ name: 'LUOLI_LOGIN_NOTIFY', problem: { code: 'not-private-user' } }],
      };
    }
    // 额外的检查（只在修改时）：逐项都过了才跑
    if (!only) {
      const nextState = { values, plugin: resolved.plugin, modelSources: sources };
      for (const extra of checks) problems.push(...extra(nextState, touched));
      if (problems.length > 0) return { ok: false, problems };
    }
    return { ok: true, next, items: resolved.items, plugin: resolved.plugin, touched };
  }

  async function apply(request: Readonly<Record<string, unknown>>): Promise<UpdateResult> {
    const checked = check(request);
    if (!checked.ok) return checked;
    const { next, touched } = checked;

    // 有没有变：和原来存的比（都按规范的写法；启动时文件里的可能是手写的）
    const same = (name: string) =>
      saved.has(name) === next.has(name) &&
      (canonicalRaw(catalog.get(name)!, saved.get(name)) ?? '') ===
        (canonicalRaw(catalog.get(name)!, next.get(name)) ?? '');
    const changed = touched.filter((name) => next.has(name) && !same(name));
    // 恢复：文件里存着的；或者文件里写了、值不合规被当作没写的（留着的那一份也拿掉）
    const restored = touched.filter((name) => !next.has(name) && (saved.has(name) || isKept(name)));
    if (changed.length === 0 && restored.length === 0) return { ok: true };
    // 存了新值、恢复了的项，留着的同名的（值不合规、当作没写的）不再写回：不然重启以后又盖过存下的
    const unkept = [...changed, ...restored].filter(isKept);
    return commit({
      saved: next,
      items: checked.items,
      plugin: checked.plugin,
      kept: unkept.length > 0 ? withoutKept(unkept) : kept,
      changed,
      restored,
    });
  }

  async function applySources<T>(edit: SourcesEdit<T>): Promise<SourcesUpdateResult<T>> {
    const edited = edit(sources);
    if (!edited.ok) return edited;
    const next = withValidPurposes(edited.next);
    const diff = sourcesDiff(sources, next);
    const { result } = edited;
    if (Object.keys(diff).length === 0) return { ok: true, result, diff };
    const done = await commit({
      saved: new Map([...saved].filter(([name]) => !isLegacyModelItem(name))),
      items: current.filter(({ name }) => !isLegacyModelItem(name)),
      plugin: currentPlugin,
      stored: next,
      kept,
      changed: [],
      restored: [],
    });
    return done.ok ? { ok: true, result, diff } : done;
  }

  /** 查过的一次修改：先准备副作用（可能失败，如打开请求记录），再写文件，最后换内存、生效 */
  async function commit(next: {
    /** 改完以后设置文件里的内容 */
    saved: Map<string, string>;
    items: SettingState[];
    plugin: PluginSettingState[];
    /** 改了模型来源时才给 */
    stored?: ModelSources;
    kept: KeptSettings;
    changed: readonly string[];
    restored: readonly string[];
  }): Promise<UpdateResult> {
    const { changed, restored } = next;
    const nextStored = next.stored ?? stored;
    // 没单独存着时照样是那七项合出来的：别的修改动不了它们
    const nextSources = nextStored ?? sources;
    const after = valuesOf(next.items, nextSources);
    const prepared: PreparedEffect[] = [];
    const abortAll = () => {
      for (const effect of prepared.reverse()) {
        try {
          effect.abort();
        } catch (error) {
          logUnexpected('settings.effect_failed', error, { stage: 'abort' });
        }
      }
    };
    try {
      const nextState = { values: after, plugin: next.plugin, modelSources: nextSources };
      for (const effect of effects) {
        const ready = effect(after, nextState);
        if (ready) prepared.push(ready);
      }
    } catch (error) {
      abortAll();
      throw error;
    }
    const previous = {
      saved,
      current,
      stored,
      sources,
      values,
      currentPlugin,
      pluginValues,
      kept,
      layout,
    };
    const nextLayout = layoutOf(next.kept, nextStored);
    try {
      await write(path, Object.fromEntries(next.saved), nextLayout);
    } catch (error) {
      abortAll();
      throw new SettingsWriteError(error);
    }
    const before = values;
    kept = next.kept;
    layout = nextLayout;
    saved = next.saved;
    current = next.items;
    stored = nextStored;
    sources = nextSources;
    values = after;
    currentPlugin = next.plugin;
    pluginValues = pluginValuesOf(currentPlugin);
    const change: SettingsChange = { changed, restored, before, after: values };
    // 生效的步骤（插件按新的配置重新安装）：给出问题时设置文件和内存改回去，副作用放弃
    const problems: UpdateProblem[] = [];
    for (const applier of appliers) {
      problems.push(...(await applier(change)));
      if (problems.length > 0) break;
    }
    if (problems.length > 0) {
      ({ saved, current, stored, sources, values, currentPlugin, pluginValues, kept, layout } =
        previous);
      abortAll();
      try {
        await write(path, Object.fromEntries(saved), layout);
      } catch (error) {
        // 改不回去：内存里的已经是原来的，下次修改时整份写回；这次照样回这些问题
        rollbackFailed(error);
      }
      return { ok: false, problems };
    }
    for (const effect of prepared) {
      try {
        await effect.commit();
      } catch (error) {
        logUnexpected('settings.effect_failed', error, { stage: 'commit' });
      }
    }
    for (const listener of listeners) {
      try {
        listener(change);
      } catch (error) {
        logUnexpected('settings.listener_failed', error);
      }
    }
    return { ok: true, change };
  }

  /** 删掉留着的一处（见 Settings 的 forget）；在修改的那一串里 */
  async function forgetKept({
    block,
    keys,
  }: {
    block?: string;
    keys?: readonly string[];
  }): Promise<boolean> {
    const wanted = keys === undefined ? undefined : new Set(keys);
    const drop = (entries: Readonly<Record<string, unknown>>) => {
      const rest = Object.entries(entries).filter(([name]) => wanted && !wanted.has(name));
      return { rest: Object.fromEntries(rest), removed: Object.keys(entries).length - rest.length };
    };
    let removed = 0;
    let next: KeptSettings;
    if (block === undefined) {
      const { rest, removed: count } = drop(kept.top ?? {});
      removed = count;
      next = {
        blocks: kept.blocks,
        keys: kept.keys,
        ...(Object.keys(rest).length > 0 ? { top: rest } : {}),
      };
    } else if (kept.blocks.some(([name]) => name === block)) {
      const blocks = kept.blocks.flatMap(([name, entries]) => {
        if (name !== block) return [[name, entries] as const];
        const { rest, removed: count } = drop(entries);
        removed = count;
        return Object.keys(rest).length > 0 ? [[name, rest] as const] : [];
      });
      next = { ...kept, blocks };
    } else {
      const entries = kept.keys.get(block);
      if (!entries) return false;
      const { rest, removed: count } = drop(entries);
      removed = count;
      const map = new Map(kept.keys);
      if (Object.keys(rest).length > 0) map.set(block, rest);
      else map.delete(block);
      next = { ...kept, keys: map };
    }
    if (removed === 0) return false;
    const nextLayout = layoutOf(next);
    try {
      await write(path, Object.fromEntries(saved), nextLayout);
    } catch (error) {
      throw new SettingsWriteError(error);
    }
    kept = next;
    layout = nextLayout;
    for (const listener of keptListeners) {
      try {
        listener();
      } catch (error) {
        logUnexpected('settings.listener_failed', error);
      }
    }
    return true;
  }

  /** 换定义（见 Settings 的 define）；在修改的那一串里 */
  function redefine(plugin: readonly PluginSettingDefinition[]): DefineResult {
    const nextCatalog = createCatalog(plugin);
    const oldBlockOf = blockOfIn(catalog);
    const newBlockOf = blockOfIn(nextCatalog);
    const nextSaved = new Map<string, string>();
    // 块 → 留着的键值对（照原来的次序，新转进来的接在后面）
    const keys = new Map<string, Array<[string, unknown]>>(
      [...kept.keys].map(([block, entries]) => [block, Object.entries(entries)]),
    );
    // 整块留着的（启动时没找到的插件）这次有了这个插件（数据目录里新放进来的）：块里的键照留着的键处理
    const present = new Set(pluginOrderOf(nextCatalog));
    const blocks = kept.blocks.filter(([block, entries]) => {
      if (!present.has(block)) return true;
      keys.set(block, [...(keys.get(block) ?? []), ...Object.entries(entries)]);
      return false;
    });
    const keep = (block: string, name: string, value: unknown) =>
      keys.set(block, [...(keys.get(block) ?? []), [name, value]]);
    // 生效的项出表了：转成留着的（写回它的块里；不属于哪一块的留在最外层）
    const leftTop: Array<[string, unknown]> = [];
    for (const [name, value] of saved) {
      if (nextCatalog.get(name)) nextSaved.set(name, value);
      else {
        const block = oldBlockOf(name);
        if (block !== undefined) keep(block, name, value);
        else leftTop.push([name, value]);
      }
    }
    // 留着的键这次进了表、写在它所属的块里：转成生效的（值不是字符串的照旧留着，当作没写）
    const dropped: DroppedSetting[] = [];
    const activate = (name: string, value: unknown): boolean => {
      if (typeof value === 'string') {
        nextSaved.set(name, value);
        return true;
      }
      dropped.push({ source: 'file', name, problem: { code: 'type' } });
      return false;
    };
    for (const [block, entries] of keys) {
      const rest = entries.filter(
        ([name, value]) =>
          !(nextCatalog.get(name) && newBlockOf(name) === block && activate(name, value)),
      );
      if (rest.length > 0) keys.set(block, rest);
      else keys.delete(block);
    }
    // 最外层等着认领的（老的写法）：进了表就认领；归插件的块的才算认领（要照新的写法写进块里），不属于哪一块的
    // （核心服务的项出表又回来）只是生效
    const claimed: string[] = [];
    const top: Array<[string, unknown]> = [];
    for (const [name, value] of [...Object.entries(kept.top ?? {}), ...leftTop]) {
      if (nextCatalog.get(name) && activate(name, value)) {
        if (newBlockOf(name) !== undefined) claimed.push(name);
      } else top.push([name, value]);
    }

    // 新进表的项的值不合规：文件里的转回留着的，环境变量里的去掉（当作没设），各给一条；再合并一次
    let resolved = resolveSettings({
      env,
      file: Object.fromEntries(nextSaved),
      systemUser,
      startupNames,
      catalog: nextCatalog,
      ownSources: stored !== undefined,
    });
    if (!resolved.ok) {
      for (const issue of resolved.env) {
        delete env[issue.name];
        dropped.push({ source: 'env', ...issue });
      }
      for (const issue of resolved.file) {
        if ('kind' in issue) continue;
        const value = nextSaved.get(issue.name);
        nextSaved.delete(issue.name);
        const claimedAt = claimed.indexOf(issue.name);
        if (claimedAt >= 0) {
          claimed.splice(claimedAt, 1);
          top.push([issue.name, value]);
        } else {
          const block = newBlockOf(issue.name);
          if (block !== undefined) keep(block, issue.name, value);
        }
        dropped.push({ source: 'file', ...issue });
      }
      resolved = resolveSettings({
        env,
        file: Object.fromEntries(nextSaved),
        systemUser,
        startupNames,
        catalog: nextCatalog,
        ownSources: stored !== undefined,
      });
      // 原有的项、启动时就在表里的项启动时查过，这里只会是新进表的项，上面都去掉了
      if (!resolved.ok) throw new Error('换定义以后设置仍不合规');
    }

    catalog = nextCatalog;
    saved = nextSaved;
    kept = {
      blocks,
      keys: new Map([...keys].map(([block, entries]) => [block, Object.fromEntries(entries)])),
      ...(top.length > 0 ? { top: Object.fromEntries(top) } : {}),
    };
    layout = layoutOf();
    current = resolved.items;
    values = valuesOf(current, sources);
    currentPlugin = resolved.plugin;
    pluginValues = pluginValuesOf(currentPlugin);
    return { dropped, claimed };
  }

  return {
    path,
    get catalog() {
      return catalog;
    },
    items: () => current,
    values: () => values,
    modelSources: () => sources,
    envRaw: (name) => normalizeRaw(startEnv[name]),
    pluginItems: () => currentPlugin,
    pluginValue: (name) => pluginValues.get(name),
    defaultOf: (name) => defaultOf(name, systemUser),
    update: (request) => serial(() => apply(request)),
    updateModelSources: (edit) => serial(() => applySources(edit)),
    preview(request, only) {
      const checked = check(request, only);
      return checked.ok
        ? { ok: true, values: valuesOf(checked.items, sources), plugin: checked.plugin }
        : checked;
    },
    addEffect: (effect) => register(effects, effect),
    addCheck: (extra) => register(checks, extra),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    define: (plugin) => serial(() => redefine(plugin)),
    exclusive: (task) => serial(() => task(redefine)),
    kept: () => kept,
    forget: (target) => serial(() => forgetKept(target)),
    subscribeKept(listener) {
      keptListeners.add(listener);
      return () => keptListeners.delete(listener);
    },
    addApplier: (applier) => register(appliers, applier),
    rewrite: () =>
      serial(async () => {
        try {
          await write(path, Object.fromEntries(saved), layout);
        } catch (error) {
          throw new SettingsWriteError(error);
        }
      }),
    async settled() {
      // 等的时候又排上了新的修改：接着等，直到排着的都做完
      for (let tail = queue; ; tail = queue) {
        await tail;
        if (tail === queue) return;
      }
    },
  };
}

/** 各项的值；给了模型来源时，接口那七项照第一个来源 */
function valuesOf(items: readonly SettingState[], sources?: ModelSources): SettingValues {
  const values = Object.fromEntries(items.map((item) => [item.name, item.value])) as SettingValues;
  return sources ? { ...values, ...itemsFromSources(sources) } : values;
}

function pluginValuesOf(items: readonly PluginSettingState[]): ReadonlyMap<string, PluginValue> {
  return new Map(items.map((item) => [item.name, item.value]));
}
