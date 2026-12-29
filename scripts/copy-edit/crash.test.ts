/* 编辑器在写文件的任何一步被强行结束：再开以后，源文件和改动记录要对得上，改过的每一处都还能撤。
   把写磁盘的几样操作换成会「断」的：到了第 at 步就停住，那一步写了一半，之后的都做不成，和进程没了一样。
   另有一种是只有那一步没做成（如磁盘满了），进程还在。 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type * as Fs from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Part } from '../../src/web/dev/copy/api.js';
import { Store } from './store.js';

/** 还能做几步；undefined 是不断 */
const crash = vi.hoisted(() => ({
  left: undefined as number | undefined,
  /** 只有这一步做不成，之后的照常 */
  once: false,
}));

vi.mock('node:fs', async (original) => {
  const fs = await original<typeof Fs>();
  const step =
    <A extends unknown[], R>(run: (...args: A) => R, half?: (...args: A) => void) =>
    (...args: A): R => {
      if (crash.left === undefined) return run(...args);
      if (crash.left === 0) half?.(...args);
      if (crash.left <= 0) {
        crash.left = crash.once ? undefined : -1;
        throw new Error('进程没了');
      }
      crash.left--;
      return run(...args);
    };
  return {
    ...fs,
    openSync: step(fs.openSync),
    fsyncSync: step(fs.fsyncSync),
    renameSync: step(fs.renameSync),
    rmSync: step(fs.rmSync),
    writeFileSync: step(fs.writeFileSync, (to, data) =>
      fs.writeFileSync(to, String(data).slice(0, 40)),
    ),
  };
});

const FILE = 'src/web/a.ts';
const CODE = "export const list = ['甲句', '乙句', '丙句'];\n";
let root = '';
const read = () => readFileSync(join(root, FILE), 'utf8');
const put = (text: string) => {
  mkdirSync(dirname(join(root, FILE)), { recursive: true });
  writeFileSync(join(root, FILE), text);
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'copy-edit-'));
  writeFileSync(join(root, '.prettierrc.json'), '{ "singleQuote": true }');
});
afterEach(() => {
  crash.left = undefined;
  crash.once = false;
  rmSync(root, { recursive: true });
});

const say = (parts: readonly Part[]) => parts.join('');
const changesOf = async (s: Store) =>
  (await s.state()).changes.map((c) => `${say(c.original)}→${say(c.parts)}`);
async function save(s: Store, from: string, to: string) {
  const e = (await s.state()).entries.find((x) => say(x.parts) === from)!;
  await s.save(e.id, e.rev, e.parts, [to]);
}
const undo = async (s: Store, to: string) =>
  s.undo((await s.state()).changes.find((c) => say(c.parts) === to)!.key);

type Op = (s: Store) => Promise<unknown>;
/** 先做的，断在里面的那一次，那一次之前、之后的源文件和改动 */
type Case = { prepare: Op; op: Op; before: [string, string[]]; after: [string, string[]] };
const editAgain: Case = {
  prepare: (s) => save(s, '甲句', '甲新'),
  op: (s) => save(s, '丙句', '丙新'),
  before: [CODE.replace('甲句', '甲新'), ['甲句→甲新']],
  after: [CODE.replace('甲句', '甲新').replace('丙句', '丙新'), ['甲句→甲新', '丙句→丙新']],
};
const undoMerged: Case = {
  prepare: async (s) => {
    await save(s, '甲句', '甲新');
    put(`${read()}// 别人加的\n`);
    await save(s, '丙句', '丙新');
  },
  op: (s) => undo(s, '甲新'),
  before: [
    `${CODE.replace('甲句', '甲新').replace('丙句', '丙新')}// 别人加的\n`,
    ['丙句→丙新', '甲句→甲新'],
  ],
  after: [`${CODE.replace('丙句', '丙新')}// 别人加的\n`, ['丙句→丙新']],
};

/** 从断在第 0 步试到不断为止，每次都从头来；断了以后交给 after */
async function eachStep(
  prepare: Op,
  op: Op,
  after: (store: Store, done: boolean) => Promise<void>,
) {
  for (let at = 0; ; at++) {
    rmSync(join(root, '.handoff'), { recursive: true, force: true });
    put(CODE);
    const store = new Store(root);
    await prepare(store);
    crash.left = at;
    const done = await op(store).then(
      () => true,
      () => false,
    );
    const reached = crash.once ? crash.left === undefined : crash.left < 0;
    crash.left = undefined;
    if (!reached) {
      expect(done).toBe(true);
      return at;
    }
    await after(store, done);
  }
}

describe.each([
  ['再改一处', editAgain],
  ['撤销已并入的一处', undoMerged],
])('断在半路：%s', (_, { prepare, op, before, after }) => {
  it('再开以后不是之前的样子就是之后的样子，全部撤得掉', async () => {
    const seen = new Set<string>();
    const steps = await eachStep(prepare, op, async () => {
      const store = new Store(root);
      const state = [read(), await changesOf(store)];
      expect([before, after]).toContainEqual(state);
      seen.add(state[0] as string);
      expect(await store.undoAll()).toEqual([]);
      expect(read().replace('// 别人加的\n', '')).toBe(CODE);
      expect(await changesOf(store)).toEqual([]);
    });
    expect(steps).toBeGreaterThan(6);
    expect(seen.size).toBe(2);
  });
});

describe('断在半路：再改一处', () => {
  const { prepare, op, before, after } = editAgain;

  it('再开的时候又断在半路，也一样', async () => {
    await eachStep(prepare, op, async () => {
      // 每一步断了以后，再开时断在它的头几步，最后一次不断
      for (const again of [0, 1, 2, 3, 4, 5]) {
        crash.left = again;
        try {
          new Store(root);
        } catch {
          // 又断了
        }
        crash.left = undefined;
      }
      const store = new Store(root);
      expect([before, after]).toContainEqual([read(), await changesOf(store)]);
      expect(await store.undoAll()).toEqual([]);
      expect(read()).toBe(CODE);
    });
  });

  it('断了以后、再开之前文件又被别的东西改过：别人的改动还在，写进文件的每一处都撤得掉', async () => {
    await eachStep(prepare, op, async () => {
      put(`// 头\n${read()}`);
      const store = new Store(root);
      expect(read()).toMatch(/^\/\/ 头\n/);
      await store.undoAll();
      expect(read().replace('// 头\n', '')).toBe(CODE);
    });
  });
});

describe('有一步没写成，进程还在：再改一处', () => {
  const { prepare, op, before, after } = editAgain;
  beforeEach(() => {
    crash.once = true;
  });

  it('报错，退回之前的样子，再做一次就好', async () => {
    const steps = await eachStep(prepare, op, async (store, done) => {
      expect(done).toBe(false);
      expect([read(), await changesOf(store)]).toEqual(before);
      expect(await changesOf(new Store(root))).toEqual(before[1]);
      await op(store);
      expect([read(), await changesOf(store)]).toEqual(after);
      expect(await changesOf(new Store(root))).toEqual(after[1]);
    });
    expect(steps).toBeGreaterThan(6);
  });

  it('停掉以后源文件又被改过，记录里也没有没做成的那一处', async () => {
    await eachStep(prepare, op, async () => {
      put(`// 头\n${read()}`);
      const store = new Store(root);
      expect(await changesOf(store)).toEqual(before[1]);
      expect(await store.undoAll()).toEqual([]);
      expect(read().replace('// 头\n', '')).toBe(CODE);
    });
  });
});
