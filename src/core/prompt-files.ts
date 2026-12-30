import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { silentLogger, type Logger } from './logger.js';

/**
 * 内置提示文件（仓库 prompts/ 下）与各自的变量：required 必须出现，optional 可以不用，
 * 其他 {{…}} 都算写错
 */
const builtins = {
  // imageCaptionNote、replyCaptionNote：图像描述生成开着时填 image-caption-note.md、reply-caption-note.md 的内容，
  // 关着时是空的（见 prompt.ts 的 systemParts）
  messageFormat: {
    file: 'message-format.md',
    required: [],
    optional: ['imageCaptionNote', 'replyCaptionNote'],
  },
  // 图像描述生成开着时消息格式说明里多的两句（上面的 imageCaptionNote、replyCaptionNote）：图片以描述代替的说明，接在
  // 「标签之间的图片」那一条后面；被回复的消息里的图片的写法，接在 reply_text 那一条末尾。排在消息格式说明后面，面板的
  // 提示词列表照这里的次序
  imageCaptionNote: { file: 'image-caption-note.md', required: [], optional: [] },
  replyCaptionNote: { file: 'reply-caption-note.md', required: [], optional: [] },
  // 回复的排版（ADR-0020）：回复会怎么显示，三种各一个文件，一个会话的 system 里只带其中一种
  // （由调用方告诉核心，见 createConversation 的 replyFormat）
  replyFormatMarkdownMath: { file: 'reply-format-markdown-math.md', required: [], optional: [] },
  replyFormatMarkdown: { file: 'reply-format-markdown.md', required: [], optional: [] },
  replyFormatPlain: { file: 'reply-format-plain.md', required: [], optional: [] },
  conversation: { file: 'conversation.md', required: ['title'], optional: [] },
  // note：调用方给的附注（见 prompt.ts 的 PriorNotes），接在头一句的句号之前；没给时是空的。是可选的：没有它的旧文件
  // 照样能用，只是没有附注
  priorSummary: { file: 'prior-summary.md', required: ['summary'], optional: ['note'] },
  // 清空的段：在原来放摘要的位置说明更早的对话已被清空，time 是清空的时刻；note 同上
  cleared: { file: 'cleared.md', required: ['time'], optional: ['note'] },
  // memoryNote：摘要请求带着记忆时（ADR-0026）填 summary-memory.md 的内容，不带时是空的（它独占一行时整行去掉，
  // 见 fill）
  summary: { file: 'summary.md', required: ['scope'], optional: ['maxChars', 'memoryNote'] },
  // 摘要请求带着记忆时，摘要指令「写法」里多的那一句（ADR-0026）
  summaryMemory: { file: 'summary-memory.md', required: [], optional: [] },
  scopeIdle: { file: 'summary-scope-idle.md', required: [], optional: [] },
  scopeBefore: { file: 'summary-scope-before.md', required: ['time'], optional: [] },
  scopeRecent: { file: 'summary-scope-recent.md', required: ['keep'], optional: [] },
  // 回复碰到步数或总时长上限时，收尾那一步末尾追加的提示
  toolLimit: { file: 'tool-limit.md', required: [], optional: [] },
  // 会话有记忆时，每次回复的请求末尾那一块（ADR-0019）：memories 是各条，count 是条数（只数普通的），digest 是往事
  // 那一行（填 memory-digest.md；没有往事时是空的，它独占一行时整行去掉）
  memory: { file: 'memory.md', required: ['memories'], optional: ['count', 'digest'] },
  // 用合并后的那份记忆的会话（ADR-0042）的那一块，变量同上；groups 是群聊的记忆里和这个用户有关的那一段（填
  // memory-groups.md；没有时是空的，它独占一行时整行去掉）
  memoryShared: {
    file: 'memory-shared.md',
    required: ['memories'],
    optional: ['count', 'digest', 'groups'],
  },
  // 上面 groups 的那一段：memories 是各条（见 relatedLine）
  memoryGroups: { file: 'memory-groups.md', required: ['memories'], optional: [] },
  // 记忆那一块里往事那一行（见 memory-merge.ts）：digest 是往事的内容
  memoryDigest: { file: 'memory-digest.md', required: ['digest'], optional: [] },
  // 记忆的开关关着、会话有记忆时，放在那一块的位置的说明（ADR-0019）
  memoryOff: { file: 'memory-off.md', required: [], optional: [] },
  // 切段时写摘要之前，整理记忆那次请求末尾的指令（ADR-0026）：scope 是和摘要相同的范围说明
  memoryCurate: { file: 'memory-curate.md', required: ['scope'], optional: [] },
  // 同上，用合并后的那份记忆的会话的（ADR-0042）
  memoryCurateShared: { file: 'memory-curate-shared.md', required: ['scope'], optional: [] },
  // 合并往事（见 memory-merge.ts）：另开的请求的 instructions，today 是今天、cutoff 是今天减 14 天（都写成
  // 「2026-12-19（周六）」）；请求里唯一的一条 user 消息，digest 是往事（没有时是「尚无」），memories 是各条
  memoryMerge: { file: 'memory-merge.md', required: ['today', 'cutoff'], optional: [] },
  memoryMergeInput: {
    file: 'memory-merge-input.md',
    required: ['digest', 'memories'],
    optional: [],
  },
  // 几个会话的记忆合并以后整理一次（ADR-0042，见 memory-merge.ts）的 instructions，user 消息用上面那一份
  memoryJoin: { file: 'memory-join.md', required: [], optional: [] },
  // 图片的描述（见 captions.ts）：另开的请求的 instructions。照片和图片一份，贴纸一份；贴纸带着 emoji 时贴纸那一份
  // 后面另起一行接 sticker-emoji.md（emoji 是贴纸自带的 emoji），没有 emoji 时不接
  imageCaption: { file: 'image-caption.md', required: [], optional: [] },
  stickerCaption: { file: 'sticker-caption.md', required: [], optional: [] },
  stickerEmoji: { file: 'sticker-emoji.md', required: ['emoji'], optional: [] },
  // worker（见 worker.ts）：另开的请求的 instructions，maxChars 是结论的字数上限；请求开头的那条 user 消息，time 是
  // 现在的时间（写成「2026-12-22 16:40（周二）」），instructions 是她写的工作说明
  worker: { file: 'worker.md', required: [], optional: ['maxChars'] },
  workerInput: { file: 'worker-input.md', required: ['time', 'instructions'], optional: [] },
  // 概括（见 gist.ts）：另开的请求的 instructions，limit 是大约多少个字以内。没有主题时写的「无」写死在里面
  gist: { file: 'gist.md', required: ['limit'], optional: [] },
} as const satisfies Record<string, PromptVariables & { file: string }>;

/** 一个提示词的变量：required 必须出现，optional 可以不用，其他 {{…}} 都算写错 */
export type PromptVariables = { required: readonly string[]; optional: readonly string[] };

/**
 * 一个提示词（ADR-0016、ADR-0019、ADR-0020、ADR-0026、ADR-0042，图片的描述，合并往事，worker，概括）：人设在最前，其余照上面的次序。id 是
 * 对外的叫法（人设是 persona，其余是文件名去掉 .md），key 是 PromptTexts 里的键，file 是内置目录（和覆盖目录）里的文件名。
 * 人设没有 variables：原样使用，不检查变量
 */
export type PromptDefinition = {
  id: string;
  key: keyof PromptTexts;
  file: string;
  variables?: PromptVariables;
};

/** 提示词的清单（人设加 builtins 里的各个），只写在这里：读、检查、对外的接口都照它 */
export const promptDefinitions: readonly PromptDefinition[] = [
  { id: 'persona', key: 'persona', file: 'system.md' },
  ...Object.entries(builtins).map(([key, { file, required, optional }]) => ({
    id: file.replace(/\.md$/, ''),
    key: key as keyof typeof builtins,
    file,
    variables: { required, optional },
  })),
];

/** 一次读到的提示文字：人设与内置提示，都已去掉首尾空白；内置提示里的变量还没填 */
export type PromptTexts = { persona: string } & Record<keyof typeof builtins, string>;

/**
 * 提示词来源。每次回复、每次摘要开始时 load() 一次，取当前的文字，这次调用都用这一份；
 * 读不了或变量不对时以 PromptFileError reject
 */
export type PromptSource = { load(): Promise<PromptTexts> };

/** 提示词文件读不了或变量不对。信息里列出每个文件与它的问题（含变量名），不含文件内容 */
export class PromptFileError extends Error {
  constructor(readonly problems: Array<{ file: string; problems: string[] }>) {
    const list = problems.map((entry) => `${entry.file}（${entry.problems.join('，')}）`);
    super(`提示词文件有误：${list.join('；')}`);
    this.name = 'PromptFileError';
  }
}

// 变量写法 {{名字}}，名字区分大小写。{{ 与 }} 之间（不跨行）的任何文字都算一个变量，
// 带空格的 {{ title }} 也是，名字不对就报错
const variable = /\{\{([^{}\n]*)\}\}/g;

// 一行里只有一个变量（前后可以有空白）
const variableLine = /^\s*\{\{([^{}\n]*)\}\}\s*$/;

/**
 * 填变量，一次替换完成：填进去的值里即使有 {{…}} 也不再替换。独占一行的变量填的是空字符串时，整行连同它的
 * 换行一起去掉，不留空行（如摘要指令里的 memoryNote，ADR-0026）；和别的字在同一行的照常换成空的
 */
export function fill(template: string, values: Record<string, string>): string {
  return template
    .split('\n')
    .filter((line) => {
      const name = variableLine.exec(line)?.[1];
      return name === undefined || values[name] !== '';
    })
    .join('\n')
    .replace(variable, (whole, name: string) => values[name] ?? whole);
}

// 由代码所在位置推出仓库的 prompts/，不受启动目录影响
const repoPrompts = fileURLToPath(new URL('../../prompts/', import.meta.url));

/** 仓库的内置提示目录 prompts/（绝对路径） */
export const builtinPromptsDir = repoPrompts;

/** 没给人设文件时用的那一份：仓库的 prompts/system.md（绝对路径） */
export const defaultPersonaPath = join(repoPrompts, 'system.md');

/** 一个提示词从哪里读：内置目录、覆盖目录（可以没有）、人设文件（可以没有） */
export type PromptPlaces = { dir: string; overrideDir?: string; personaPath?: string };

/**
 * 一个提示词现在生效的那一份。path 是读的文件，label 是写进报错和日志的叫法（内置目录里的写
 * prompts/文件名，覆盖目录里的写它的路径，人设文件写配置的路径），overridden 是不是覆盖目录里的。
 * 读到时有 text（原文），读不了时有 problem（「文件不存在」「无法读取（EACCES）」）
 */
export type PromptRead = { path: string; label: string; overridden: boolean } & (
  { text: string; problem?: undefined } | { text?: undefined; problem: string }
);

/**
 * 读一个提示词现在生效的那一份：给了人设文件时人设只读它；其余（含没给人设文件时的人设）先看覆盖目录里
 * 有没有同名的文件，没有（不存在）才读内置目录里的。覆盖目录里的读不了（不是不存在）时就算读不了，
 * 不退回内置目录里的
 */
export async function readPrompt(
  definition: PromptDefinition,
  { dir, overrideDir, personaPath }: PromptPlaces,
): Promise<PromptRead> {
  if (definition.key === 'persona' && personaPath !== undefined) {
    const { code, ...read } = await readOne({
      path: personaPath,
      label: personaPath,
      overridden: false,
    });
    void code;
    return read;
  }
  if (overrideDir !== undefined) {
    const path = join(overrideDir, definition.file);
    const { code, ...read } = await readOne({ path, label: path, overridden: true });
    if (read.text !== undefined || code !== 'ENOENT') return read;
  }
  const { code, ...read } = await readOne({
    path: join(dir, definition.file),
    label: `prompts/${definition.file}`,
    overridden: false,
  });
  void code;
  return read;
}

async function readOne(
  where: Pick<PromptRead, 'path' | 'label' | 'overridden'>,
): Promise<PromptRead & { code?: string }> {
  try {
    return { ...where, text: await readFile(where.path, 'utf8') };
  } catch (error) {
    return { ...where, problem: readProblem(error), code: (error as NodeJS.ErrnoException).code };
  }
}

/**
 * 从文件读提示词：人设文件与内置提示文件，每次 load() 都重读并检查。给了覆盖目录时，那里有同名文件的
 * 盖过内置目录里的（见 readPrompt）。一个来源由所有会话共用：某个文件的内容与上一次读到的不同时记一条
 * prompts.changed（只列文件，不记内容）；第一次读不记
 */
export function createPromptFiles({
  personaPath,
  dir = repoPrompts,
  overrideDir,
  logger = silentLogger,
}: {
  /** 人设文件，相对路径按启动目录解析；不给时用内置目录（或覆盖目录）里的 system.md。人设没有变量，原样使用 */
  personaPath?: string;
  /** 内置提示文件的目录，默认仓库的 prompts/；测试里指向临时目录 */
  dir?: string;
  /** 覆盖目录（ADR-0016）：有同名文件就读它；不给时只读内置目录 */
  overrideDir?: string;
  logger?: Logger;
} = {}): PromptSource {
  const places: PromptPlaces = { dir, overrideDir, personaPath };
  // 每个文件上一次读到的原文；读不了的文件保留更早读到的
  const last = new Map<keyof PromptTexts, string>();
  // 几个会话同时读时，只按最后开始的那次更新上面的记录：较早开始、较晚读完的不会把旧内容
  // 当成又一次变化，也不重复记日志
  let started = 0;
  let applied = 0;

  return {
    async load() {
      const id = ++started;
      const read = await Promise.all(
        promptDefinitions.map(async (definition) => ({
          definition,
          ...(await readPrompt(definition, places)),
        })),
      );

      if (id > applied) {
        applied = id;
        const changed: string[] = [];
        for (const { definition, label, text } of read) {
          if (text === undefined) continue;
          const previous = last.get(definition.key);
          if (previous !== undefined && previous !== text) changed.push(label);
          last.set(definition.key, text);
        }
        if (changed.length > 0) logger.info({ files: changed }, 'prompts.changed');
      }

      const problems = read.flatMap(({ definition, label, text, problem }) => {
        const found = text === undefined ? [problem] : variableProblems(text, definition.variables);
        return found.length > 0 ? [{ file: label, problems: found }] : [];
      });
      if (problems.length > 0) throw new PromptFileError(problems);
      return Object.fromEntries(
        read.map(({ definition, text }) => [definition.key, text!.trim()]),
      ) as PromptTexts;
    },
  };
}

function readProblem(error: unknown): string {
  const code = (error as NodeJS.ErrnoException).code;
  if (code === 'ENOENT') return '文件不存在';
  return `无法读取（${code ?? (error instanceof Error ? error.message : String(error))}）`;
}

/**
 * 检查一份提示词的变量：不认识的（清单里没有的，照出现的先后，不重复）、漏掉的必需变量（照清单的次序）。
 * 启动时、每次 load()、保存时都用它
 */
export function checkPromptVariables(
  text: string,
  variables: PromptVariables,
): { unknown: string[]; missing: string[] } {
  const names = new Set([...text.matchAll(variable)].map((match) => match[1]!));
  const known = new Set([...variables.required, ...variables.optional]);
  return {
    unknown: [...names].filter((name) => !known.has(name)),
    missing: variables.required.filter((name) => !names.has(name)),
  };
}

/** 文件里不认识的变量、漏掉的必需变量写成报错的几句；人设（没有 variables）不检查 */
function variableProblems(text: string, variables: PromptVariables | undefined): string[] {
  if (!variables) return [];
  const { unknown, missing } = checkPromptVariables(text, variables);
  const braces = (list: string[]) => list.map((name) => `{{${name}}}`).join('、');
  return [
    ...(unknown.length > 0 ? [`不认识的变量 ${braces(unknown)}`] : []),
    ...(missing.length > 0 ? [`缺少变量 ${braces(missing)}`] : []),
  ];
}
