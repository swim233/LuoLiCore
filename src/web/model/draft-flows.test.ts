import { beforeEach, describe, expect, it } from 'vitest';
import type { SettingItem } from '../../server/types';
import { ApiError } from './api';
import { draftCount } from './drafts';
import { link } from './link';
import {
  applyService,
  probeService,
  serviceCreds,
  setCredDraft,
  svcDraftCount,
} from './service-creds';
import { settings, setModelSources } from './settings';
import { applySource, probeSource, resetSources, setDraft, sources } from './sources';
import type { DraftName } from './sources-rules';
import { bindApi } from './sync';
import { MODELS, applyPatch, fakeApi, resetSettings, tick } from './test-kit';
import type { SourceCall } from './test-kit';

/* 一个模型来源的接口（sources.ts）和一个服务的凭据（service-creds.ts）是两套草稿、测试、应用的流程，共有的规矩只写在这里一遍。
   对两套各跑一遍的：草稿变了测试结果作废、应用送什么和成败以后的草稿。只拿来源跑的：别处改了同一项草稿怎么办、测试送什么和结果、
   核心服务没收时红字落在哪。
   各自独有的在 sources.test.ts、sources-rules.test.ts 和 service-creds.test.ts。
   接口换成假的，结果由测试里的 deferred 控制 */

const fake = fakeApi();

/** 一套流程：用同样的操作词驱动它，读出同样的状态 */
interface Flow {
  name: string;
  /** 一个文字项；一个已设置的密钥项 */
  text: string;
  secret: string;
  /** 测试里写的值在这一项里实际填什么（地址要是个地址） */
  val(v: string): string;
  /** 存着的这一项、密钥设没设 */
  current(name: string): unknown;
  secretSet(): boolean;
  /** 发出去的保存请求；ok 是照送的值存下了 */
  saves(): { values: unknown; ok(): void; fail(e: unknown): void }[];
  reset(): void;
  draft(name: string, v: string | null): void;
  drafts(): Record<string, unknown>;
  count(): number;
  probe(): Promise<unknown>;
  apply(): Promise<unknown>;
  applying(): boolean;
  probeState(): object;
  /** 底下那一条是哪一种；没有时是 undefined */
  foot(): string | undefined;
  /** 发出去的测试请求；ok 是测通了，用了 ms 毫秒 */
  probes(): { ok(ms: number): void }[];
}

const owner = { plugin: 'p', service: 'svc', role: 'credential' } as const;
const serviceItems = (): SettingItem[] => [
  {
    name: 'HOST',
    group: 'tools',
    kind: 'text',
    source: 'env',
    required: false,
    title: 'HOST',
    owner,
    value: 'h.example.invalid',
  } as SettingItem,
  {
    name: 'KEY',
    group: 'tools',
    kind: 'secret',
    source: 'env',
    required: false,
    title: 'KEY',
    owner,
    set: true,
  } as SettingItem,
  {
    name: 'SVC_ENABLED',
    group: 'tools',
    kind: 'switch',
    source: 'default',
    required: false,
    value: true,
    owner: { plugin: 'p', service: 'svc', role: 'enabled' },
  } as SettingItem,
];

function resetAll(items: SettingItem[]) {
  fake.clear();
  bindApi(fake.api);
  link.set({ phase: 'ready' });
  resetSettings(items, {
    services: [
      {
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
      },
    ],
  });
  resetSources();
  serviceCreds.set({ by: {} });
}

const sourceState = () => sources.get().by['main'];
const main = () => settings.get().modelSources!.sources[0];
const calls = (method: SourceCall['method']) => fake.sourceCalls.filter((c) => c.method === method);
const changeMain = (patch: object) =>
  setModelSources({ ...MODELS, sources: [{ ...main(), ...patch }] });
const address = (v: string) => v.replace(/[\w-]+/, (word) => `https://${word}.example.invalid`);
const sourceFlow: Flow = {
  name: '模型来源的接口',
  text: 'baseURL',
  secret: 'apiKey',
  val: address,
  current: (name) => main()[name as 'baseURL'],
  secretSet: () => main().apiKeySet,
  saves: () =>
    calls('patch').map((c) => {
      const values = c.args[1] as Record<string, string>;
      return {
        values,
        ok: () => {
          const { apiKey, headers, ...text } = values;
          changeMain({
            ...text,
            ...(apiKey === undefined ? {} : { apiKeySet: apiKey !== '' }),
            ...(headers === undefined ? {} : { headersSet: headers !== '' }),
          });
          c.ok({ modelSources: settings.get().modelSources });
        },
        fail: c.fail,
      };
    }),
  reset: () => resetAll([]),
  draft: (name, v) =>
    setDraft(
      'main',
      name as DraftName,
      name === 'baseURL' && v !== null && !v.startsWith('https:') ? address(v) : v,
    ),
  drafts: () => sourceState()?.drafts ?? {},
  count: () => draftCount('model'),
  probe: () => probeSource('main'),
  apply: () => applySource('main'),
  applying: () => sourceState()?.applying ?? false,
  probeState: () => sourceState()?.probe ?? { phase: 'idle' },
  foot: () => sourceState()?.footError?.code,
  probes: () =>
    calls('test').map((c) => {
      expect(c.args[0]).toMatchObject({ source: 'main' });
      return { ok: (ms) => c.ok({ ok: true, model: 'demo-chat', durationMs: ms }) };
    }),
};

const credState = () => serviceCreds.get().by['svc'];
const serviceFlow: Flow = {
  name: '服务凭据',
  text: 'HOST',
  secret: 'KEY',
  val: (v) => v,
  current: (name) => (settings.get().items[name] as { value?: unknown }).value,
  secretSet: () => (settings.get().items['KEY'] as { set: boolean }).set,
  saves: () =>
    fake.saves.map((c) => ({
      values: c.values,
      ok: () => c.ok(applyPatch(c.values)),
      fail: c.fail,
    })),
  reset: () => resetAll(serviceItems()),
  draft: (name, v) => setCredDraft('svc', name, v),
  drafts: () => credState()?.drafts ?? {},
  count: () => svcDraftCount('svc'),
  probe: () => probeService('svc'),
  apply: () => applyService('svc'),
  applying: () => credState()?.applying ?? false,
  probeState: () => credState()?.probe ?? { phase: 'idle' },
  foot: () => credState()?.foot?.kind,
  probes: () => fake.probes.map((p) => ({ ok: (ms) => p.ok({ ok: true, durationMs: ms }) })),
};

describe.each([sourceFlow, serviceFlow])('$name', (m) => {
  beforeEach(() => m.reset());

  describe('测试', () => {
    it('草稿变了以后上一次的结果清掉；还在请求的那一次回来也作废', async () => {
      m.draft(m.text, 'a');
      const first = m.probe();
      await tick();
      m.probes()[0].ok(100);
      await first;
      expect(m.probeState()).toMatchObject({ phase: 'ok' });
      m.draft(m.text, 'b');
      expect(m.probeState()).toEqual({ phase: 'idle' });

      const second = m.probe();
      await tick();
      m.draft(m.text, 'c');
      m.probes()[1].ok(100);
      await second;
      expect(m.probeState()).toEqual({ phase: 'idle' });
    });
  });

  describe('应用', () => {
    it('有草稿的几项一次送出（一个请求，文字整理后送）；应用中不能再应用；成功后草稿清掉、存着的值换成新的', async () => {
      m.draft(m.text, ' v-new ');
      m.draft(m.secret, ' k-new ');
      const done = m.apply();
      await tick();
      expect(m.saves()).toHaveLength(1);
      expect(m.saves()[0].values).toEqual({ [m.text]: m.val('v-new'), [m.secret]: 'k-new' });
      expect(m.applying()).toBe(true);
      expect(await m.apply()).toBeUndefined();
      expect(m.saves()).toHaveLength(1);
      m.saves()[0].ok();
      expect(await done).toMatchObject({ ok: true });
      expect(m.applying()).toBe(false);
      expect(m.drafts()).toEqual({});
      expect(m.count()).toBe(0);
      expect(m.current(m.text)).toBe(m.val('v-new'));
      expect(m.secretSet()).toBe(true);
    });

    it('清除密钥送空字符串，成功后密钥是没设置', async () => {
      m.draft(m.secret, null);
      const done = m.apply();
      await tick();
      expect(m.saves()[0].values).toEqual({ [m.secret]: '' });
      m.saves()[0].ok();
      await done;
      expect(m.secretSet()).toBe(false);
    });

    it('只清掉送出去的那几项：应用中又改的别的项还在', async () => {
      m.draft(m.text, 'a');
      const done = m.apply();
      await tick();
      m.draft(m.secret, 'later');
      m.saves()[0].ok();
      await done;
      expect(m.drafts()).toEqual({ [m.secret]: 'later' });
    });

    it('连不上、核心服务出错（非 400）：底下一条写「未响应」，草稿留着；再点一次能重新送', async () => {
      m.draft(m.text, 'x');
      m.draft(m.secret, 'k-1');
      const first = m.apply();
      await tick();
      m.saves()[0].fail(new ApiError('与核心服务的连接中断', 0));
      expect(await first).toEqual({ ok: false });
      expect(m.foot()).toBe('failed');
      expect(m.drafts()).toEqual({ [m.text]: m.val('x'), [m.secret]: 'k-1' });

      const second = m.apply();
      await tick();
      expect(m.saves()).toHaveLength(2);
      expect(m.foot()).toBeUndefined();
      m.saves()[1].fail(new ApiError('请求失败（HTTP 500）', 500));
      expect(await second).toEqual({ ok: false });
      expect(m.foot()).toBe('failed');
    });
  });
});

describe('模型来源的接口', () => {
  const m = sourceFlow;
  beforeEach(() => m.reset());

  describe('草稿', () => {
    it('别处改了同一项（和草稿不一样）：草稿不动', () => {
      m.draft('baseURL', 'mine');
      changeMain({ baseURL: address('theirs') });
      expect(m.drafts()['baseURL']).toBe(address('mine'));
      expect(m.count()).toBe(1);
    });
  });

  describe('测试', () => {
    it('只送有草稿的项，文字整理后送；请求期间是 busy，通了写用时', async () => {
      m.draft('baseURL', ' v-new ');
      const done = m.probe();
      await tick();
      expect(calls('test')).toHaveLength(1);
      expect(calls('test')[0].args[0]).toEqual({ source: 'main', baseURL: address('v-new') });
      expect(m.probeState()).toEqual({ phase: 'busy' });
      m.probes()[0].ok(812);
      await done;
      expect(m.probeState()).toMatchObject({ phase: 'ok', seconds: '0.8' });
    });
  });

  describe('应用', () => {
    it('核心服务没收（400，说了是哪一项）：草稿留着，原因写到文字项那一行下面，底下一条不写', async () => {
      m.draft('baseURL', 'x-bad');
      const done = m.apply();
      await tick();
      m.saves()[0].fail(
        new ApiError('有项不合规', 400, [{ name: 'baseURL', code: 'too-long', text: '太长了' }]),
      );
      expect(await done).toEqual({ ok: false });
      expect(sourceState()?.errors).toEqual({ baseURL: { code: 'rejected', detail: '太长了' } });
      expect(m.foot()).toBeUndefined();
      expect(m.drafts()).toEqual({ baseURL: address('x-bad') });
      expect(m.applying()).toBe(false);
    });
  });
});
