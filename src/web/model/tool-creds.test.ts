import { beforeEach, describe, expect, it } from 'vitest';
import type {
  SettingItem,
  SettingValue,
  SettingsProbeRequest,
  SettingsProbeResponse,
} from '../../server/types';
import { ApiError } from './api';
import { link } from './link';
import { settings } from './settings';
import { setSource } from './source';
import type { DataSource } from './source';
import {
  clearToolCred,
  dropToolCred,
  probeTool,
  saveToolCred,
  setToolCred,
  startToolCred,
  toolCreds,
} from './tool-creds';

/* 一组工具的凭据（在线搜索的 API key）：保存、清除是马上送出，成败以后密码框和红字怎么样；测试测存着的，密码框里有字时测框里的。
   数据源换成假的，结果由测试里的 deferred 控制 */

const key: SettingItem = {
  name: 'K',
  group: 'tools',
  kind: 'secret',
  source: 'env',
  required: false,
  title: 'API key',
  owner: { plugin: 'p', role: 'credential' },
  set: true,
};

interface SaveCall {
  values: Record<string, SettingValue | null>;
  ok(items: SettingItem[]): void;
  fail(e: unknown): void;
}
interface ProbeCall {
  req: SettingsProbeRequest;
  ok(r: SettingsProbeResponse): void;
  fail(e: unknown): void;
}
let saves: SaveCall[] = [];
let probes: ProbeCall[] = [];
const source = {
  kind: 'mock',
  saveSettings: (values: Record<string, SettingValue | null>) =>
    new Promise<SettingItem[]>((ok, fail) => saves.push({ values, ok, fail })),
  probeSettings: (req: SettingsProbeRequest) =>
    new Promise<SettingsProbeResponse>((ok, fail) => probes.push({ req, ok, fail })),
  loadSettings: () => {},
} as unknown as DataSource;

const creds = [{ name: 'K', label: 'API key' }];

beforeEach(() => {
  saves = [];
  probes = [];
  setSource(source);
  link.set({ phase: 'ready' });
  settings.set({
    load: 'ready',
    loadError: '',
    items: { K: key },
    startup: [],
    tools: [],
    toolGroups: [],
    services: [],
    pending: {},
    errors: {},
    busy: {},
    flash: {},
  });
  toolCreds.set({ edits: {}, busy: {}, errors: {}, probe: {} });
});

describe('保存、清除', () => {
  it('保存：去掉首尾空白再送；成功后密码框关掉、存着的值换进来', async () => {
    startToolCred('K');
    setToolCred('K', 'web', '  new-key  ');
    const done = saveToolCred('K', 'API key', 'web');
    expect(toolCreds.get().busy).toEqual({ K: true });
    expect(saves[0].values).toEqual({ K: 'new-key' });
    saves[0].ok([{ ...key, set: true } as SettingItem]);
    expect(await done).toBe(true);
    expect(toolCreds.get().edits).toEqual({});
    expect(toolCreds.get().busy).toEqual({});
  });

  it('密码框里没有字：不送', async () => {
    startToolCred('K');
    setToolCred('K', 'web', '   ');
    expect(await saveToolCred('K', 'API key', 'web')).toBeUndefined();
    expect(saves).toHaveLength(0);
  });

  it('清除：送空字符串', async () => {
    const done = clearToolCred('K', 'API key', 'web');
    expect(saves[0].values).toEqual({ K: '' });
    saves[0].ok([{ ...key, set: false } as SettingItem]);
    expect(await done).toBe(true);
    expect((settings.get().items.K as { set: boolean }).set).toBe(false);
  });

  it('没存进去：这一项下面写原因，密码框里的字留着', async () => {
    startToolCred('K');
    setToolCred('K', 'web', 'new-key');
    const done = saveToolCred('K', 'API key', 'web');
    saves[0].fail(new ApiError('请求失败（HTTP 500）', 500));
    expect(await done).toBe(false);
    expect(toolCreds.get().errors.K).toBe('未保存：核心服务未响应');
    expect(toolCreds.get().edits.K).toBe('new-key');
    // 再输入，红字清掉
    setToolCred('K', 'web', 'new-key-2');
    expect(toolCreds.get().errors).toEqual({});
  });

  it('核心服务没收（400）：写它给的那句', async () => {
    startToolCred('K');
    setToolCred('K', 'web', 'x');
    const done = saveToolCred('K', 'API key', 'web');
    saves[0].fail(
      new ApiError('有项不合规', 400, [{ name: 'K', code: 'control', text: '不可包含控制字符' }]),
    );
    await done;
    expect(toolCreds.get().errors.K).toBe('未保存：核心服务未接受此值（不可包含控制字符）');
  });

  it('取消：密码框关掉，字不要了；正在存、连接中断时不能存', async () => {
    startToolCred('K');
    setToolCred('K', 'web', 'abc');
    dropToolCred('K', 'web');
    expect(toolCreds.get().edits).toEqual({});
    link.set({ phase: 'down' });
    expect(await clearToolCred('K', 'API key', 'web')).toBeUndefined();
    expect(saves).toHaveLength(0);
  });
});

describe('测试', () => {
  it('没有字时测存着的（不带 values）；通了写用时', async () => {
    const done = probeTool('web', creds);
    expect(toolCreds.get().probe.web).toEqual({ phase: 'busy' });
    expect(probes[0].req).toEqual({ tool: 'web' });
    probes[0].ok({ ok: true, durationMs: 900 });
    await done;
    expect(toolCreds.get().probe.web).toEqual({ phase: 'ok', seconds: '0.9' });
  });

  it('密码框里有字时测框里的（经 values 送，不保存）', async () => {
    startToolCred('K');
    setToolCred('K', 'web', ' typed ');
    const done = probeTool('web', creds);
    expect(probes[0].req).toEqual({ tool: 'web', values: { K: 'typed' } });
    expect(saves).toHaveLength(0);
    probes[0].ok({ ok: false, durationMs: 300, error: '请求失败（401）' });
    await done;
    expect(toolCreds.get().probe.web).toEqual({ phase: 'fail', error: '请求失败（401）' });
  });

  it('字变了：上一次的结果清掉，请求中的结果作废', async () => {
    const done = probeTool('web', creds);
    startToolCred('K');
    setToolCred('K', 'web', 'typed');
    probes[0].ok({ ok: true, durationMs: 100 });
    await done;
    expect(toolCreds.get().probe.web).toBeUndefined();
  });

  it('核心服务没收（400）：原因写在对应的项下面，条上写几项有误', async () => {
    const done = probeTool('web', creds);
    probes[0].fail(
      new ApiError('有项不合规', 400, [{ name: 'K', code: 'required', text: '须填写' }]),
    );
    await done;
    expect(toolCreds.get().probe.web).toEqual({ phase: 'invalid', n: 1 });
    expect(toolCreds.get().errors.K).toBe('请填写API key');
  });

  it('连不上核心服务：「核心服务未响应」；请求中、连接中断时不发', async () => {
    const done = probeTool('web', creds);
    void probeTool('web', creds);
    expect(probes).toHaveLength(1);
    probes[0].fail(new ApiError('连接中断', 0));
    await done;
    expect(toolCreds.get().probe.web).toEqual({ phase: 'fail', error: '核心服务未响应' });
    link.set({ phase: 'down' });
    await probeTool('web', creds);
    expect(probes).toHaveLength(1);
  });
});
