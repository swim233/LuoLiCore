import { beforeEach, describe, expect, it } from 'vitest';
import type { PromptItem, SettingItem } from '../../server/types';
import { ApiError } from './api';
import { changedRows, promptKey } from './changed-rules';
import type { ChangedRow } from './changed-rules';
import { link } from './link';
import { prompts } from './prompts';
import { clearRestoreErrors, restoreRow, restoring } from './restore';
import { settings } from './settings';
import { bindApi } from './sync';
import { fakeApi, resetSettings, tick } from './test-kit';

/* 恢复：设置的项送 null、提示词调恢复接口；请求期间这一行不能再点；成功后返回「撤销」（密钥没有）；
   没成功时原因留在这一行；连不上时不发。接口换成假的，结果由测试里的 deferred 控制 */

const fake = fakeApi();
const { saves, promptRestores: restores, promptSaves: puts } = fake;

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

beforeEach(() => {
  clearRestoreErrors();
  fake.clear();
  bindApi(fake.api);
  link.set({ phase: 'ready' });
  resetSettings([steps(80), list(['1', '2']), key]);
  prompts.set({ load: 'ready', items: [prompt('改过的', true)], drafts: {}, errors: {} });
  restoring.set({ busy: {}, errors: {} });
});

describe('恢复一项设置', () => {
  it('送 null，请求期间这一行是 busy 且不能再点；成功后存着的值回到恢复以后的样子，表里没有这一行，返回撤销', async () => {
    const out = restoreRow(rowOf('STEPS'));
    await tick();
    expect(saves).toHaveLength(1);
    expect(saves[0].values).toEqual({ STEPS: null });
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
    expect(saves[1].values).toEqual({ CHATS: ['1', '2'] });
    saves[1].ok([list(['1', '2'])]);
    expect(await back).toBe(true);
    expect(settings.get().items['CHATS']).toMatchObject({ source: 'file', value: ['1', '2'] });
    expect(settings.get().flash).toEqual({});
  });

  it('密钥：恢复送 null，没有撤销', async () => {
    const out = restoreRow(rowOf('KEY'));
    await tick();
    expect(saves[0].values).toEqual({ KEY: null });
    saves[0].ok([{ ...key, source: 'env', fallback: undefined } as SettingItem]);
    const res = await out;
    expect(res).toEqual({ ok: true, undo: undefined });
  });
});

describe('恢复一份提示词', () => {
  it('调恢复接口；成功后换成新的样子，撤销存回原来的内容', async () => {
    prompts.set({ drafts: { cleared: '我的草稿' } });
    const out = restoreRow(rowOf(promptKey('cleared')));
    await tick();
    expect(restores[0].id).toBe('cleared');
    restores[0].ok(prompt('默认', false));
    const res = await out;
    expect(prompts.get().items[0]).toMatchObject({ text: '默认', modified: false });
    // 草稿不动
    expect(prompts.get().drafts['cleared']).toBe('我的草稿');
    if (!res || !res.ok || !res.undo) throw new Error('应该有撤销');
    const back = res.undo();
    await tick();
    expect(puts[0]).toMatchObject({ id: 'cleared', text: '改过的' });
    puts[0].ok(prompt('改过的', true));
    expect(await back).toBe(true);
    expect(prompts.get().items[0]).toMatchObject({ text: '改过的', modified: true });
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
