import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Part } from '../../src/web/dev/copy/api.js';
import { Invalid } from './render.js';
import { Conflict, Store } from './store.js';

const A = 'src/web/a.tsx';
const B = 'packages/ui/src/b.ts';
const CODE_A = [
  "export const list = ['甲句', '乙句', '丙句'];",
  'export const P = ({ n, unread }: { n: number; unread: boolean }) => (',
  '  <p title="标题">',
  "    共 {n} 条，{unread ? '有未读' : '都读了'}",
  '  </p>',
  ');',
  '',
].join('\n');
const CODE_B = "export const text = '组件库的字';\n";
const v = (n: number): Part => ({ v: n });

let root = '';
const read = (file: string) => readFileSync(join(root, file), 'utf8');
const put = (file: string, text: string) => {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), text);
};
const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'pipe' });
const commit = () => {
  git('add', '-A');
  git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'x');
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'copy-edit-'));
  git('init', '-q');
  put('.gitignore', '.handoff/\n');
  put('.prettierrc.json', '{ "singleQuote": true, "printWidth": 100 }');
  put(A, CODE_A);
  put(B, CODE_B);
  commit();
});
afterEach(() => rmSync(root, { recursive: true }));

/** 一句一句的显示：字照写，变量写它在输入框里的写法 */
async function look(store: Store) {
  const { entries, changes } = await store.state();
  const text = (parts: readonly Part[], vars: { label: string }[]) =>
    parts.map((p) => (typeof p === 'string' ? p : vars[p.v]!.label)).join('');
  return {
    entries: entries.map((e) => text(e.parts, e.vars)),
    changes: changes.map(
      (c) =>
        `${text(c.original, c.vars)} → ${text(c.parts, c.vars)}${c.merged ? '（已并入）' : ''}${c.id ? '' : '（没有位）'}`,
    ),
  };
}
/** 找到现在写着 from 的那一句，改成 to */
async function save(store: Store, from: string, to: Part[]) {
  const { entries } = await store.state();
  const e = entries.find((x) => x.parts.some((p) => typeof p === 'string' && p.includes(from)))!;
  await store.save(e.id, e.rev, e.parts, to);
}
const keyOf = async (store: Store, to: string) =>
  (await store.state()).changes.find((c) => c.parts.some((p) => p === to))!.key;

describe('保存和撤销', () => {
  it('写回源文件，列在改动里；任何次序撤销都像没改过那一处，全部撤销以后一字不差', async () => {
    const store = new Store(root);
    await save(store, '甲句', ['甲新']);
    await save(store, '共 ', [v(1), '，一共 ', v(0), ' 条']);
    await save(store, '有未读', ['没看完']);
    await save(store, '丙句', ['丙新']);
    await save(store, '组件库', ['库的字']);
    expect(read(A)).toContain("['甲新', '乙句', '丙新']");
    expect(read(A)).toContain("{unread ? '没看完' : '都读了'}，一共 {n} 条");
    expect((await look(store)).changes).toEqual([
      '组件库的字 → 库的字',
      '甲句 → 甲新',
      '丙句 → 丙新',
      '共 {n} 条，{变量 1} → {变量 1}，一共 {n} 条',
      '有未读 → 没看完',
    ]);

    await store.undo(await keyOf(store, '甲新'));
    await store.undo((await store.state()).changes.find((c) => c.vars.length > 0)!.key);
    expect(read(A)).toBe(CODE_A.replace('丙句', '丙新').replace('有未读', '没看完'));

    expect(await store.undoAll()).toEqual([]);
    expect([read(A), read(B)]).toEqual([CODE_A, CODE_B]);
    expect((await look(store)).changes).toEqual([]);
  });

  it('改回原文就不算改动；再改一次还是同一处', async () => {
    const store = new Store(root);
    await save(store, '甲句', ['一']);
    const key = await keyOf(store, '一');
    await save(store, '一', ['二']);
    expect(await keyOf(store, '二')).toBe(key);
    await save(store, '二', ['甲句']);
    expect((await look(store)).changes).toEqual([]);
    expect(read(A)).toBe(CODE_A);
  });

  it('原文的不换行空格重打成普通空格：照旧写成不换行的；别的字没变就不算改动', async () => {
    const code = "export const P = () => (\n  <p>\n    <b />\n    {'\u00a0条未读'}\n  </p>\n);\n";
    put(A, code);
    const store = new Store(root);
    await save(store, '条未读', [v(0), ' 条未读']);
    expect((await look(store)).changes).toEqual([]);
    expect(read(A)).toBe(code);
    await save(store, '条未读', [v(0), ' 条新消息']);
    expect((await look(store)).entries).toContain('{变量 1}\u00a0条新消息');
    await save(store, '条新消息', [v(0), ' 条未读']);
    expect((await look(store)).changes).toEqual([]);
    expect(read(A)).toBe(code);
  });

  it('存成空的、只剩变量的：仍在列表里，重开以后也在，能再改；乱序撤销、全部撤销都准', async () => {
    const pages = 'export const p = (n: number) => [`第 ${n} 页`, `余 ${n} 页`];\n';
    put(B, pages);
    const store = new Store(root);
    await save(store, '第 ', [v(0)]);
    await save(store, '余 ', [v(0)]);
    await save(store, '甲句', []);
    await save(store, '丙句', [' ']);
    await save(store, '标题', []);
    await save(store, '共 ', [v(1), v(0)]);
    await save(store, '有未读', []);
    expect(read(A)).toBe(
      [
        "export const list = ['', '乙句', ''];",
        'export const P = ({ n, unread }: { n: number; unread: boolean }) => (',
        '  <p title="">',
        "    {''}",
        "    {unread ? '' : '都读了'}",
        '    {n}',
        '  </p>',
        ');',
        '',
      ].join('\n'),
    );
    const again = new Store(root);
    expect(await again.state()).toEqual(await store.state());
    expect((await look(again)).changes).toEqual([
      '第 {n} 页 → {n}',
      '余 {n} 页 → {n}',
      '甲句 → ',
      '丙句 → ',
      '标题 → ',
      '共 {n} 条，{变量 1} → {变量 1}{n}',
      '有未读 → ',
    ]);
    const { entries, changes } = await again.state();
    const bare = entries.filter((e) => !e.parts.some((p) => typeof p === 'string'));
    expect(bare.map((e) => e.same)).toEqual([0, 0, 0, 0, 0, 0, 0]);

    const [first, third] = bare.filter((e) => e.file === A);
    expect(third!.original).toEqual(['丙句']);
    await again.save(first!.id, first!.rev, first!.parts, ['甲新']);
    for (const of of ['共 ', '丙句', '标题'])
      await again.undo(changes.find((c) => c.original[0] === of)!.key);
    expect(read(A)).toBe(CODE_A.replace('甲句', '甲新').replace('有未读', ''));
    expect(await again.undoAll()).toEqual([]);
    expect([read(A), read(B)]).toEqual([CODE_A, pages]);
  });

  it('全部撤销时底稿原样写回，不重新排版', async () => {
    const messy = "export const a   = '甲句' ;\n";
    put(A, messy);
    const store = new Store(root);
    await save(store, '甲句', ['甲新']);
    expect(read(A)).toBe("export const a = '甲新';\n");
    await store.undoAll();
    expect(read(A)).toBe(messy);
  });

  it('锁住的、没列出来的、不存在的、范围外的文件都写不了', async () => {
    const locked = "export const a = (x: string) => x === '甲句';\n";
    put('src/web/c.ts', `${locked}export const id = 'some-id';\n`);
    put('src/web/dev/mock.ts', "export const a = '演示';\n");
    const store = new Store(root);
    const { entries } = await store.state();
    const revOf = (file: string) => entries.find((e) => e.file === file)?.rev;
    const attempt = (file: string, n: number, seen: string) =>
      store.save(`${file}#${n}`, revOf(file), [seen], ['新']);
    await expect(attempt('src/web/c.ts', 0, '甲句')).rejects.toThrow(Invalid);
    await expect(attempt(A, 0, '甲句')).rejects.toThrow(Invalid);
    await expect(attempt('src/web/c.ts', 1, 'some-id')).rejects.toThrow(Conflict);
    await expect(attempt(A, 99, '甲句')).rejects.toThrow(Conflict);
    await expect(attempt('src/web/dev/mock.ts', 0, '演示')).rejects.toThrow(Conflict);
    expect((await look(store)).changes).toEqual([]);
    expect(read('src/web/c.ts')).toContain(locked);
  });

  it('同时来的几个请求一个一个做', async () => {
    const store = new Store(root);
    const { entries } = await store.state();
    await Promise.all(
      entries.slice(0, 4).map((e, i) => store.save(e.id, e.rev, e.parts, [...e.parts, `${i}`])),
    );
    expect((await look(store)).changes).toHaveLength(4);
    await store.undoAll();
    expect([read(A), read(B)]).toEqual([CODE_A, CODE_B]);
  });
});

it('列表先按范围的次序，同一个范围里按文件、再按出现的先后', async () => {
  put('src/web/widgets/tasks/a.ts', "export const a = '任务的字';\n");
  put('src/web/widgets/chat/z.ts', "export const a = '会话的字';\n");
  put('src/web/widgets/chat/b.ts', "export const a = ['会话一', '会话二'];\n");
  expect((await look(new Store(root))).entries.slice(0, 6)).toEqual([
    '会话一',
    '会话二',
    '会话的字',
    '任务的字',
    '组件库的字',
    '甲句',
  ]);
});

describe('文件被别的东西改过', () => {
  it('别处被改：照常保存，别人的改动还在；以前改过的变成已并入，还能撤销', async () => {
    const store = new Store(root);
    await save(store, '共 ', [v(1), '，一共 ', v(0), ' 条']);
    await save(store, '甲句', ['甲新']);
    put(A, `// 别人加的\n${read(A).replace('乙句', '别人改的')}`);
    await save(store, '丙句', ['丙新']);
    expect(read(A)).toMatch(/^\/\/ 别人加的\n.*\['甲新', '别人改的', '丙新'\]/);
    expect((await look(store)).changes).toEqual([
      '丙句 → 丙新',
      '共 {n} 条，{变量 1} → {变量 1}，一共 {n} 条（已并入）',
      '甲句 → 甲新（已并入）',
    ]);
    expect(await store.undoAll()).toEqual([]);
    expect(read(A)).toBe(`// 别人加的\n${CODE_A.replace('乙句', '别人改的')}`);
    expect((await look(store)).changes).toEqual([]);
  });

  it('撤销已并入的一处时，同一个文件里别处改过的照旧，之后也撤得掉', async () => {
    const store = new Store(root);
    await save(store, '共 ', [v(1), '，一共 ', v(0), ' 条']);
    put(A, `${read(A)}// 尾\n`);
    await save(store, '有未读', ['没看完']);
    await store.undo((await store.state()).changes.find((c) => c.merged)!.key);
    expect(read(A)).toBe(`${CODE_A.replace('有未读', '没看完')}// 尾\n`);
    expect((await look(store)).changes).toEqual(['有未读 → 没看完']);
    await store.undoAll();
    expect(read(A)).toBe(`${CODE_A}// 尾\n`);
  });

  it('撤销已并入的一处，位的次序跟着变了：别处改过的字还在原来的句子上', async () => {
    const code =
      "export const f = (a: boolean, b: boolean) => `${a ? '子' : '丑'}和${b ? '寅' : '卯'}`;\n";
    put(A, code);
    const store = new Store(root);
    await save(store, '和', [v(1), '与', v(0)]);
    put(A, `${read(A)}// 尾\n`);
    await save(store, '丑', ['丑新']);
    await save(store, '寅', ['寅新']);
    await store.undo((await store.state()).changes.find((c) => c.merged)!.key);
    const left = `${code.replace('丑', '丑新').replace('寅', '寅新')}// 尾\n`;
    expect(read(A)).toBe(left);
    expect((await look(store)).changes).toEqual(['丑 → 丑新', '寅 → 寅新']);
    await store.undo(await keyOf(store, '丑新'));
    expect(read(A)).toBe(left.replace('丑新', '丑'));
  });

  it('同一处被改：不写', async () => {
    const store = new Store(root);
    const seen = (await store.state()).entries.find((e) => e.parts[0] === '甲句')!;
    const theirs = CODE_A.replace('甲句', '别人改的');
    put(A, theirs);
    await expect(store.save(seen.id, seen.rev, seen.parts, ['甲新'])).rejects.toThrow(Conflict);
    expect(read(A)).toBe(theirs);
  });

  it('看到的是旧的内容就不写，哪怕同一个编号上还是一样的字', async () => {
    put(A, "export const units = [{ of: '甲', unit: '秒' }];\n");
    const store = new Store(root);
    const seen = (await store.state()).entries.find((e) => e.parts[0] === '秒')!;
    const theirs = "export const units = [{ of: '乙', unit: '秒' }, { of: '甲', unit: '秒' }];\n";
    put(A, theirs);
    await expect(store.save(seen.id, seen.rev, seen.parts, ['秒钟'])).rejects.toThrow(Conflict);
    expect(read(A)).toBe(theirs);
    const now = (await store.state()).entries.filter((e) => e.parts[0] === '秒');
    expect(now.map((e) => e.id)).toContain(seen.id);
    await store.save(now[1]!.id, now[1]!.rev, now[1]!.parts, ['秒钟']);
    expect(read(A)).toContain("{ of: '甲', unit: '秒钟' }");
  });

  it('已并入的一处，新文找不到或者不止一个：不撤，别的照撤', async () => {
    const store = new Store(root);
    await save(store, '甲句', ['甲新']);
    await save(store, '丙句', ['丙新']);
    await save(store, '组件库', ['库的字']);
    const theirs = read(A).replace('甲新', '没了').replace('乙句', '丙新');
    put(A, theirs);
    const failed = await store.undoAll();
    expect(failed).toHaveLength(2);
    expect([read(A), read(B)]).toEqual([theirs, CODE_B]);
    expect((await look(store)).changes).toEqual([
      '甲句 → 甲新（已并入）（没有位）',
      '丙句 → 丙新（已并入）（没有位）',
    ]);
    await expect(store.undo(failed[0]!)).rejects.toThrow(Conflict);
  });

  it('存成空的、只剩变量的并入以后认不出是哪一句：不撤，仍列在改动里', async () => {
    const store = new Store(root);
    await save(store, '甲句', []);
    await save(store, '共 ', [v(0), v(1)]);
    const theirs = `${read(A)}// 尾\n`;
    put(A, theirs);
    const changes = [
      '甲句 → （已并入）（没有位）',
      '共 {n} 条，{变量 1} → {n}{变量 1}（已并入）（没有位）',
    ];
    for (const s of [store, new Store(root)]) {
      expect((await look(s)).changes).toEqual(changes);
      const { key } = (await s.state()).changes[0]!;
      await expect(s.undo(key)).rejects.toThrow(Conflict);
      expect(await s.undoAll()).toHaveLength(2);
    }
    expect(read(A)).toBe(theirs);
  });

  it('已并入的一处没有了，剩下一句字一样的不是它：不撤', async () => {
    const store = new Store(root);
    await save(store, '甲句', ['都读了']);
    const theirs = read(A).replace("'都读了', ", '');
    put(A, theirs);
    expect(await store.undoAll()).toHaveLength(1);
    expect(read(A)).toBe(theirs);
    expect((await look(store)).changes).toEqual(['甲句 → 都读了（已并入）（没有位）']);
  });

  it('已并入的一处没有了，后来别处又有了一样的字：不撤', async () => {
    const store = new Store(root);
    await save(store, '甲句', ['新字']);
    put(A, read(A).replace("'新字', ", ''));
    await store.state();
    const theirs = read(A).replace('丙句', '新字');
    put(A, theirs);
    expect(await store.undoAll()).toHaveLength(1);
    expect(read(A)).toBe(theirs);
  });

  it('并入以后那一句被删掉，后来别处又有了一样的字：不撤', async () => {
    const store = new Store(root);
    await save(store, '甲句', ['新字']);
    put(A, `${read(A)}// 尾\n`);
    expect((await look(store)).changes).toEqual(['甲句 → 新字（已并入）']);
    put(A, read(A).replace("'新字', ", ''));
    await store.state();
    const theirs = read(A).replace('丙句', '新字');
    put(A, theirs);
    expect((await look(store)).changes).toEqual(['甲句 → 新字（已并入）（没有位）']);
    await expect(store.undo((await store.state()).changes[0]!.key)).rejects.toThrow(Conflict);
    expect(await store.undoAll()).toHaveLength(1);
    expect(read(A)).toBe(theirs);
  });

  it('并入以后又有了字一样的一句，再少掉一句：说不准剩下的是哪一句，不撤', async () => {
    const store = new Store(root);
    await save(store, '甲句', ['新字']);
    put(A, `${read(A)}// 尾\n`);
    await save(store, '丙句', ['新字']);
    const theirs = read(A).replace("'新字', ", '');
    put(A, theirs);
    expect(await store.undoAll()).toHaveLength(2);
    expect(read(A)).toBe(theirs);
  });

  it('已并入的只在能改的句子里找：代码里的、锁住的一样的字不动', async () => {
    put(B, "export const a = ['甲句', '乙句'];\n");
    const store = new Store(root);
    await save(store, '甲句', ['kind']);
    await save(store, '乙句', ['乙新']);
    const theirs =
      "export const b = { t: 'kind' as const };\nexport const c = (x: string) => x === '乙新';\n";
    put(B, theirs);
    expect(await store.undoAll()).toHaveLength(2);
    expect(read(B)).toBe(theirs);
  });

  it('代码里有一样的字，不妨碍撤已并入的', async () => {
    const code = "export const a = { label: '甲句', type: 'Token' as const };\n";
    put(B, code);
    const store = new Store(root);
    await save(store, '甲句', ['Token']);
    put(B, `${read(B)}// 尾\n`);
    expect(await store.undoAll()).toEqual([]);
    expect(read(B)).toBe(`${code}// 尾\n`);
  });

  it('已并入的一处又改过：先撤后一次，再撤前一次', async () => {
    const store = new Store(root);
    await save(store, '甲句', ['一']);
    put(A, `${read(A)}// 尾\n`);
    await save(store, '一', ['二']);
    put(A, `${read(A)}// 尾\n`);
    expect((await look(store)).changes).toEqual([
      '甲句 → 一（已并入）（没有位）',
      '一 → 二（已并入）',
    ]);
    expect(await store.undoAll()).toEqual([]);
    expect(read(A)).toBe(`${CODE_A}// 尾\n// 尾\n`);
  });

  it('已并入的一处又改过，另一句改成了它的字：不能单独撤到那一句上，全部撤销照样撤干净', async () => {
    const store = new Store(root);
    await save(store, '甲句', ['等待中']);
    put(A, `${read(A)}// 尾\n`);
    await save(store, '等待中', ['闲着']);
    await save(store, '丙句', ['等待中']);
    const theirs = `${read(A)}// 尾\n`;
    put(A, theirs);
    const { changes } = await look(store);
    expect(changes).toEqual([
      '甲句 → 等待中（已并入）（没有位）',
      '等待中 → 闲着（已并入）',
      '丙句 → 等待中（已并入）',
    ]);
    await expect(store.undo((await store.state()).changes[0]!.key)).rejects.toThrow(Conflict);
    expect(read(A)).toBe(theirs);
    expect(await store.undoAll()).toEqual([]);
    expect(read(A)).toBe(`${CODE_A}// 尾\n// 尾\n`);
  });

  it('别人把文件恢复成原来的样子：改动都不在了', async () => {
    const store = new Store(root);
    await save(store, '甲句', ['甲新']);
    put(A, CODE_A);
    expect((await look(store)).changes).toEqual([]);
  });

  it('只写到一半、语法有错的文件：不写它，写完以后接着能改', async () => {
    const store = new Store(root);
    const seen = (await store.state()).entries.find((e) => e.parts[0] === '甲句')!;
    put(A, CODE_A.slice(0, 80));
    await expect(store.save(seen.id, seen.rev, seen.parts, ['甲新'])).rejects.toThrow(Conflict);
    expect(read(A)).toBe(CODE_A.slice(0, 80));
    put(A, CODE_A);
    await store.save(seen.id, seen.rev, seen.parts, ['甲新']);
    expect(read(A)).toContain('甲新');
  });
});

describe('重新启动', () => {
  it('上次的改动还在，还能撤销', async () => {
    const first = new Store(root);
    await save(first, '共 ', [v(1), '，一共 ', v(0), ' 条']);
    const second = new Store(root);
    expect(await look(second)).toEqual(await look(first));
    await save(second, '有未读', ['没看完']);
    await second.undoAll();
    expect(read(A)).toBe(CODE_A);
  });

  it('停着的时候文件被别的东西改过：变成已并入', async () => {
    await save(new Store(root), '甲句', ['甲新']);
    put(A, `${read(A)}// 尾\n`);
    expect((await look(new Store(root))).changes).toEqual(['甲句 → 甲新（已并入）']);
  });

  it('已并入的还在，撤得掉；说不准的还是不撤', async () => {
    const first = new Store(root);
    await save(first, '甲句', ['甲新']);
    await save(first, '乙句', ['都读了']);
    const theirs = `${read(A).replace("'都读了', ", '')}// 尾\n`;
    put(A, theirs);
    const before = await look(first);
    expect(before.changes).toEqual(['甲句 → 甲新（已并入）', '乙句 → 都读了（已并入）（没有位）']);
    const second = new Store(root);
    expect(await look(second)).toEqual(before);
    expect(await second.undoAll()).toHaveLength(1);
    expect(read(A)).toBe(theirs.replace('甲新', '甲句'));
  });

  it('源文件坏着的时候启动过一次：后来恢复成什么样，就照什么样算', async () => {
    await save(new Store(root), '甲句', ['甲新']);
    const mine = read(A);
    const broken = mine.slice(0, 80);
    put(A, broken);
    const store = new Store(root);
    await store.state();
    expect(read(A)).toBe(broken);
    put(A, mine);
    expect((await look(store)).changes).toEqual(['甲句 → 甲新']);
    expect((await look(new Store(root))).changes).toEqual(['甲句 → 甲新']);
    put(A, broken);
    new Store(root);
    put(A, `${CODE_A}`);
    expect((await look(new Store(root))).changes).toEqual([]);
  });

  it('已经提交了的去掉记录，没提交的文件留着', async () => {
    const store = new Store(root);
    await save(store, '甲句', ['甲新']);
    commit();
    await save(store, '组件库', ['库的字']);
    expect((await look(new Store(root))).changes).toEqual(['组件库的字 → 库的字']);
  });

  it('停着的时候又被改过、一起提交了的，也去掉', async () => {
    await save(new Store(root), '甲句', ['甲新']);
    put(A, `${read(A).replace('甲新', '甲又改')}// 尾\n`);
    commit();
    expect((await look(new Store(root))).changes).toEqual([]);
  });
});

describe('改动记录坏了', () => {
  const DIR = '.handoff/copy-editor';
  const LOG = `${DIR}/changes.json`;
  /** 改坏记录里的一处 */
  const broken: [string, (log: string) => string][] = [
    ['空的', () => ''],
    ['半截的', (log) => log.slice(0, log.length / 2)],
    ['不是 JSON', () => '改动记录'],
    ['缺字段', (log) => log.replace(/"hash": "\w+"/, '"x": 1')],
    ['别的版本', (log) => log.replace('"version": 1', '"version": 2')],
    ['底稿有语法错误', (log) => log.replace('export const list = [', 'export const list = [(')],
    ['底稿里没有那一处', (log) => log.replace('"n": 0', '"n": 99')],
    ['变量对不上', (log) => log.replace('"甲新"', '"甲新", { "v": 0 }')],
  ];
  it.each(broken)('%s：另存一份，照常启动，源文件不动', async (_, spoil) => {
    await save(new Store(root), '甲句', ['甲新']);
    const mine = read(A);
    const bad = spoil(read(LOG));
    expect(bad).not.toBe(read(LOG));
    put(LOG, bad);

    const store = new Store(root);
    expect(store.setAside).toMatch(/^changes-\d{4}(-\d\d){5}\.json$/);
    expect(read(`${DIR}/${store.setAside}`)).toBe(bad);
    expect(read(A)).toBe(mine);
    expect((await look(store)).changes).toEqual([]);

    await save(store, '乙句', ['乙新']);
    const again = new Store(root);
    expect(again.setAside).toBeUndefined();
    expect((await look(again)).changes).toEqual(['乙句 → 乙新']);
    expect(readdirSync(join(root, DIR)).sort()).toEqual([store.setAside, 'changes.json'].sort());
  });

  it('没有记录、记录是好的：不另存', async () => {
    expect(new Store(root).setAside).toBeUndefined();
    await save(new Store(root), '甲句', ['甲新']);
    expect(new Store(root).setAside).toBeUndefined();
  });
});
