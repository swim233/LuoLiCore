import { describe, expect, it } from 'vitest';
import type { SettingItem, SettingValue } from '../../server/types';
import { changedRows } from './changed-rules';
import type { GroupMeta } from './changed-rules';

/* 「在面板中修改过的项」：当前的值和「恢复为」怎么写，密钥不显示值 */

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

describe('changedRows', () => {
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

  it('密钥：当前写已替换（设置文件里是空的写已清除），恢复为写 .env 中的值，环境变量里也没有写未设置，不带任何值', () => {
    const replaced = { KEY: secret('KEY', true, 'file', { source: 'env', set: true }) };
    const cleared = { KEY: secret('KEY', false, 'file', { source: 'env', set: true }) };
    const bare = { KEY: secret('KEY', true, 'file', { source: 'default', set: false }) };
    const row = (items: Record<string, SettingItem>) => changedRows(layout, items, [], names)[0];
    expect(row(replaced)).toMatchObject({ now: '已替换', to: '.env 中的值', secret: true });
    expect(row(cleared)).toMatchObject({ now: '已清除', to: '.env 中的值' });
    expect(row(bare)).toMatchObject({ now: '已替换', to: '未设置' });
  });
});
