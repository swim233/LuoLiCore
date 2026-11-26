import { describe, expect, it } from 'vitest';
import type { PromptItem, SettingItem, SettingValue } from '../../server/types';
import {
  changedRows,
  promptKey,
  restoreProblemText,
  showValue,
  valueBefore,
} from './changed-rules';
import type { GroupMeta } from './changed-rules';

/* 「在面板中修改过的项」的纯逻辑：列哪些项、值怎么写、「恢复为」怎么写、行的先后、密钥不显示值 */

const base = { group: 'reply', required: false } as const;
const item = (
  name: string,
  kind: 'text' | 'int' | 'switch' | 'ids' | 'words' | 'url',
  value: SettingValue | undefined,
  source: SettingItem['source'],
  fallback?: { source: 'env' | 'default'; value?: SettingValue },
) => ({ ...base, name, kind, value, source, ...(fallback ? { fallback } : {}) }) as SettingItem;
const secret = (
  name: string,
  set: boolean,
  source: SettingItem['source'],
  fallback?: { source: 'env' | 'default'; set: boolean },
) =>
  ({
    ...base,
    name,
    kind: 'secret',
    set,
    source,
    ...(fallback ? { fallback } : {}),
  }) as SettingItem;
const prompt = (id: string, modified: boolean, restorable = true) =>
  ({
    id,
    file: `prompts/${id}.md`,
    text: 'x',
    variables: { required: [], optional: [] },
    modified,
    restorable,
  }) as PromptItem;

const layout: GroupMeta[] = [
  { id: 'general', name: '通用', fields: [{ name: 'NAME', label: '助手名称' }] },
  {
    id: 'model',
    name: '模型',
    fields: [
      { name: 'KEY', label: 'API key' },
      { name: 'MODEL', label: '模型' },
    ],
  },
  { id: 'prompts', name: '提示词', fields: [], prompts: true },
  {
    id: 'reply',
    name: '回复',
    fields: [
      { name: 'STEPS', label: '最多步数', unit: '步' },
      { name: 'RICH', label: '富文本' },
    ],
  },
  { id: 'telegram', name: 'Telegram', fields: [{ name: 'CHATS', label: '允许的群' }] },
];
const names = (id: string) => `名称:${id}`;

describe('showValue', () => {
  it('数字带单位、开关写开关、列表用顿号、空的写空', () => {
    expect(showValue(80, '步')).toBe('80 步');
    expect(showValue(3)).toBe('3');
    expect(showValue(true)).toBe('开');
    expect(showValue(false)).toBe('关');
    expect(showValue(['a', 'b'])).toBe('a、b');
    expect(showValue([])).toBe('空');
    expect(showValue('')).toBe('空');
    expect(showValue(undefined)).toBe('空');
    expect(showValue('星河')).toBe('星河');
  });
});

describe('changedRows', () => {
  it('只列来历是设置文件的；次序照分组的先后、组里照界面上的先后；提示词排在它那一组的位置', () => {
    const items = Object.fromEntries(
      [
        item('STEPS', 'int', 80, 'file', { source: 'default', value: 50 }),
        item('RICH', 'switch', false, 'file', { source: 'env', value: true }),
        item('NAME', 'text', '星河', 'env'),
        item('MODEL', 'text', 'm2', 'file', { source: 'env', value: 'm1' }),
        item('CHATS', 'ids', ['1', '2'], 'file', { source: 'default', value: [] }),
      ].map((i) => [i.name, i]),
    );
    const rows = changedRows(layout, items, [prompt('a', true), prompt('b', false)], names);
    expect(rows.map((r) => [r.group, r.label])).toEqual([
      ['模型', '模型'],
      ['提示词', '名称:a'],
      ['回复', '最多步数'],
      ['回复', '富文本'],
      ['Telegram', '允许的群'],
    ]);
  });

  it('当前的值和恢复为：数字带单位、开关、列表、默认和 .env 的来历', () => {
    const items = Object.fromEntries(
      [
        item('STEPS', 'int', 80, 'file', { source: 'default', value: 50 }),
        item('RICH', 'switch', false, 'file', { source: 'env', value: true }),
        item('CHATS', 'ids', ['1', '2'], 'file', { source: 'default', value: [] }),
      ].map((i) => [i.name, i]),
    );
    const rows = changedRows(layout, items, [], names);
    expect(rows.map((r) => [r.now, r.to])).toEqual([
      ['80 步', '50 步（默认）'],
      ['关', '开（.env）'],
      ['1、2', '空（默认）'],
    ]);
  });

  it('恢复为没有值（必填的项，环境变量也没设）写未设置', () => {
    const items = { MODEL: item('MODEL', 'text', 'm2', 'file', { source: 'env' }) };
    expect(changedRows(layout, items, [], names)[0].to).toBe('未设置');
    // 接口没给 fallback 时也一样
    const none = { MODEL: item('MODEL', 'text', 'm2', 'file') };
    expect(changedRows(layout, none, [], names)[0].to).toBe('未设置');
  });

  it('密钥：当前写已替换（设置文件里是空的写已清除），恢复为写 .env 中的值，环境变量里也没有写未设置，不带任何值', () => {
    const replaced = { KEY: secret('KEY', true, 'file', { source: 'env', set: true }) };
    const cleared = { KEY: secret('KEY', false, 'file', { source: 'env', set: true }) };
    const bare = { KEY: secret('KEY', true, 'file', { source: 'default', set: false }) };
    const row = (items: Record<string, SettingItem>) => changedRows(layout, items, [], names)[0];
    expect(row(replaced)).toMatchObject({ now: '已替换', to: '.env 中的值', secret: true });
    expect(row(cleared)).toMatchObject({ now: '已清除', to: '.env 中的值' });
    expect(row(bare)).toMatchObject({ now: '已替换', to: '未设置' });
  });

  it('提示词：改过、能恢复的才列，当前写已修改，恢复为默认内容；人设（不能恢复）不列', () => {
    const rows = changedRows(
      layout,
      {},
      [prompt('persona', true, false), prompt('a', true), prompt('b', false), prompt('c', true)],
      names,
    );
    expect(rows.map((r) => [r.key, r.kind, r.id, r.now, r.to])).toEqual([
      [promptKey('a'), 'prompt', 'a', '已修改', '默认内容'],
      [promptKey('c'), 'prompt', 'c', '已修改', '默认内容'],
    ]);
  });

  it('提示词还没读到时只有设置的项；一项都没有时是空的', () => {
    const items = { STEPS: item('STEPS', 'int', 80, 'file', { source: 'default', value: 50 }) };
    expect(changedRows(layout, items, [], names)).toHaveLength(1);
    expect(changedRows(layout, {}, [], names)).toEqual([]);
  });
});

describe('valueBefore', () => {
  it('撤销存回去的值：数组复制一份，密钥、没有值的没有', () => {
    const list = item('CHATS', 'ids', ['1'], 'file');
    const before = valueBefore(list);
    expect(before).toEqual(['1']);
    expect(before).not.toBe((list as { value: string[] }).value);
    expect(valueBefore(item('STEPS', 'int', 80, 'file'))).toBe(80);
    expect(valueBefore(item('RICH', 'switch', false, 'file'))).toBe(false);
    expect(valueBefore(secret('KEY', true, 'file'))).toBeUndefined();
    expect(valueBefore(undefined)).toBeUndefined();
  });
});

describe('restoreProblemText', () => {
  it('核心服务没收：未恢复 + 它说的那一句', () => {
    expect(restoreProblemText({ code: 'rejected', detail: '须填写' })).toBe('未恢复：须填写');
  });
  it('没响应（以及没带原因的）：未恢复：核心服务未响应', () => {
    expect(restoreProblemText({ code: 'failed' })).toBe('未恢复：核心服务未响应');
    expect(restoreProblemText({ code: 'rejected' })).toBe('未恢复：核心服务未响应');
  });
});
