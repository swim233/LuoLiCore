import type { PromptItem, PromptProblem } from '../../server/types';

/* 提示词的纯逻辑：正文里用了哪些变量、保存之前自己先查哪几条（和核心服务的规矩相同）、红字的写法、变量那一行的说明、
   哪份编辑算草稿。不碰界面和网络；状态与操作在 prompts.ts。 */

/** 人设的 id：它不查变量（人设里写什么都行） */
export const PERSONA = 'persona';

/* 变量写法 {{名字}}，名字区分大小写。{{ 与 }} 之间（不跨行）的任何文字都算一个变量，带空格的 {{ title }} 也是（和核心服务的检查同一条规矩） */
const VARIABLE = /\{\{([^{}\n]*)\}\}/g;

/** 正文里用到的变量名，照出现的先后，不重复 */
export function usedVariables(text: string): string[] {
  return [...new Set([...text.matchAll(VARIABLE)].map((m) => m[1]!))];
}

/** 只在合并记忆时读的两份：合并的指令、合并请求里的记忆；保存以后自下一次合并起生效（别的提示词自下一次回复或摘要起） */
const MERGE_PROMPTS = new Set(['memory-merge', 'memory-merge-input']);

/** 只在分派 worker 时读的两份：worker 的指令、交给它的工作；保存以后自下一次分派起生效 */
const WORKER_PROMPTS = new Set(['worker', 'worker-input']);

/** 只在生成标题时读的一份：标题的指令；保存以后自下一次生成标题起生效 */
const TITLE_PROMPT = 'title';

/** 编辑器底下的说明：保存以后从什么时候起生效 */
export const savedNote = (id: string): string => {
  if (MERGE_PROMPTS.has(id)) return '保存后，自下一次合并起生效';
  if (WORKER_PROMPTS.has(id)) return '保存后，自下一次分派起生效';
  if (id === TITLE_PROMPT) return '保存后，自下一次生成标题起生效';
  return '保存后，自下一次回复或摘要起生效';
};

/** 保存成功的提示条 */
export const savedToast = (id: string): string => {
  if (MERGE_PROMPTS.has(id)) return '已保存，自下一次合并起生效';
  if (WORKER_PROMPTS.has(id)) return '已保存，自下一次分派起生效';
  if (id === TITLE_PROMPT) return '已保存，自下一次生成标题起生效';
  return '已保存，自下一次回复起生效';
};

/** 保存的请求体最多多少字节（核心服务的 maxPromptBody，超了回 413） */
export const MAX_PROMPT_BODY = 256 * 1024;

/** 内容太长：送出去的请求体（{"text":"…"} 的 JSON，UTF-8 字节数，送的是去掉首尾空白的）超过上限 */
export function promptTooLong(text: string): boolean {
  const body = text.trim();
  // 一个字符写成 JSON 最多 6 个字节（\uXXXX），UTF-8 最多 3 个字节：短的不用量
  if (body.length * 6 + 11 <= MAX_PROMPT_BODY) return false;
  return new TextEncoder().encode(JSON.stringify({ text: body })).length > MAX_PROMPT_BODY;
}

type PromptCheck =
  | { code: 'empty' }
  | { code: 'too-long' }
  | { code: 'missing'; variables: string[] }
  | { code: 'unknown'; variables: string[] };

/**
 * 保存之前的检查：去掉首尾空白以后是空的只报「内容为空」；否则（人设不查变量）先报缺少的必需变量，再报不认识的，
 * 变量名照核心服务的次序（缺少的照清单的次序，不认识的照出现的先后）；内容太长（请求体超过 256 KB）的另报一条，
 * 核心服务会回 413，不用等它回
 */
export function checkPrompt(
  id: string,
  text: string,
  variables: PromptItem['variables'],
): PromptCheck[] {
  if (!text.trim()) return [{ code: 'empty' }];
  const long: PromptCheck[] = promptTooLong(text) ? [{ code: 'too-long' }] : [];
  if (id === PERSONA) return long;
  const used = usedVariables(text);
  const known = new Set([...variables.required, ...variables.optional]);
  const missing = variables.required.filter((v) => !used.includes(v));
  const unknown = used.filter((v) => !known.has(v));
  return [
    ...(missing.length ? [{ code: 'missing' as const, variables: missing }] : []),
    ...(unknown.length ? [{ code: 'unknown' as const, variables: unknown }] : []),
    ...long,
  ];
}

const braces = (names: readonly string[]) => names.map((v) => `{{${v}}}`).join('、');

/** 红字的写法 */
export function checkText(check: PromptCheck | PromptProblem): string {
  switch (check.code) {
    case 'empty':
      return '内容不能为空';
    case 'too-long':
      return '内容过长';
    case 'missing':
      return `缺少必需的变量 ${braces(check.variables ?? [])}`;
    case 'unknown':
      return `存在未知的变量 ${braces(check.variables ?? [])}`;
  }
}

/** 变量那一行的说明（定稿是「均为必需，点击插入。」，有可选变量时的写法由用户另定，先照这样）；没有变量的另写一句，不在这里 */
export function variableHint(variables: PromptItem['variables']): string {
  if (!variables.optional.length) return '均为必需，点击插入。';
  if (!variables.required.length) return '均为可选，点击插入。';
  return `${variables.optional.map((v) => `{{${v}}}`).join('、')} 为可选，其余为必需，点击插入。`;
}

/** 这份编辑算不算草稿：整理（去掉首尾空白）以后和现在生效的内容不一样 */
export const isPromptDraft = (item: PromptItem, text: string): boolean => text.trim() !== item.text;

/** 内容的来历（编辑器的右栏）：不能恢复默认的（设了 LUOLI_PROMPT 的人设）是人设文件；改过的是在面板中修改；别的是默认内容 */
export function promptOrigin(item: Pick<PromptItem, 'modified' | 'restorable'>): string {
  if (!item.restorable) return '人设文件';
  return item.modified ? '在面板中修改' : '默认内容';
}
