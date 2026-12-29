import { beforeEach, describe, expect, it } from 'vitest';
import type { SettingItem, SettingsService } from '../../server/types';
import { ApiError } from './api';
import { link } from './link';
import { probeService, serviceCreds, setCredDraft } from './service-creds';
import { bindApi } from './sync';
import { fakeApi, resetSettings } from './test-kit';

/* 一个服务的凭据独有的规矩：测试被核心服务回 400 时，条上写几项有误。和模型来源共有的在 draft-flows.test.ts。
   接口换成假的，结果由测试里的 deferred 控制 */

const common = { group: 'tools', source: 'env', required: false } as const;
const owner = { plugin: 'p', service: 'svc', role: 'credential' } as const;
const items = [
  { ...common, name: 'HOST', kind: 'text', title: 'HOST', owner, value: 'h.example.invalid' },
  { ...common, name: 'KEY', kind: 'secret', title: 'KEY', owner, set: true },
  {
    ...common,
    name: 'SVC_ENABLED',
    kind: 'switch',
    source: 'default',
    value: true,
    owner: { plugin: 'p', service: 'svc', role: 'enabled' },
  },
] as SettingItem[];
const svc: SettingsService = {
  name: 'svc',
  title: 'svc',
  summary: '简介',
  plugin: 'p',
  enabled: true,
  testable: true,
  installed: true,
  endpoints: 1,
  minIntervalSeconds: 300,
  env: [],
};

const fake = fakeApi();
const { probes } = fake;
const stateOf = (service: string) => serviceCreds.get().by[service]!;

beforeEach(() => {
  fake.clear();
  bindApi(fake.api);
  link.set({ phase: 'ready' });
  resetSettings(items, { services: [svc] });
  serviceCreds.set({ by: {} });
});

describe('测试', () => {
  it('核心服务没收（400）：原因写在对应的项下面，条上写几项有误', async () => {
    setCredDraft('svc', 'HOST', 'bad');
    const done = probeService('svc');
    probes[0].fail(
      new ApiError('有项不合规', 400, [
        { name: 'HOST', code: 'config', text: '主机名的写法不对' },
        { name: 'KEY', code: 'required', text: '须填写' },
      ]),
    );
    await done;
    expect(stateOf('svc').probe).toEqual({ phase: 'invalid', n: 2 });
    expect(stateOf('svc').errors).toEqual({
      HOST: { code: 'config', text: '主机名的写法不对' },
      KEY: { code: 'required' },
    });
  });
});
