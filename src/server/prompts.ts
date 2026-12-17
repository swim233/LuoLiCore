import { mkdir, readFile, realpath, stat, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  checkPromptVariables,
  promptDefinitions,
  readPrompt,
  type PromptDefinition,
} from '../core/index.js';
import { syncDir, writeFileAtomic } from './atomic-file.js';
import type { PromptItem, PromptProblem } from './types.js';

// 提示词的读、存、恢复（ADR-0016）。核心每次回复、每次摘要开始时重读提示词，这里只管文件：
// - 内置提示词（含没设 LUOLI_PROMPT 时的人设）：改的另存一份到覆盖目录（数据目录下的 prompts/），盖过仓库里的；
//   恢复默认内容就是删掉这一份；
// - 设了 LUOLI_PROMPT 的人设：直接写回那个文件，没有默认内容。
// 哪一份生效、怎么检查变量都照核心的（readPrompt、checkPromptVariables），不另写一份

/** 读不了某个提示词（GET 回 500）：file 是它的叫法，reason 是原因；不带内容 */
export class PromptReadError extends Error {
  constructor(
    readonly file: string,
    readonly reason: string,
  ) {
    super(`提示词读取失败：${file}（${reason}）`);
    this.name = 'PromptReadError';
  }
}

/** 写文件（或删覆盖的文件）失败：原来的不动。message 是系统给的原因 */
export class PromptWriteError extends Error {
  constructor(readonly cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.name = 'PromptWriteError';
  }
}

/** 保存的结果：没有这个 id 时是 undefined；检查不过时 problems；changed 是这次有没有写（和生效的相同时没有） */
export type PromptSaveResult =
  { ok: true; item: PromptItem; changed: boolean } | { ok: false; problems: PromptProblem[] };

/** 恢复的结果：没有这个 id 时是 undefined；设了 LUOLI_PROMPT 的人设不能恢复；changed 是有没有删掉覆盖的文件 */
export type PromptRestoreResult =
  { ok: true; item: PromptItem; changed: boolean } | { ok: false; reason: 'not-restorable' };

export type PromptStore = {
  /** 有没有这个 id 的提示词 */
  has(id: string): boolean;
  /** 二十二个提示词现在的样子，人设在最前。某一个读不了时抛 PromptReadError */
  list(): Promise<PromptItem[]>;
  /**
   * 保存：去掉首尾空白以后检查（不能是空的；变量照启动时的规矩，人设不查）。和现在生效的相同时什么都不做。
   * 内置的：和仓库里的那一份相同时删掉覆盖的文件，否则写进覆盖目录（0600）；设了 LUOLI_PROMPT 的人设写回
   * 那个文件。写失败时抛 PromptWriteError
   */
  save(id: string, text: string): Promise<PromptSaveResult | undefined>;
  /** 恢复默认内容：删掉覆盖的文件（本来就没有时什么都不做）。删不掉时抛 PromptWriteError */
  restore(id: string): Promise<PromptRestoreResult | undefined>;
};

export function createPromptStore({
  dir,
  overrideDir,
  personaPath,
}: {
  /** 内置提示目录（仓库的 prompts/；测试里是临时目录） */
  dir: string;
  /** 覆盖目录：数据库所在目录下的 prompts/，第一次保存时才建 */
  overrideDir: string;
  /** LUOLI_PROMPT 指向的人设文件；没设时人设和内置提示词一样对待 */
  personaPath?: string;
}): PromptStore {
  const places = { dir, overrideDir, personaPath };
  const byId = new Map(promptDefinitions.map((definition) => [definition.id, definition]));
  // 人设由 LUOLI_PROMPT 指定：写回那个文件，不能恢复
  const ownPersona = (definition: PromptDefinition) =>
    definition.key === 'persona' && personaPath !== undefined;
  // 保存、恢复一个一个做（同一个提示词的先后不会乱；不同的也排着，反正很快）
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(run: () => Promise<T>): Promise<T> => {
    const result = queue.then(run);
    queue = result.catch(() => {});
    return result;
  };

  async function itemOf(definition: PromptDefinition): Promise<PromptItem> {
    const read = await readPrompt(definition, places);
    if (read.text === undefined) throw new PromptReadError(read.label, read.problem);
    return {
      id: definition.id,
      file: ownPersona(definition) ? resolve(personaPath!) : `prompts/${definition.file}`,
      text: read.text.trim(),
      variables: {
        required: [...(definition.variables?.required ?? [])],
        optional: [...(definition.variables?.optional ?? [])],
      },
      modified: read.overridden,
      restorable: !ownPersona(definition),
    };
  }

  /** 现在生效的内容（去掉首尾空白）；读不了时 undefined（当作和送来的不同） */
  async function currentText(definition: PromptDefinition): Promise<string | undefined> {
    const read = await readPrompt(definition, places);
    return read.text?.trim();
  }

  /** 仓库里的那一份（去掉首尾空白）；读不了时 undefined */
  async function builtinText(definition: PromptDefinition): Promise<string | undefined> {
    try {
      return (await readFile(join(dir, definition.file), 'utf8')).trim();
    } catch {
      return undefined;
    }
  }

  /** 删掉覆盖的文件：删掉了是 true，本来就没有是 false */
  async function removeOverride(definition: PromptDefinition): Promise<boolean> {
    try {
      await unlink(join(overrideDir, definition.file));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    }
    await syncDir(overrideDir);
    return true;
  }

  /**
   * 写回 LUOLI_PROMPT 指向的人设文件：是符号链接时写到它最终指向的文件（链接不动），保住原来的权限；
   * 临时文件放在实际那个文件的目录里
   */
  async function writePersona(text: string): Promise<void> {
    const target = await realpath(personaPath!);
    const { mode } = await stat(target);
    await writeFileAtomic(target, text, mode & 0o7777);
  }

  return {
    has: (id) => byId.has(id),

    async list() {
      return Promise.all(promptDefinitions.map(itemOf));
    },

    async save(id, text) {
      const definition = byId.get(id);
      if (!definition) return undefined;
      const trimmed = text.trim();
      const problems = check(trimmed, definition);
      if (problems.length > 0) return { ok: false, problems };
      return serial(async () => {
        if ((await currentText(definition)) === trimmed) {
          return { ok: true, item: await itemOf(definition), changed: false };
        }
        // 写进文件的是去掉首尾空白的内容，结尾一个换行
        const content = `${trimmed}\n`;
        try {
          if (ownPersona(definition)) {
            await writePersona(content);
          } else if ((await builtinText(definition)) === trimmed) {
            // 和仓库里的相同：不留覆盖的文件，算没改过
            await removeOverride(definition);
          } else {
            await mkdir(overrideDir, { recursive: true, mode: 0o700 });
            await writeFileAtomic(join(overrideDir, definition.file), content, 0o600);
          }
        } catch (error) {
          throw new PromptWriteError(error);
        }
        return { ok: true, item: await itemOf(definition), changed: true };
      });
    },

    async restore(id) {
      const definition = byId.get(id);
      if (!definition) return undefined;
      if (ownPersona(definition)) return { ok: false, reason: 'not-restorable' };
      return serial(async () => {
        let changed: boolean;
        try {
          changed = await removeOverride(definition);
        } catch (error) {
          throw new PromptWriteError(error);
        }
        return { ok: true, item: await itemOf(definition), changed };
      });
    },
  };
}

/**
 * 保存前的检查：去掉空白以后是空的只报 empty；否则照启动时的规矩查变量（人设不查）：先报缺少的必需变量，
 * 再报不认识的
 */
function check(text: string, definition: PromptDefinition): PromptProblem[] {
  if (!text) return [{ code: 'empty', text: '内容不能为空' }];
  if (!definition.variables) return [];
  const { missing, unknown } = checkPromptVariables(text, definition.variables);
  const braces = (names: string[]) => names.map((name) => `{{${name}}}`).join('、');
  return [
    ...(missing.length > 0
      ? [
          {
            code: 'missing' as const,
            variables: missing,
            text: `缺少必需的变量 ${braces(missing)}`,
          },
        ]
      : []),
    ...(unknown.length > 0
      ? [
          {
            code: 'unknown' as const,
            variables: unknown,
            text: `存在未知的变量 ${braces(unknown)}`,
          },
        ]
      : []),
  ];
}
