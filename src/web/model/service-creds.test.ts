import { beforeEach, describe, expect, it } from 'vitest';
import type { SettingItem, SettingsService } from '../../server/types';
import { ApiError } from './api';
import { draftCount, draftTotal } from './drafts';
import { link } from './link';
import {
  applyService,
  dropCredDrafts,
  probeService,
  serviceCreds,
  setCredDraft,
  svcDraftCount,
  svcDraftTotal,
} from './service-creds';
import { settings } from './settings';
import { bindApi } from './sync';
import { applyPatch, fakeApi, resetSettings } from './test-kit';

/* 一个服务的凭据独有的规矩：每个服务各自的草稿、分组名后面的总数、没有草稿时测存着的、测试被核心服务回 400 时条上写几项有误、
   应用后看服务是否启用着。和接口四项共有的草稿、测试、应用的规矩在 draft-flows.test.ts。
   接口换成假的，结果由测试里的 deferred 控制 */

const owner = (service: string) => ({ plugin: 'p', service, role: 'credential' }) as const;
const text = (name: string, service: string, value: string): SettingItem =>
  ({
    name,
    group: 'tools',
    kind: 'text',
    source: 'env',
    required: false,
    title: name,
    owner: owner(service),
    value,
  }) as SettingItem;
const secret = (name: string, service: string, set: boolean): SettingItem =>
  ({
    name,
    group: 'tools',
    kind: 'secret',
    source: 'env',
    required: false,
    title: name,
    owner: owner(service),
    set,
  }) as SettingItem;
const enabled = (service: string, on: boolean): SettingItem =>
  ({
    name: `${service.toUpperCase()}_ENABLED`,
    group: 'tools',
    kind: 'switch',
    source: 'default',
    required: false,
    value: on,
    owner: { plugin: 'p', service, role: 'enabled' },
  }) as SettingItem;

const row = (name: string): SettingsService => ({
  name,
  title: name,
  summary: '简介',
  plugin: 'p',
  enabled: true,
  testable: true,
  installed: true,
  endpoints: 1,
  minIntervalSeconds: 300,
  env: [],
});
const fixtures = (): SettingItem[] => [
  text('HOST', 'svc', 'h.example.invalid'),
  secret('KEY', 'svc', true),
  enabled('svc', true),
  text('OTHER_HOST', 'other', 'o.example.invalid'),
  enabled('other', true),
];

const fake = fakeApi();
const { saves, probes } = fake;
const stateOf = (service: string) => serviceCreds.get().by[service]!;

beforeEach(() => {
  fake.clear();
  bindApi(fake.api);
  link.set({ phase: 'ready' });
  resetSettings(fixtures(), { services: [row('svc'), row('other')] });
  serviceCreds.set({ by: {} });
});

describe('草稿', () => {
  it('每个服务各自的草稿互不相干；分组名后面的数字是全部服务的草稿数', () => {
    setCredDraft('svc', 'HOST', 'a.example.invalid');
    setCredDraft('other', 'OTHER_HOST', 'b.example.invalid');
    expect(svcDraftCount('svc')).toBe(1);
    expect(svcDraftCount('other')).toBe(1);
    expect(svcDraftTotal()).toBe(2);
    expect(draftCount('tools')).toBe(2);
    expect(draftTotal()).toBe(2);
    dropCredDrafts('svc');
    expect(svcDraftTotal()).toBe(1);
  });
});

describe('测试', () => {
  it('没有草稿时测存着的（不带 values）', async () => {
    const done = probeService('svc');
    expect(probes[0].req).toEqual({ service: 'svc' });
    probes[0].ok({ ok: true, durationMs: 100 });
    await done;
  });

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

describe('应用', () => {
  it.each([true, false])(
    '应用以后服务启用着是 %s：结果带上，停用着时界面写「启用服务后生效」',
    async (on) => {
      settings.set((s) => ({
        items: { ...s.items, SVC_ENABLED: { ...s.items.SVC_ENABLED, value: on } as SettingItem },
      }));
      setCredDraft('svc', 'HOST', 'new.example.invalid');
      const done = applyService('svc');
      saves[0].ok(applyPatch(saves[0].values));
      expect(await done).toEqual({ ok: true, enabled: on });
    },
  );
});
