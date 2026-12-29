import { describe, expect, it } from 'vitest';
import type { SettingItem } from '../../server/types';
import { credIsSet, credValues, fileNote, isCredDraft, pruneCredDrafts } from './creds-rules';

/* 一个服务的凭据的规则：哪几项算草稿、应用和测试各送什么、核心服务回 400 时原因落在哪一项、测试结果和出错的字 */

const owner = { plugin: 'p', service: 's', role: 'credential' } as const;
const text = (name: string, value: string | undefined): SettingItem =>
  ({
    name,
    group: 'tools',
    kind: 'text',
    source: 'env',
    required: false,
    title: name,
    owner,
    ...(value !== undefined ? { value } : {}),
  }) as SettingItem;
const secret = (
  name: string,
  set: boolean,
  over: Partial<{ source: 'env' | 'file' | 'default'; file: { env: string; set: boolean } }> = {},
): SettingItem =>
  ({
    name,
    group: 'tools',
    kind: 'secret',
    source: 'default',
    required: false,
    title: name,
    owner,
    set,
    ...over,
  }) as SettingItem;

const host = text('HOST', 'h.example.invalid');
const empty = text('EMPTY', '');
const pk = secret('PK', true);
const pkNone = secret('PK2', false);
const items = [host, empty, pk, pkNone];

describe('密钥有没有设置', () => {
  it('自己有值就是已设置', () => {
    expect(credIsSet(secret('K', true))).toBe(true);
    expect(credIsSet(secret('K', false))).toBe(false);
  });

  it('自己没有值、指向文件的环境变量设了：算已设置，旁边写由哪个变量指向的文件提供', () => {
    const k = secret('K', false, { file: { env: 'K_FILE', set: true } });
    expect(credIsSet(k)).toBe(true);
    expect(fileNote(k)).toBe('由 K_FILE 指向的文件提供');
  });
});

describe('哪几项算草稿', () => {
  it('不是密钥的：整理（去掉首尾空白）以后和存着的不一样才算；没有草稿的键不算', () => {
    expect(isCredDraft(host, undefined)).toBe(false);
    expect(isCredDraft(host, '  h.example.invalid ')).toBe(false);
    expect(isCredDraft(host, 'other.example.invalid')).toBe(true);
  });

  it('密钥：开了输入的地方、还没粘贴不算；粘贴了新值算；清除只在已设置时算', () => {
    expect(isCredDraft(pk, '')).toBe(false);
    expect(isCredDraft(pk, '  ')).toBe(false);
    expect(isCredDraft(pk, 'new-key')).toBe(true);
    expect(isCredDraft(pk, null)).toBe(true);
    expect(isCredDraft(pkNone, null)).toBe(false);
  });
});

describe('应用、测试送什么', () => {
  it('文字整理后送，密钥送粘贴的值（去掉首尾空白），清除送空字符串；没有草稿的项不送', () => {
    expect(
      credValues(items, { HOST: ' new.example.invalid ', PK: null, PK2: '  secret  ', EMPTY: '' }),
    ).toEqual({ HOST: 'new.example.invalid', PK: '', PK2: 'secret' });
    expect(credValues(items, {})).toEqual({});
  });
});

describe('草稿和存着的值一样了就去掉', () => {
  it('别处把这一项改成了和草稿一样的值：键去掉；不一样的留着', () => {
    const next = pruneCredDrafts(items, { HOST: 'h.example.invalid', EMPTY: 'x' }, null);
    expect(next).toEqual({ EMPTY: 'x' });
  });
});
