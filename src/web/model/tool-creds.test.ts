import { beforeEach, describe, expect, it } from 'vitest';
import type { SettingItem } from '../../server/types';
import { link } from './link';
import { bindApi } from './sync';
import { fakeApi, resetSettings } from './test-kit';
import { probeTool, saveToolCred, setToolCred, startToolCred, toolCreds } from './tool-creds';

/* 一组工具的凭据（在线搜索的 API key）：保存是马上送出，测试时密码框里有字就测框里的。
   接口换成假的，结果由测试里的 deferred 控制 */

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

const fake = fakeApi();
const { saves, probes } = fake;

const creds = [{ name: 'K', label: 'API key' }];

beforeEach(() => {
  fake.clear();
  bindApi(fake.api);
  link.set({ phase: 'ready' });
  resetSettings([key]);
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
});

describe('测试', () => {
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
});
