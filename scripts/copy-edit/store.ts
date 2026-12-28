/* 文案编辑器：底稿和改动表，保存、撤销，改动记录。

   一个文件写回的内容只由底稿（第一次改它之前的全文）和改动表（底稿里的第几个位 → 新的字）决定，每次都从底稿重新算。
   磁盘上的内容和上一次写回的不一样，就是被别的东西改过：以磁盘上的为准，它成为新的底稿，以前改过的几处变成「已并入」。

   随时可能被强行结束，所以写源文件分三步，断在哪一步，下次启动都接得上（见 commit、finish）：
   新的全文写进临时文件 → 记录写成改过以后的样子，并记下写的是哪个文件、写之前是什么样 → 临时文件改名换上去。
   换上去以后临时文件就不在了，所以「写到哪了」看它在不在就知道，记录里那一条不用再去掉。 */
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Change, Entry, Part, State } from '../../src/web/dev/copy/api.js';
import { SCHEMA, areasOf, slotAreas } from './areas.js';
import {
  LOCKED,
  isListed,
  isLocked,
  judgedWords,
  labelsOf,
  serviceIndex,
  testIndex,
  textKey,
  varsOf,
  whereIs,
} from './entries.js';
import { editable, serviceCode, webTests } from './files.js';
import { flush, readLog } from './record.js';
import type { Edit, Log, Merged, Saved, Writing } from './record.js';
import { Invalid, build, checkParts, keepNbsp } from './render.js';
import type { Built } from './render.js';
import { SyntaxProblem, canon, parse, partsOf, sameParts } from './scan.js';
import type { Parsed, Slot } from './scan.js';

/** 文件被别的东西改过，没有写 */
export class Conflict extends Error {}

const SAVE_CONFLICT = '文件已被其他程序修改，未保存。请核对原文后重试。';
const UNDO_CONFLICT = '文件已被其他程序修改，无法撤销此处。';

interface FileState {
  file: string;
  base: Parsed;
  edits: Map<number, Edit>;
  merged: Merged[];
  /** 上一次写回的（没改过的是底稿） */
  now: Parsed;
  /** 上一次写回的全文的哈希 */
  hash: string;
  /** now 里的第 i 个位是底稿里的第几个 */
  order: number[];
}

const sha = (text: string) => createHash('sha256').update(text).digest('hex');
/** 底稿的版本 */
const revOf = (base: Parsed) => sha(base.text).slice(0, 16);
const idOf = (file: string, n: number) => `${file}#${n}`;
const texts = (edits: ReadonlyMap<number, Edit>) =>
  new Map([...edits].map(([n, e]) => [n, e.parts] as const));
const fresh = (file: string, base: Parsed): FileState => ({
  file,
  base,
  edits: new Map(),
  merged: [],
  now: base,
  hash: sha(base.text),
  order: base.slots.map((s) => s.n),
});
const savedOf = (f: FileState): Saved => ({
  base: f.base.text,
  edits: [...f.edits].map(([n, e]) => ({ n, ...e })),
  merged: f.merged,
  hash: f.hash,
});

/** 有没有字：空的、只剩变量的没有 */
const hasText = (parts: readonly Part[]) =>
  parts.some((p) => typeof p === 'string' && p.trim() !== '');

/** 列出来、没锁住的 */
const canEdit = (p: Parsed, words: ReadonlySet<string>): Slot[] =>
  p.slots.filter((s) => isListed(s) && !isLocked(s, words));

export class Store {
  private files = new Map<string, FileState>();
  private queue: Promise<unknown> = Promise.resolve();
  private readonly log: string;
  /** 放临时文件的目录：和源文件在同一个文件系统里，才能改名换上去；不放在源代码的目录里 */
  private readonly temps: string;
  private readonly service: (parts: readonly Part[]) => string[];
  private readonly tests: (parts: readonly Part[]) => Entry['tests'];
  /** 改动记录坏了：另存成了哪个文件 */
  setAside?: string;

  /** onWrite：写过源文件以后告诉一声（类型检查用） */
  constructor(
    readonly root: string,
    private readonly onWrite: (file: string) => void = () => {},
  ) {
    this.log = join(root, '.handoff/copy-editor/changes.json');
    this.temps = join(root, 'node_modules/.cache/copy-edit/writing');
    this.load();
    this.sync();
    this.service = serviceIndex(this.parseAll(serviceCode(root)));
    this.tests = testIndex(this.parseAll(webTests(root)));
  }

  /** 改过的文件（含「已并入」的） */
  changedFiles(): string[] {
    return [...this.files.values()]
      .filter((f) => f.edits.size > 0 || f.merged.length > 0)
      .map((f) => f.file);
  }

  state(): Promise<Omit<State, 'check'>> {
    return this.inTurn(() => {
      this.sync();
      const areas = areasOf(this.files.get(SCHEMA)?.now);
      const rank = (e: Entry) => areas.findIndex((a) => a.id === e.area);
      // 先按范围；同一个范围里照原来的次序：文件，再按出现的先后
      const entries = this.entries().sort((a, b) => rank(a) - rank(b));
      return { entries, changes: this.changes(), areas, root: this.root };
    });
  }

  /** rev、seen：用户看到这一句时底稿的版本，和那时的字。只比字不够：文件变过以后，同一个编号可能是字一样的另一句 */
  save(id: string, rev: unknown, seen: unknown, input: unknown): Promise<void> {
    const [, file = '', n = ''] = /^(.+)#(\d+)$/.exec(id) ?? [];
    return this.inTurn(() =>
      this.attempt(file, SAVE_CONFLICT, async (f) => {
        const slot = f.base.slots[Number(n)];
        if (rev !== revOf(f.base) || !slot || !this.listed(f, slot))
          throw new Conflict(SAVE_CONFLICT);
        const old = f.edits.get(slot.n);
        const shown = old?.parts ?? partsOf(slot);
        if (JSON.stringify(seen) !== JSON.stringify(shown)) throw new Conflict(SAVE_CONFLICT);
        if (isLocked(slot, this.words())) throw new Invalid(LOCKED);
        const parts = keepNbsp(checkParts(input, labelsOf(f.base, slot)), partsOf(slot));
        if (sameParts(parts, shown)) return true;
        const edits = new Map(f.edits);
        if (sameParts(parts, partsOf(slot))) edits.delete(slot.n);
        else edits.set(slot.n, { key: old?.key ?? randomUUID(), parts });
        return this.commit(f, { edits }, await this.build(f.base, edits));
      }),
    );
  }

  undo(key: string): Promise<void> {
    return this.inTurn(() => this.undoOne(key));
  }

  /** 撤销全部；回撤不了的几处的 key */
  undoAll(): Promise<string[]> {
    return this.inTurn(async () => {
      const failed: string[] = [];
      for (const file of this.changedFiles()) {
        const f = this.files.get(file)!;
        // 先一次撤完改动表里的，再从后往前撤「已并入」的
        const keys = [...f.edits.values()].map((e) => e.key);
        try {
          await this.attempt(file, UNDO_CONFLICT, async () => {
            if (f.edits.size === 0) return true;
            return this.commit(f, { edits: new Map() }, await this.build(f.base, new Map()));
          });
        } catch (e) {
          if (!(e instanceof Conflict)) throw e;
          failed.push(...keys);
        }
        for (const m of f.merged.filter((x) => !failed.includes(x.key)).reverse()) {
          try {
            await this.undoOne(m.key);
          } catch (e) {
            if (!(e instanceof Conflict || e instanceof Invalid)) throw e;
            failed.push(m.key);
          }
        }
      }
      return failed;
    });
  }

  private undoOne(key: string): Promise<void> {
    const at = [...this.files.values()].find(
      (f) =>
        f.merged.some((m) => m.key === key) || [...f.edits.values()].some((e) => e.key === key),
    );
    return this.attempt(at?.file ?? '', UNDO_CONFLICT, async (f) => {
      const hit = [...f.edits].find(([, e]) => e.key === key);
      if (hit) {
        const edits = new Map(f.edits);
        edits.delete(hit[0]);
        return this.commit(f, { edits }, await this.build(f.base, edits));
      }
      const m = f.merged.find((x) => x.key === key);
      const slot = m && this.slotOfMerged(f, m);
      if (!slot) throw new Conflict(UNDO_CONFLICT);
      // 改回原文以后的全文成为新的底稿：这一处从改动里去掉，别处改过的照旧
      const { now: base, order } = await this.build(
        f.base,
        new Map([[slot.n, { key, parts: m.original }]]),
      );
      const edits = new Map([...f.edits].map(([n, e]) => [order.indexOf(n), e]));
      const merged = f.merged.filter((x) => x !== m);
      return this.commit(f, { base, edits, merged }, await this.build(base, edits));
    });
  }

  /* ---------- 写 ---------- */

  /** 一个一个来，不并发 */
  private inTurn<T>(run: () => T | Promise<T>): Promise<T> {
    const next = this.queue.then(run);
    this.queue = next.catch(() => undefined);
    return next;
  }

  private build(base: Parsed, edits: ReadonlyMap<number, Edit>): Promise<Built> {
    return build(base, texts(edits), join(this.root, base.file));
  }

  /** 先照磁盘上的对一遍这个文件再做；做的当中文件又被改了（op 回 false）就重来 */
  private async attempt(
    file: string,
    conflict: string,
    op: (f: FileState) => Promise<boolean>,
  ): Promise<void> {
    for (let i = 0; i < 3; i++) {
      const f = this.files.get(file);
      if (!f) break;
      this.sync([file]);
      if (await op(f)) return;
    }
    throw new Conflict(conflict);
  }

  /** 写记录和源文件；磁盘上的已经不是上一次写回的样子就不写，回 false */
  private commit(
    f: FileState,
    next: Partial<Pick<FileState, 'base' | 'edits' | 'merged'>>,
    built: Built,
  ): boolean {
    if (this.read(f.file) !== f.now.text) return false;
    const old = { ...f };
    const writing: Writing = { file: f.file, temp: randomUUID(), before: savedOf(f) };
    const temp = join(this.temps, writing.temp);
    Object.assign(f, next, built, { hash: sha(built.now.text) });
    try {
      flush(temp, f.now.text);
      this.persist(writing);
      renameSync(temp, join(this.root, f.file));
    } catch (e) {
      Object.assign(f, old);
      this.persist();
      rmSync(temp, { force: true });
      throw e;
    }
    this.onWrite(f.file);
    return true;
  }

  private persist(writing?: Writing): void {
    const files: Log['files'] = Object.fromEntries(
      this.changedFiles().map((file) => [file, savedOf(this.files.get(file)!)]),
    );
    const log: Log = { version: 1, files, writing };
    flush(`${this.log}.tmp`, JSON.stringify(log, null, 1));
    renameSync(`${this.log}.tmp`, this.log);
  }

  /** 上次可能断在写源文件的半路。临时文件还在，就是还没有换上去 */
  private finish(files: Log['files'], { file, temp, before }: Writing): void {
    const path = join(this.temps, temp);
    const waiting = existsSync(path);
    const untouched = sha(this.read(file)) === before.hash;
    if (waiting && untouched) renameSync(path, join(this.root, file));
    // 没换成又不能接着换了（源文件后来被别的东西改过），或者源文件还是、又变回写之前的样子：照写之前的记录
    else if (waiting || untouched) files[file] = before;
  }

  /* ---------- 读，和磁盘对齐 ---------- */

  /** 文件不在时当作空的 */
  private read(file: string): string {
    try {
      return readFileSync(join(this.root, file), 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return '';
      throw e;
    }
  }

  private *parseAll(files: string[]): Generator<Parsed> {
    for (const file of files) {
      try {
        yield parse(file, this.read(file));
      } catch (e) {
        if (!(e instanceof SyntaxProblem)) throw e;
      }
    }
  }

  private load(): void {
    let text: string;
    try {
      text = readFileSync(this.log, 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw e;
    }
    let log: Log;
    try {
      log = readLog(text);
    } catch {
      // 只丢掉撤销，改过的字都在源文件里
      const when = new Date().toLocaleString('sv-SE').replace(/\D/g, '-');
      this.setAside = `changes-${when}.json`;
      renameSync(this.log, join(dirname(this.log), this.setAside));
      return;
    }
    const { files, writing } = log;
    if (writing) this.finish(files, writing);
    for (const [file, saved] of Object.entries(files)) {
      // 已经提交了，或者恢复了
      if (this.read(file) === this.committed(file)) continue;
      const f = fresh(file, parse(file, saved.base));
      f.edits = new Map(saved.edits.map(({ n, ...e }) => [n, e]));
      f.merged = saved.merged;
      // now 先留着底稿，由 sync 照磁盘上的读
      f.hash = saved.hash;
      this.files.set(file, f);
    }
    this.persist();
    if (writing) rmSync(join(this.temps, writing.temp), { force: true });
  }

  private committed(file: string): string | undefined {
    try {
      return execFileSync('git', ['show', `HEAD:${file}`], {
        cwd: this.root,
        encoding: 'utf8',
        maxBuffer: 1 << 26,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
    } catch {
      return undefined;
    }
  }

  /** 把磁盘上被别的东西改过的、新加的、删掉的文件读进来。语法有错的（多半正写到一半）先不管，照旧不许写 */
  private sync(files = [...editable(this.root), ...this.files.keys()]): void {
    let changed = false;
    for (const file of new Set(files)) {
      const text = this.read(file);
      const f = this.files.get(file);
      if (f && sha(text) === f.hash) {
        // 重新启动以后头一次读到上一次写回的
        if (f.now.text !== text) {
          f.now = parse(file, text);
          f.order = canon(f.base, texts(f.edits)).order;
        }
        continue;
      }
      try {
        if (!f) this.files.set(file, fresh(file, parse(file, text)));
        else {
          this.rebase(f, text);
          changed = true;
        }
      } catch (e) {
        if (!(e instanceof SyntaxProblem)) throw e;
      }
    }
    if (changed) this.persist();
  }

  /** 磁盘上的全文成为新的底稿 */
  private rebase(f: FileState, text: string): void {
    // 有人把文件恢复成了底稿：改过的几处都已经不在，不算「已并入」
    const reverted = text === f.base.text;
    const base = reverted ? f.base : parse(f.file, text);
    const merged = reverted ? f.merged : this.merge(f, base);
    Object.assign(f, fresh(f.file, base), { merged });
  }

  /** 换成新的底稿 base 以后的「已并入」：以前的，加上改动表里的几处。
      换之前、换之后只要有两句的字一样，就说不准剩下的、找到的是不是它；
      这一次不见了的，以后再出现也说不准。都不再自动撤 */
  private merge(f: FileState, base: Parsed): Merged[] {
    const words = this.words();
    const area = slotAreas(f.base);
    const before = canEdit(f.base, words).map((s) =>
      textKey(f.edits.get(s.n)?.parts ?? partsOf(s)),
    );
    const after = canEdit(base, words).map((s) => textKey(partsOf(s)));
    const count = (all: string[], parts: Part[]) => all.filter((t) => t === textKey(parts)).length;
    const old = f.merged.map((m) => {
      const [was, is] = [count(before, m.parts), count(after, m.parts)];
      // 换之前就没有的不算：是用户又改过，撤掉后来那一处它就回来
      return { ...m, unsure: m.unsure || was > 1 || is > 1 || is < was };
    });
    const added = [...f.edits].map(([n, e]) => {
      const slot = f.base.slots[n]!;
      const order = e.parts.flatMap((p) => (typeof p === 'string' ? [] : [p.v]));
      const move = (p: Part): Part => (typeof p === 'string' ? p : { v: order.indexOf(p.v) });
      const vars = varsOf(labelsOf(f.base, slot), f.base, slot, partsOf(slot));
      return {
        key: e.key,
        area: area(slot),
        original: partsOf(slot).map(move),
        parts: e.parts.map(move),
        vars: order.map((v) => vars[v]!),
        unsure: count(before, e.parts) > 1 || count(after, e.parts) !== 1,
      };
    });
    return [...old, ...added];
  }

  /** 「已并入」的一处现在在哪里：字正好等于它的新文、没有再改过的，只有一个才算 */
  private slotOfMerged(f: FileState, m: Merged, words = this.words()): Slot | undefined {
    if (m.unsure) return undefined;
    const key = textKey(m.parts);
    // 后来的改动动过这样的字：它自己那句又改过，或者别的句子改成了这样。先撤后来的
    const later = f.merged.slice(f.merged.findIndex((x) => x.key === m.key) + 1);
    if (later.some((x) => [x.original, x.parts].some((p) => textKey(p) === key))) return undefined;
    const hits = canEdit(f.base, words).filter((s) => textKey(partsOf(s)) === key);
    return hits.length === 1 && !f.edits.has(hits[0]!.n) ? hits[0] : undefined;
  }

  /* ---------- 给界面的 ---------- */

  private words(): Set<string> {
    return judgedWords([...this.files.values()].map((f) => f.base));
  }

  private listed(f: FileState, s: Slot): boolean {
    return f.edits.has(s.n) || isListed(s);
  }

  private entries(): Entry[] {
    const words = this.words();
    const out: Entry[] = [];
    const count = new Map<string, number>();
    for (const f of [...this.files.values()].sort((a, b) => (a.file < b.file ? -1 : 1))) {
      const area = slotAreas(f.base);
      const rev = revOf(f.base);
      f.order.forEach((n, i) => {
        const s = f.base.slots[n]!;
        if (!this.listed(f, s)) return;
        const original = partsOf(s);
        const parts = f.edits.get(n)?.parts ?? original;
        const now = f.now.slots[i]!;
        const key = textKey(parts);
        count.set(key, (count.get(key) ?? 0) + 1);
        out.push({
          id: idOf(f.file, n),
          rev,
          file: f.file,
          ...whereIs(f.now, now),
          area: area(s),
          parts,
          original,
          vars: varsOf(labelsOf(f.base, s), f.now, now, parts),
          ...(isLocked(s, words) && { locked: LOCKED }),
          same: 0,
          service: this.service(original),
          tests: this.tests(original),
        });
      });
    }
    for (const e of out) if (hasText(e.parts)) e.same = count.get(textKey(e.parts))! - 1;
    return out;
  }

  private changes(): Change[] {
    const words = this.words();
    return [...this.files.values()].flatMap((f): Change[] => {
      const area = slotAreas(f.base);
      const edits = f.order.flatMap((n, i): Change[] => {
        const e = f.edits.get(n);
        if (!e) return [];
        const s = f.base.slots[n]!;
        const vars = varsOf(labelsOf(f.base, s), f.now, f.now.slots[i]!, e.parts);
        const id = idOf(f.file, n);
        return [{ id, file: f.file, area: area(s), original: partsOf(s), vars, ...e }];
      });
      const merged = f.merged.map(({ unsure, ...m }): Change => {
        const s = this.slotOfMerged(f, { unsure, ...m }, words);
        return { ...(s && { id: idOf(f.file, s.n) }), file: f.file, merged: true, ...m };
      });
      return [...edits, ...merged];
    });
  }
}
