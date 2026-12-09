import { describe, expect, it } from 'vitest';
import type { SettingItem, SettingProblemItem } from '../../server/types';
import {
  credDrafted,
  credIsSet,
  credProblemText,
  credRejections,
  credValues,
  fileNote,
  footText,
  isCredDraft,
  probeBad,
  probeNote,
  probeSeconds,
  pruneCredDrafts,
  quotaNote,
} from './creds-rules';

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

  it('环境变量没设：未设置，没有这句小字', () => {
    const k = secret('K', false, { file: { env: 'K_FILE', set: false } });
    expect(credIsSet(k)).toBe(false);
    expect(fileNote(k)).toBeUndefined();
  });

  it('设置文件里写成了空字符串（来历是设置文件）：算未设置，不读文件，也没有这句小字', () => {
    const k = secret('K', false, { source: 'file', file: { env: 'K_FILE', set: true } });
    expect(credIsSet(k)).toBe(false);
    expect(fileNote(k)).toBeUndefined();
  });

  it('自己有值时不写由文件提供', () => {
    expect(fileNote(secret('K', true, { file: { env: 'K_FILE', set: true } }))).toBeUndefined();
  });

  it('不是密钥的：值不是空白就是设了', () => {
    expect(credIsSet(host)).toBe(true);
    expect(credIsSet(empty)).toBe(false);
    expect(credIsSet(text('X', undefined))).toBe(false);
  });
});

describe('哪几项算草稿', () => {
  it('不是密钥的：整理（去掉首尾空白）以后和存着的不一样才算；没有草稿的键不算', () => {
    expect(isCredDraft(host, undefined)).toBe(false);
    expect(isCredDraft(host, '  h.example.invalid ')).toBe(false);
    expect(isCredDraft(host, 'other.example.invalid')).toBe(true);
  });

  it('清空也是草稿（应用后是未设置）；本来就空的、改成空白不算', () => {
    expect(isCredDraft(host, '')).toBe(true);
    expect(isCredDraft(empty, '   ')).toBe(false);
  });

  it('密钥：开了输入的地方、还没粘贴不算；粘贴了新值算；清除只在已设置时算', () => {
    expect(isCredDraft(pk, '')).toBe(false);
    expect(isCredDraft(pk, '  ')).toBe(false);
    expect(isCredDraft(pk, 'new-key')).toBe(true);
    expect(isCredDraft(pk, null)).toBe(true);
    expect(isCredDraft(pkNone, null)).toBe(false);
  });

  it('由文件给出的密钥也能清除（写成空字符串，应用后算未设置）', () => {
    const k = secret('K', false, { file: { env: 'K_FILE', set: true } });
    expect(isCredDraft(k, null)).toBe(true);
  });

  it('算草稿的那几项照 items 的次序；有没有草稿', () => {
    const drafts = { PK: 'x', HOST: 'y', PK2: '' };
    expect(credDrafted(items, drafts)).toEqual(['HOST', 'PK']);
    expect(credDrafted(items, { PK2: '' })).toEqual([]);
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

  it('正在输入的那一项不去；密钥的键（输入的地方开着、要清除）不去', () => {
    expect(pruneCredDrafts(items, { HOST: 'h.example.invalid' }, 'HOST')).toEqual({
      HOST: 'h.example.invalid',
    });
    const drafts = { PK: '', PK2: null };
    expect(pruneCredDrafts(items, drafts, null)).toBe(drafts);
  });

  it('不认识的项（接口不再给）留着，没有变化时原样返回同一个对象', () => {
    const drafts = { GONE: 'x', HOST: 'y' };
    expect(pruneCredDrafts(items, drafts, null)).toBe(drafts);
  });
});

describe('核心服务回 400 时原因落在哪一项', () => {
  const problems: SettingProblemItem[] = [
    { name: 'HOST', code: 'config', text: '主机名的写法不对' },
    { name: 'PK', code: 'type', text: '值的类型有误' },
    { name: 'OTHER', code: 'type', text: '别的项' },
    { name: 'PK2', code: 'required', text: '须填写' },
  ];

  it('只看属于这个目标的项；config 写服务给的那句，required 是必填，别的是没接受', () => {
    expect(credRejections(['HOST', 'PK', 'PK2', 'EMPTY'], problems)).toEqual({
      HOST: { code: 'config', text: '主机名的写法不对' },
      PK: { code: 'rejected', text: '值的类型有误' },
      PK2: { code: 'required' },
    });
  });

  it('没有 problems 时什么都没有', () => {
    expect(credRejections(['HOST'], undefined)).toEqual({});
  });

  it('红字的写法', () => {
    expect(credProblemText({ code: 'required' }, '私钥')).toBe('请填写私钥');
    expect(credProblemText({ code: 'config', text: '主机名的写法不对' }, '主机名')).toBe(
      '主机名的写法不对',
    );
    expect(credProblemText({ code: 'rejected', text: '值的类型有误' }, '主机名')).toBe(
      '核心服务未接受此值（值的类型有误）',
    );
    expect(credProblemText({ code: 'rejected' }, '主机名')).toBe('核心服务未接受此值');
  });

  it('认不出是哪一项的失败写在操作条上', () => {
    expect(footText({ kind: 'failed' })).toBe('未保存：核心服务未响应');
    expect(footText({ kind: 'rejected', text: '正在退出' })).toBe('未保存：正在退出');
  });
});

describe('测试的结果', () => {
  it('用时：毫秒换成秒，保留一位小数', () => {
    expect(probeSeconds(412)).toBe('0.4');
    expect(probeSeconds(1250)).toBe('1.3');
    expect(probeSeconds(-5)).toBe('0.0');
  });

  it('各种结果的字', () => {
    expect(probeNote({ phase: 'idle' })).toBeNull();
    expect(probeNote({ phase: 'busy' })).toBe('正在请求…');
    expect(probeNote({ phase: 'ok', seconds: '0.4' })).toBe('连接成功 · 0.4 秒');
    expect(probeNote({ phase: 'fail', error: '请求失败（401）' })).toBe(
      '连接失败：请求失败（401）',
    );
    expect(probeNote({ phase: 'invalid', n: 2 })).toBe('未测试：2 项有误');
  });

  it('不通、没收带红色', () => {
    expect(probeBad({ phase: 'fail', error: 'x' })).toBe(true);
    expect(probeBad({ phase: 'invalid', n: 1 })).toBe(true);
    expect(probeBad({ phase: 'ok', seconds: '1.0' })).toBe(false);
    expect(probeBad({ phase: 'busy' })).toBe(false);
  });

  it('测试将计入每日上限的那句小字', () => {
    expect(quotaNote('今日搜索')).toBe('测试将计入今日搜索');
  });
});
