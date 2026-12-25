/* 文案编辑器：改动记录（.handoff/copy-editor/changes.json）的内容，和怎么把文件写牢。 */
import { closeSync, fsyncSync, mkdirSync, openSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { z } from 'zod';
import { checkParts } from './render.js';
import { parse } from './scan.js';

const parts = z.array(z.union([z.string(), z.object({ v: z.number() })]));

/** 改过的一处；key 在它变成「已并入」以后不变 */
const edit = z.object({ key: z.string(), parts });
export type Edit = z.infer<typeof edit>;

/** 「已并入」的一处。变量照 parts 里出现的先后编号，和从新的底稿里读出来的一样 */
const merged = z.object({
  key: z.string(),
  area: z.string(),
  original: parts,
  parts,
  vars: z.array(z.object({ label: z.string(), code: z.string() })),
  /** 认不准现在是哪一句了，不自动撤 */
  unsure: z.boolean().optional(),
});
export type Merged = z.infer<typeof merged>;

/** 一个文件 */
const saved = z.object({
  base: z.string(),
  edits: z.array(edit.extend({ n: z.number() })),
  merged: z.array(merged),
  /** 写回的全文的哈希 */
  hash: z.string(),
});
export type Saved = z.infer<typeof saved>;

/** 最近一次写源文件：新的全文写在 temp 这个临时文件里，before 是写之前的记录 */
const writing = z.object({ file: z.string(), temp: z.string(), before: saved });
export type Writing = z.infer<typeof writing>;

const log = z.object({
  version: z.literal(1),
  files: z.record(z.string(), saved),
  writing: writing.optional(),
});
export type Log = z.infer<typeof log>;

/** 读改动记录；内容有任何不对（不是 JSON、缺字段、底稿有语法错误、改动和底稿对不上）就抛错 */
export function readLog(text: string): Log {
  const { files, writing: last } = log.parse(JSON.parse(text));
  const check = (file: string, s: Saved) => {
    const { slots } = parse(file, s.base);
    for (const e of s.edits) {
      const slot = slots[e.n];
      if (!slot) throw new Error(`${file} 里没有第 ${e.n} 个位`);
      checkParts(
        e.parts,
        slot.vars.map((_, v) => `${v}`),
      );
    }
    for (const m of s.merged)
      for (const p of [m.original, m.parts])
        checkParts(
          p,
          m.vars.map((v) => v.label),
        );
  };
  for (const [file, s] of Object.entries(files)) check(file, s);
  if (last) check(last.file, last.before);
  return { version: 1, files, writing: last };
}

/** 写好并落到磁盘上才算完：之后改名换上去时，断电也不会换上一个空的 */
export function flush(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const fd = openSync(path, 'w');
  try {
    writeFileSync(fd, text);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
