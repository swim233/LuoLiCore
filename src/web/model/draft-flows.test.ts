import { beforeEach, describe, expect, it } from 'vitest';
import type { SettingItem, SettingValue } from '../../server/types';
import { ApiError } from './api';
import { draftCount } from './drafts';
import { link } from './link';
import {
  applyService,
  blurCred,
  dropCredDraft,
  dropCredDrafts,
  focusCred,
  probeService,
  serviceCreds,
  setCredDraft,
  svcDraftCount,
} from './service-creds';
import { settings, setModelSources } from './settings';
import {
  applySource,
  blurDraft,
  dropDraft,
  dropDrafts,
  focusDraft,
  probeSource,
  resetSources,
  setDraft,
  sources,
} from './sources';
import type { DraftName, SecretName } from './sources-rules';
import { bindApi } from './sync';
import { MODELS, applyPatch, fakeApi, resetSettings, tick } from './test-kit';
import type { SourceCall } from './test-kit';

/* 一个模型来源的接口（sources.ts）和一个服务的凭据（service-creds.ts）是两套草稿、测试、应用的流程，共有的规矩只写在这里一遍，
   对两套各跑一遍：草稿怎么算、别处改了同一项草稿怎么办、测试送什么和结果、应用送什么和成败以后草稿与红字落在哪。
   各自独有的规矩（来源的失焦先校验、附加请求头照原样送、测试结果带模型名；服务凭据按服务各一份、应用后看服务是否启用）在各自的测试文件里。
   接口换成假的，结果由测试里的 deferred 控制 */

const fake = fakeApi();

/** 一次挂起的测试请求（两套的请求形状不同，这里换成一样的） */
interface ProbeCall {
  /** 送去的值；没有草稿时接口四项送空对象，服务凭据不带这个字段 */
  values: Record<string, SettingValue | null> | undefined;
  /** 测通了，用了 ms 毫秒 */
  ok(ms: number): void;
  /** 请求成功回来了，但没通 */
  notOk(error: string): void;
  /** 请求本身失败（连不上、核心服务没收） */
  fail(e: unknown): void;
}

/** 一套流程：用同样的操作词驱动它，读出同样的状态 */
interface Flow {
  name: string;
  /** 一个文字项和它存着的值；一个已设置的密钥项 */
  text: string;
  stored: string;
  secret: string;
  /** 测试里写的值在这一项里实际填什么（地址要是个地址） */
  val(v: string): string;
  /** 存着的这一项、密钥设没设 */
  current(name: string): unknown;
  secretSet(): boolean;
  /** 别处（别的标签页）把一项存着的值改了 */
  elsewhere(name: string, value: string): void;
  /** 发出去的保存请求；ok 是照送的值存下了 */
  saves(): { values: unknown; ok(): void; fail(e: unknown): void }[];
  /** 测试被核心服务回 400 以后，测试结果是什么（接口四项回到没测过，服务凭据写「N 项有误」） */
  afterRejectedProbe: object;
  reset(): void;
  draft(name: string, v: string | null): void;
  /** 打开密钥的输入框（草稿是空字符串） */
  openSecret(): void;
  dropDraft(name: string): void;
  dropAll(): void;
  focus(name: string): void;
  blur(name: string): void;
  drafts(): Record<string, unknown>;
  count(): number;
  probe(): Promise<unknown>;
  apply(): Promise<unknown>;
  applying(): boolean;
  probeState(): object;
  /** 各行下面的红字：项 → 核心服务给的原话（认得的代号换成了面板的说法时是代号） */
  rowReasons(): Record<string, string>;
  foot(): { kind: 'failed' } | { kind: 'rejected'; text: string } | null;
  probes(): ProbeCall[];
}

const reasonOf = (p: { code: string; detail?: string; text?: string }): string =>
  p.code === 'rejected' ? (p.detail ?? p.text ?? '') : p.code;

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
  stored: 'https://main.example.invalid/v1',
  secret: 'apiKey',
  val: address,
  current: (name) => main()[name as 'baseURL'],
  secretSet: () => main().apiKeySet,
  elsewhere: (name, value) => changeMain({ [name]: value }),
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
  afterRejectedProbe: { phase: 'idle' },
  reset: () => resetAll([]),
  draft: (name, v) =>
    setDraft(
      'main',
      name as DraftName,
      name === 'baseURL' && v !== null && !v.startsWith('https:') ? address(v) : v,
    ),
  openSecret: () => setDraft('main', 'apiKey', ''),
  dropDraft: (name) => dropDraft('main', name as SecretName),
  dropAll: () => dropDrafts('main'),
  focus: (name) => focusDraft('main', name as DraftName),
  blur: (name) => blurDraft('main', name as DraftName),
  drafts: () => sourceState()?.drafts ?? {},
  count: () => draftCount('model'),
  probe: () => probeSource('main'),
  apply: () => applySource('main'),
  applying: () => sourceState()?.applying ?? false,
  probeState: () => sourceState()?.probe ?? { phase: 'idle' },
  rowReasons: () =>
    Object.fromEntries(
      Object.entries(sourceState()?.errors ?? {}).map(([k, p]) => [k, reasonOf(p)]),
    ),
  foot: () => {
    const f = sourceState()?.footError;
    if (!f) return null;
    return f.code === 'failed' ? { kind: 'failed' } : { kind: 'rejected', text: f.detail ?? '' };
  },
  probes: () =>
    calls('test').map((c) => {
      const { source, ...values } = c.args[0] as Record<string, string>;
      expect(source).toBe('main');
      return {
        values,
        ok: (ms) => c.ok({ ok: true, model: 'demo-chat', durationMs: ms }),
        notOk: (error) => c.ok({ ok: false, durationMs: 300, error }),
        fail: c.fail,
      };
    }),
};

const credState = () => serviceCreds.get().by['svc'] ?? { drafts: {}, errors: {}, foot: null };
const serviceFlow: Flow = {
  name: '服务凭据',
  text: 'HOST',
  stored: 'h.example.invalid',
  secret: 'KEY',
  val: (v) => v,
  current: (name) => (settings.get().items[name] as { value?: unknown }).value,
  secretSet: () => (settings.get().items['KEY'] as { set: boolean }).set,
  elsewhere: (name, value) =>
    settings.set((s) => ({
      items: { ...s.items, [name]: { ...s.items[name], value } as SettingItem },
    })),
  saves: () =>
    fake.saves.map((c) => ({
      values: c.values,
      ok: () => c.ok(applyPatch(c.values)),
      fail: c.fail,
    })),
  afterRejectedProbe: { phase: 'invalid', n: 1 },
  reset: () => resetAll(serviceItems()),
  draft: (name, v) => setCredDraft('svc', name, v),
  openSecret: () => setCredDraft('svc', 'KEY', ''),
  dropDraft: (name) => dropCredDraft('svc', name),
  dropAll: () => dropCredDrafts('svc'),
  focus: (name) => focusCred('svc', name),
  blur: (name) => blurCred('svc', name),
  drafts: () => credState().drafts,
  count: () => svcDraftCount('svc'),
  probe: () => probeService('svc'),
  apply: () => applyService('svc'),
  applying: () => serviceCreds.get().by['svc']?.applying ?? false,
  probeState: () => serviceCreds.get().by['svc']?.probe ?? { phase: 'idle' },
  rowReasons: () =>
    Object.fromEntries(Object.entries(credState().errors).map(([k, p]) => [k, reasonOf(p)])),
  foot: () => credState().foot,
  probes: () =>
    fake.probes.map((p) => ({
      values: p.req.values,
      ok: (ms) => p.ok({ ok: true, durationMs: ms }),
      notOk: (error) => p.ok({ ok: false, durationMs: 300, error }),
      fail: p.fail,
    })),
};

const rejected = (name: string, text = '太长了') =>
  new ApiError('有项不合规', 400, [{ name, code: 'too-long', text }]);

describe.each([sourceFlow, serviceFlow])('$name', (m) => {
  beforeEach(() => m.reset());

  describe('草稿', () => {
    it('改一项、再改一项，数字跟着涨；改回存着的值就不算了（失焦以后键也去掉）；取消全丢', () => {
      m.draft(m.text, 'v-new');
      expect(m.count()).toBe(1);
      m.draft(m.secret, 'k-new');
      expect(m.count()).toBe(2);
      m.focus(m.text);
      m.draft(m.text, m.stored);
      expect(m.count()).toBe(1);
      m.blur(m.text);
      expect(m.drafts()).toEqual({ [m.secret]: 'k-new' });
      m.dropAll();
      expect(m.count()).toBe(0);
      expect(m.drafts()).toEqual({});
    });

    it('密钥：开了输入的地方不算，粘贴了新值算，清除算；撤销清除、取消去掉', () => {
      m.openSecret();
      expect(m.count()).toBe(0);
      m.draft(m.secret, 'k-new');
      expect(m.count()).toBe(1);
      m.draft(m.secret, null);
      expect(m.count()).toBe(1);
      m.dropDraft(m.secret);
      expect(m.count()).toBe(0);
      expect(m.secret in m.drafts()).toBe(false);
    });

    it('别处把同一项改成了和草稿一样的值：不再算草稿，键也去掉', () => {
      m.draft(m.text, 'v-new');
      m.elsewhere(m.text, m.val('v-new'));
      expect(m.count()).toBe(0);
      expect(m.drafts()).toEqual({});
    });

    it('别处改了同一项（和草稿不一样）：草稿不动', () => {
      m.draft(m.text, 'mine');
      m.elsewhere(m.text, m.val('theirs'));
      expect(m.drafts()[m.text]).toBe(m.val('mine'));
      expect(m.count()).toBe(1);
    });

    it('正在输入的那项，改成和存着的一样时键先留着，失焦才去掉', () => {
      m.focus(m.text);
      m.draft(m.text, m.stored);
      settings.set((s) => ({ items: { ...s.items } }));
      expect(m.drafts()[m.text]).toBe(m.stored);
      m.blur(m.text);
      expect(m.drafts()).toEqual({});
    });
  });

  describe('测试', () => {
    it('只送有草稿的项，文字整理后送；请求期间是 busy，通了写用时', async () => {
      m.draft(m.text, ' v-new ');
      const done = m.probe();
      await tick();
      expect(m.probes()).toHaveLength(1);
      expect(m.probes()[0].values).toEqual({ [m.text]: m.val('v-new') });
      expect(m.probeState()).toEqual({ phase: 'busy' });
      m.probes()[0].ok(812);
      await done;
      expect(m.probeState()).toMatchObject({ phase: 'ok', seconds: '0.8' });
    });

    it('不通：写核心服务报的那一句', async () => {
      const done = m.probe();
      await tick();
      m.probes()[0].notOk('请求失败（401）');
      await done;
      expect(m.probeState()).toEqual({ phase: 'fail', error: '请求失败（401）' });
    });

    it('核心服务没响应：连接失败，原因写「核心服务未响应」', async () => {
      const done = m.probe();
      await tick();
      m.probes()[0].fail(new ApiError('与核心服务的连接中断', 0));
      await done;
      expect(m.probeState()).toEqual({ phase: 'fail', error: '核心服务未响应' });
    });

    it('正在请求时、连不上核心服务时不再发', async () => {
      void m.probe();
      await tick();
      void m.probe();
      await tick();
      expect(m.probes()).toHaveLength(1);
      m.probes()[0].ok(1);
      await tick();
      link.set({ phase: 'down' });
      void m.probe();
      await tick();
      expect(m.probes()).toHaveLength(1);
    });

    it('正在应用时不能测试', async () => {
      m.draft(m.text, 'v-new');
      const applying = m.apply();
      await tick();
      await m.probe();
      expect(m.probes()).toHaveLength(0);
      m.saves()[0].ok();
      await applying;
    });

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

    it.each([
      ['文字项', 'text'],
      ['密钥', 'secret'],
    ] as const)(
      '送的值不合规（400，说了是哪一项）：原因写到%s那一行下面，底下一条不写',
      async (_label, which) => {
        const field = m[which];
        m.draft(field, 'x-bad');
        const done = m.probe();
        await tick();
        m.probes()[0].fail(rejected(field));
        await done;
        expect(m.rowReasons()).toEqual({ [field]: '太长了' });
        expect(m.foot()).toBeNull();
        expect(m.probeState()).toMatchObject(m.afterRejectedProbe);
      },
    );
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

    it('没有草稿、连不上核心服务时什么都不做', async () => {
      expect(await m.apply()).toBeUndefined();
      m.draft(m.text, 'x');
      link.set({ phase: 'down' });
      expect(await m.apply()).toBeUndefined();
      expect(m.saves()).toHaveLength(0);
      expect(m.count()).toBe(1);
    });

    it.each([
      ['文字项', 'text'],
      ['密钥', 'secret'],
    ] as const)(
      '核心服务没收（400，说了是哪一项）：草稿留着，原因写到%s那一行下面，底下一条不写',
      async (_label, which) => {
        const field = m[which];
        m.draft(field, 'x-bad');
        const done = m.apply();
        await tick();
        m.saves()[0].fail(rejected(field));
        expect(await done).toEqual({ ok: false });
        expect(m.rowReasons()).toEqual({ [field]: '太长了' });
        expect(m.foot()).toBeNull();
        expect(m.drafts()).toEqual({ [field]: which === 'text' ? m.val('x-bad') : 'x-bad' });
        expect(m.applying()).toBe(false);
      },
    );

    it('认不出是哪一项的（原因里没有这几项）：不写在任何一行，写在底下一条：服务给的第一句，没给原因就用错误本身的说明', async () => {
      m.draft(m.text, 'x');
      const first = m.apply();
      await tick();
      m.saves()[0].fail(
        new ApiError('有项不合规', 400, [
          { name: 'UNRELATED', code: 'type', text: '值的类型有误' },
        ]),
      );
      await first;
      expect(m.rowReasons()).toEqual({});
      expect(m.foot()).toEqual({ kind: 'rejected', text: '值的类型有误' });
      expect(m.drafts()).toEqual({ [m.text]: m.val('x') });

      const second = m.apply();
      await tick();
      m.saves()[1].fail(new ApiError('请求有误', 400));
      await second;
      expect(m.foot()).toEqual({ kind: 'rejected', text: '请求有误' });
    });

    it('连不上、核心服务出错（非 400）：底下一条写「未响应」，草稿留着；再点一次能重新送', async () => {
      m.draft(m.text, 'x');
      m.draft(m.secret, 'k-1');
      const first = m.apply();
      await tick();
      m.saves()[0].fail(new ApiError('与核心服务的连接中断', 0));
      expect(await first).toEqual({ ok: false });
      expect(m.foot()).toEqual({ kind: 'failed' });
      expect(m.drafts()).toEqual({ [m.text]: m.val('x'), [m.secret]: 'k-1' });

      const second = m.apply();
      await tick();
      expect(m.saves()).toHaveLength(2);
      expect(m.foot()).toBeNull();
      m.saves()[1].fail(new ApiError('请求失败（HTTP 500）', 500));
      expect(await second).toEqual({ ok: false });
      expect(m.foot()).toEqual({ kind: 'failed' });
    });

    it('再应用一次时，上一次核心服务没收留下的红字去掉', async () => {
      m.draft(m.text, 'bad');
      const first = m.apply();
      await tick();
      m.saves()[0].fail(rejected(m.text));
      await first;
      expect(m.rowReasons()).toEqual({ [m.text]: '太长了' });
      void m.apply();
      await tick();
      expect(m.rowReasons()).toEqual({});
      expect(m.saves()).toHaveLength(2);
    });

    it('草稿一动，这一项的红字和底下一条的失败就清掉，别的项的红字不动', async () => {
      m.draft(m.text, 'bad');
      m.draft(m.secret, 'bad');
      const first = m.apply();
      await tick();
      m.saves()[0].fail(
        new ApiError('有项不合规', 400, [
          { name: m.text, code: 'too-long', text: '太长了' },
          { name: m.secret, code: 'too-long', text: '太长了' },
        ]),
      );
      await first;
      m.draft(m.text, 'good');
      expect(m.rowReasons()).toEqual({ [m.secret]: '太长了' });
      m.draft(m.secret, 'ok-now');
      expect(m.rowReasons()).toEqual({});

      const second = m.apply();
      await tick();
      m.saves()[1].fail(new ApiError('请求失败（HTTP 500）', 500));
      await second;
      expect(m.foot()).toEqual({ kind: 'failed' });
      m.draft(m.text, 'better');
      expect(m.foot()).toBeNull();
    });

    it('应用时上一次测试的结果清掉', async () => {
      m.draft(m.text, 'x');
      const probing = m.probe();
      await tick();
      m.probes()[0].ok(100);
      await probing;
      expect(m.probeState()).toMatchObject({ phase: 'ok' });
      void m.apply();
      await tick();
      expect(m.probeState()).toEqual({ phase: 'idle' });
    });
  });
});
