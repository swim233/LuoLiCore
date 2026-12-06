import { beforeEach, describe, expect, it } from 'vitest';
import type { PromptItem, SettingItem, SettingValue } from '../../server/types';
import { ApiError } from './api';
import { changedRows, promptKey } from './changed-rules';
import type { ChangedRow } from './changed-rules';
import { link } from './link';
import { prompts } from './prompts';
import { clearRestoreError, clearRestoreErrors, restoreRow, restoring } from './restore';
import { settings } from './settings';
import { setSource } from './source';
import type { DataSource } from './source';

/* 恢复：设置的项送 null、提示词调恢复接口；请求期间这一行不能再点；成功后返回「撤销」（密钥没有）；
   没成功时原因留在这一行；连不上时不发。数据源换成假的，结果由测试里的 deferred 控制 */

interface Call<T> {
  args: unknown[];
  ok(v: T): void;
  fail(e: unknown): void;
}
let saves: Call<SettingItem[]>[] = [];
let restores: Call<PromptItem>[] = [];
let puts: Call<PromptItem>[] = [];
const source = {
  kind: 'mock',
  saveSettings: (values: Record<string, SettingValue | null>) =>
    new Promise<SettingItem[]>((ok, fail) => saves.push({ args: [values], ok, fail })),
  restorePrompt: (id: string) =>
    new Promise<PromptItem>((ok, fail) => restores.push({ args: [id], ok, fail })),
  savePrompt: (id: string, text: string) =>
    new Promise<PromptItem>((ok, fail) => puts.push({ args: [id, text], ok, fail })),
} as unknown as DataSource;

const steps = (value: number, source: SettingItem['source'] = 'file') =>
  ({
    name: 'STEPS',
    group: 'reply',
    kind: 'int',
    source,
    required: false,
    value,
    ...(source === 'file' ? { fallback: { source: 'default', value: 50 } } : {}),
  }) as SettingItem;
const list = (value: string[]) =>
  ({
    name: 'CHATS',
    group: 'telegram',
    kind: 'ids',
    source: 'file',
    required: false,
    value,
    fallback: { source: 'env', value: [] },
  }) as SettingItem;
const key = {
  name: 'KEY',
  group: 'model',
  kind: 'secret',
  source: 'file',
  required: false,
  set: true,
  fallback: { source: 'env', set: true },
} as SettingItem;
const prompt = (text: string, modified: boolean) =>
  ({
    id: 'cleared',
    file: 'prompts/cleared.md',
    text,
    variables: { required: [], optional: [] },
    modified,
    restorable: true,
  }) as PromptItem;

const rowOf = (name: string): ChangedRow => {
  const layout = [
    {
      id: 'x',
      name: '分组',
      fields: [
        { name: 'STEPS', label: '最多步数' },
        { name: 'CHATS', label: '允许的群' },
        { name: 'KEY', label: 'API key' },
      ],
    },
    { id: 'prompts', name: '提示词', fields: [], prompts: true },
  ];
  const r = changedRows(
    layout,
    settings.get().items,
    prompts.get().items,
    () => '清空后的说明',
  ).find((x) => x.key === name);
  if (!r) throw new Error('没有这一行：' + name);
  return r;
};
const tick = () => new Promise<void>((res) => setTimeout(res, 0));

beforeEach(() => {
  clearRestoreErrors();
  saves = [];
  restores = [];
  puts = [];
  setSource(source);
  link.set({ phase: 'ready' });
  settings.set({
    load: 'ready',
    items: { STEPS: steps(80), CHATS: list(['1', '2']), KEY: key },
    pending: {},
    errors: {},
    busy: {},
    flash: {},
  });
  prompts.set({ load: 'ready', items: [prompt('改过的', true)], drafts: {}, errors: {} });
  restoring.set({ busy: {}, errors: {} });
});

describe('恢复一项设置', () => {
  it('送 null，请求期间这一行是 busy 且不能再点；成功后存着的值回到恢复以后的样子，表里没有这一行，返回撤销', async () => {
    const out = restoreRow(rowOf('STEPS'));
    await tick();
    expect(saves).toHaveLength(1);
    expect(saves[0].args).toEqual([{ STEPS: null }]);
    expect(restoring.get().busy['STEPS']).toBe(true);
    // 正在恢复时再点：不再发
    expect(await restoreRow(rowOf('STEPS'))).toBeUndefined();
    expect(saves).toHaveLength(1);
    saves[0].ok([steps(50, 'default')]);
    const res = await out;
    expect(res?.ok).toBe(true);
    expect(restoring.get().busy).toEqual({});
    expect(settings.get().items['STEPS']).toMatchObject({ value: 50, source: 'default' });
    expect(
      changedRows(
        [{ id: 'x', name: 'x', fields: [{ name: 'STEPS', label: 's' }] }],
        settings.get().items,
        [],
        () => '',
      ),
    ).toEqual([]);
  });

  it('撤销：把恢复之前的值存回去（不出行上的已保存），来历回到设置文件', async () => {
    const out = restoreRow(rowOf('CHATS'));
    await tick();
    saves[0].ok([{ ...list([]), source: 'env', fallback: undefined } as SettingItem]);
    const res = await out;
    if (!res || !res.ok || !res.undo) throw new Error('应该有撤销');
    const back = res.undo();
    await tick();
    expect(saves[1].args).toEqual([{ CHATS: ['1', '2'] }]);
    saves[1].ok([list(['1', '2'])]);
    expect(await back).toBe(true);
    expect(settings.get().items['CHATS']).toMatchObject({ source: 'file', value: ['1', '2'] });
    expect(settings.get().flash).toEqual({});
  });

  it('密钥：恢复送 null，没有撤销', async () => {
    const out = restoreRow(rowOf('KEY'));
    await tick();
    expect(saves[0].args).toEqual([{ KEY: null }]);
    saves[0].ok([{ ...key, source: 'env', fallback: undefined } as SettingItem]);
    const res = await out;
    expect(res).toEqual({ ok: true, undo: undefined });
  });

  it('核心服务没收（400）、没响应：原因留在这一行，钮恢复能点，存着的值不变', async () => {
    const first = restoreRow(rowOf('STEPS'));
    await tick();
    saves[0].fail(
      new ApiError('有项不合规', 400, [{ name: 'STEPS', code: 'type', text: '值的类型有误' }]),
    );
    expect(await first).toEqual({ ok: false });
    expect(restoring.get().errors['STEPS']).toEqual({ code: 'rejected', detail: '值的类型有误' });
    expect(restoring.get().busy).toEqual({});
    expect(settings.get().items['STEPS']).toMatchObject({ value: 80, source: 'file' });
    // 再点一次：原因先去掉，没响应
    const second = restoreRow(rowOf('STEPS'));
    await tick();
    expect(restoring.get().errors).toEqual({});
    saves[1].fail(new ApiError('与核心服务的连接中断', 0));
    await second;
    expect(restoring.get().errors['STEPS']).toEqual({ code: 'failed' });
  });

  it('插件的项：照样送 null；恢复以后这个服务的凭据检查不过（config，原因记在服务的另一项上）：红字写服务给的那句', async () => {
    const host = {
      name: 'HOST',
      group: 'tools',
      kind: 'text',
      source: 'file',
      required: false,
      title: '主机名',
      value: 'a.example.invalid',
      owner: { plugin: 'p', service: 's', role: 'credential' },
      fallback: { source: 'env', value: 'bad host' },
    } as SettingItem;
    settings.set((st) => ({ items: { ...st.items, HOST: host } }));
    const row = changedRows(
      [{ id: 'tools', name: '工具与服务', fields: [], plugins: true }],
      settings.get().items,
      [],
      () => '',
      {
        services: [
          {
            name: 's',
            title: '某服务',
            summary: '',
            plugin: 'p',
            enabled: true,
            testable: false,
            installed: true,
            endpoints: 0,
            minIntervalSeconds: 60,
            env: [],
          },
        ],
        tools: [],
        toolGroups: [],
      },
    ).find((r) => r.key === 'HOST')!;
    expect(row).toMatchObject({ group: '某服务', label: '主机名', to: 'bad host（.env）' });
    const out = restoreRow(row);
    await tick();
    expect(saves[0].args).toEqual([{ HOST: null }]);
    saves[0].fail(
      new ApiError('有项不合规', 400, [
        { name: 'S_ENDPOINT', code: 'config', text: '主机名的写法不对' },
      ]),
    );
    expect(await out).toEqual({ ok: false });
    expect(restoring.get().errors['HOST']).toEqual({
      code: 'rejected',
      detail: '主机名的写法不对',
    });
  });

  it('连不上核心服务时不发', async () => {
    link.set({ phase: 'down' });
    expect(await restoreRow(rowOf('STEPS'))).toBeUndefined();
    expect(saves).toHaveLength(0);
  });

  it('恢复的这一项还有没存进去的修改、刚存好的「已保存」：一并去掉', async () => {
    settings.set({
      pending: { STEPS: 99 },
      errors: { STEPS: { code: 'failed' } },
      flash: { STEPS: { n: 1, undo: 50 } },
    });
    const out = restoreRow(rowOf('STEPS'));
    await tick();
    saves[0].ok([steps(50, 'default')]);
    await out;
    expect(settings.get().pending).toEqual({});
    expect(settings.get().errors).toEqual({});
    expect(settings.get().flash).toEqual({});
  });
});

describe('没恢复成的红字：能消掉', () => {
  const failOnce = async (name: string, status = 400) => {
    const out = restoreRow(rowOf(name));
    await tick();
    const call = name.startsWith('prompt:') ? restores.at(-1)! : saves.at(-1)!;
    call.fail(
      status === 400 && !name.startsWith('prompt:')
        ? new ApiError('有项不合规', 400, [{ name, code: 'type', text: '值的类型有误' }])
        : new ApiError('与核心服务的连接中断', 0),
    );
    await out;
  };

  it('离开「运行信息」（clearRestoreErrors）时全部清掉，设置的和提示词的都清', async () => {
    await failOnce('STEPS');
    await failOnce(promptKey('cleared'), 0);
    expect(Object.keys(restoring.get().errors).sort()).toEqual(['STEPS', promptKey('cleared')]);
    clearRestoreErrors();
    expect(restoring.get().errors).toEqual({});
  });

  it('右栏关掉（clearRestoreError）时只清这一行的红字', async () => {
    await failOnce('STEPS');
    await failOnce(promptKey('cleared'), 0);
    clearRestoreError('STEPS');
    expect(Object.keys(restoring.get().errors)).toEqual([promptKey('cleared')]);
    clearRestoreError('STEPS');
    expect(Object.keys(restoring.get().errors)).toEqual([promptKey('cleared')]);
  });

  it('这一项存着的值变了（别处改了、来历变了）：红字清掉；别的项变了不动', async () => {
    await failOnce('STEPS');
    await failOnce(promptKey('cleared'), 0);
    // 别的项变了：两条都在
    settings.set((s) => ({ items: { ...s.items, CHATS: list(['1']) } }));
    expect(Object.keys(restoring.get().errors)).toHaveLength(2);
    // STEPS 的值变了：只去掉它
    settings.set((s) => ({ items: { ...s.items, STEPS: steps(90) } }));
    expect(Object.keys(restoring.get().errors)).toEqual([promptKey('cleared')]);
    // 提示词的内容变了：去掉它
    prompts.set((s) => ({ items: s.items.map((p) => ({ ...p, text: '别处又改了' })) }));
    expect(restoring.get().errors).toEqual({});
  });

  it('这一项的来历变了（值没变）也算变了', async () => {
    await failOnce('STEPS');
    settings.set((s) => ({ items: { ...s.items, STEPS: steps(80, 'env') } }));
    expect(restoring.get().errors).toEqual({});
  });

  it('密钥：设没设变了才清', async () => {
    await failOnce('KEY');
    settings.set((s) => ({ items: { ...s.items, KEY: { ...key } as SettingItem } }));
    expect(Object.keys(restoring.get().errors)).toEqual(['KEY']);
    settings.set((s) => ({
      items: { ...s.items, KEY: { ...key, set: false, source: 'default' } as SettingItem },
    }));
    expect(restoring.get().errors).toEqual({});
  });

  it('再点一次又没成功：新的红字照常显示，之后同样会消', async () => {
    await failOnce('STEPS');
    await failOnce('STEPS', 0);
    expect(restoring.get().errors['STEPS']).toEqual({ code: 'failed' });
    clearRestoreErrors();
    expect(restoring.get().errors).toEqual({});
  });

  it('自己恢复成功以后（值变了）这一行的红字不在', async () => {
    await failOnce('STEPS');
    const out = restoreRow(rowOf('STEPS'));
    await tick();
    saves.at(-1)!.ok([steps(50, 'default')]);
    await out;
    expect(restoring.get().errors).toEqual({});
  });
});

describe('恢复一份提示词', () => {
  it('调恢复接口；成功后换成新的样子，撤销存回原来的内容', async () => {
    prompts.set({ drafts: { cleared: '我的草稿' } });
    const out = restoreRow(rowOf(promptKey('cleared')));
    await tick();
    expect(restores[0].args).toEqual(['cleared']);
    restores[0].ok(prompt('默认', false));
    const res = await out;
    expect(prompts.get().items[0]).toMatchObject({ text: '默认', modified: false });
    // 草稿不动
    expect(prompts.get().drafts['cleared']).toBe('我的草稿');
    if (!res || !res.ok || !res.undo) throw new Error('应该有撤销');
    const back = res.undo();
    await tick();
    expect(puts[0].args).toEqual(['cleared', '改过的']);
    puts[0].ok(prompt('改过的', true));
    expect(await back).toBe(true);
    expect(prompts.get().items[0]).toMatchObject({ text: '改过的', modified: true });
  });

  it('不能恢复（409）等：写核心服务说的那一句；没响应写没响应', async () => {
    const first = restoreRow(rowOf(promptKey('cleared')));
    await tick();
    restores[0].fail(new ApiError('这个提示词不能恢复默认内容', 409));
    await first;
    expect(restoring.get().errors[promptKey('cleared')]).toEqual({
      code: 'rejected',
      detail: '这个提示词不能恢复默认内容',
    });
    const second = restoreRow(rowOf(promptKey('cleared')));
    await tick();
    restores[1].fail(new ApiError('请求失败（HTTP 500）', 500));
    await second;
    expect(restoring.get().errors[promptKey('cleared')]).toEqual({ code: 'failed' });
  });

  it('撤销没存进去：返回 false，原因记在这一份上', async () => {
    const out = restoreRow(rowOf(promptKey('cleared')));
    await tick();
    restores[0].ok(prompt('默认', false));
    const res = await out;
    if (!res || !res.ok || !res.undo) throw new Error('应该有撤销');
    const back = res.undo();
    await tick();
    puts[0].fail(new ApiError('与核心服务的连接中断', 0));
    expect(await back).toBe(false);
    expect(prompts.get().errors['cleared']).toEqual({ kind: 'failed' });
  });
});
