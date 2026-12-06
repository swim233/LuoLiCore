import { beforeEach, describe, expect, it } from 'vitest';
import type {
  SettingItem,
  SettingValue,
  SettingsProbeRequest,
  SettingsProbeResponse,
  SettingsService,
} from '../../server/types';
import { ApiError } from './api';
import { draftCount, draftTotal } from './drafts';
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
  svcDraftTotal,
} from './service-creds';
import { settings } from './settings';
import { setSource } from './source';
import type { DataSource } from './source';

/* 一个服务的凭据的草稿、测试和应用：草稿怎么记、算多少项、测试送什么、应用送什么、成败以后草稿和红字落在哪、别处改了同一项草稿不动。
   数据源换成假的，结果由测试里的 deferred 控制 */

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

/** 服务端那样应用一次修改 */
function applied(values: Record<string, SettingValue | null>): SettingItem[] {
  return Object.values(settings.get().items).map((it) => {
    if (!(it.name in values)) return it;
    const v = values[it.name];
    if (it.kind === 'secret') return { ...it, set: v !== '' } as SettingItem;
    return { ...it, source: 'file', value: v } as SettingItem;
  });
}
const tick = () => new Promise<void>((res) => setTimeout(res, 0));
const stateOf = (service: string) => serviceCreds.get().by[service]!;

beforeEach(() => {
  saves = [];
  probes = [];
  setSource(source);
  link.set({ phase: 'ready' });
  settings.set({
    load: 'ready',
    loadError: '',
    items: Object.fromEntries(fixtures().map((it) => [it.name, it])),
    startup: [],
    tools: [],
    toolGroups: [],
    services: [row('svc'), row('other')],
    pending: {},
    errors: {},
    busy: {},
    flash: {},
  });
  serviceCreds.set({ by: {} });
});

describe('草稿', () => {
  it('改一项、再改一项，数字跟着涨；改回存着的值（失焦以后）就不算了；取消全丢', () => {
    setCredDraft('svc', 'HOST', 'new.example.invalid');
    expect(svcDraftCount('svc')).toBe(1);
    setCredDraft('svc', 'KEY', 'secret-value');
    expect(svcDraftCount('svc')).toBe(2);
    focusCred('svc', 'HOST');
    setCredDraft('svc', 'HOST', 'h.example.invalid');
    expect(svcDraftCount('svc')).toBe(1);
    blurCred('svc', 'HOST');
    expect(stateOf('svc').drafts).toEqual({ KEY: 'secret-value' });
    dropCredDrafts('svc');
    expect(svcDraftCount('svc')).toBe(0);
    expect(stateOf('svc').drafts).toEqual({});
  });

  it('密钥：开了输入的地方不算，粘贴了新值算，清除算；撤销清除、取消去掉', () => {
    setCredDraft('svc', 'KEY', '');
    expect(svcDraftCount('svc')).toBe(0);
    setCredDraft('svc', 'KEY', 'k-new');
    expect(svcDraftCount('svc')).toBe(1);
    setCredDraft('svc', 'KEY', null);
    expect(svcDraftCount('svc')).toBe(1);
    dropCredDraft('svc', 'KEY');
    expect(svcDraftCount('svc')).toBe(0);
    expect('KEY' in stateOf('svc').drafts).toBe(false);
  });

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

  it('别处把同一项改成了和草稿一样的值：不再算草稿，键也去掉', () => {
    setCredDraft('svc', 'HOST', 'x.example.invalid');
    settings.set((s) => ({
      items: { ...s.items, HOST: { ...s.items.HOST, value: 'x.example.invalid' } as SettingItem },
    }));
    expect(svcDraftCount('svc')).toBe(0);
    expect(stateOf('svc').drafts).toEqual({});
  });

  it('别处改了同一项（和草稿不一样）：草稿不动', () => {
    setCredDraft('svc', 'HOST', 'mine.example.invalid');
    settings.set((s) => ({
      items: {
        ...s.items,
        HOST: { ...s.items.HOST, value: 'theirs.example.invalid' } as SettingItem,
      },
    }));
    expect(stateOf('svc').drafts.HOST).toBe('mine.example.invalid');
    expect(svcDraftCount('svc')).toBe(1);
  });

  it('正在输入的那项，改成和存着的一样时键先留着，失焦才去掉', () => {
    focusCred('svc', 'HOST');
    setCredDraft('svc', 'HOST', 'h.example.invalid');
    settings.set((s) => ({ items: { ...s.items } }));
    expect(stateOf('svc').drafts.HOST).toBe('h.example.invalid');
    blurCred('svc', 'HOST');
    expect(stateOf('svc').drafts).toEqual({});
  });
});

describe('测试', () => {
  it('有草稿的几项送去，没改的不送；通了写用时；草稿变了上一次的结果清掉', async () => {
    setCredDraft('svc', 'HOST', ' new.example.invalid ');
    const done = probeService('svc');
    expect(stateOf('svc').probe).toEqual({ phase: 'busy' });
    expect(probes[0].req).toEqual({ service: 'svc', values: { HOST: 'new.example.invalid' } });
    probes[0].ok({ ok: true, durationMs: 412 });
    await done;
    expect(stateOf('svc').probe).toEqual({ phase: 'ok', seconds: '0.4' });
    setCredDraft('svc', 'HOST', 'other.example.invalid');
    expect(stateOf('svc').probe).toEqual({ phase: 'idle' });
  });

  it('没有草稿时测存着的（不带 values）', async () => {
    const done = probeService('svc');
    expect(probes[0].req).toEqual({ service: 'svc' });
    probes[0].ok({ ok: true, durationMs: 100 });
    await done;
  });

  it('不通：写服务给的那一句', async () => {
    const done = probeService('svc');
    probes[0].ok({ ok: false, durationMs: 300, error: '请求失败（401）' });
    await done;
    expect(stateOf('svc').probe).toEqual({ phase: 'fail', error: '请求失败（401）' });
  });

  it('请求中又测一次：什么都不做；应用中不能测试', async () => {
    setCredDraft('svc', 'HOST', 'a.example.invalid');
    const done = probeService('svc');
    void probeService('svc');
    expect(probes).toHaveLength(1);
    probes[0].ok({ ok: true, durationMs: 1 });
    await done;
    const applying = applyService('svc');
    await probeService('svc');
    expect(probes).toHaveLength(1);
    saves[0].ok(applied(saves[0].values));
    await applying;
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

  it('连不上核心服务：「核心服务未响应」；连接中断时不发请求', async () => {
    const done = probeService('svc');
    probes[0].fail(new ApiError('连接中断', 0));
    await done;
    expect(stateOf('svc').probe).toEqual({ phase: 'fail', error: '核心服务未响应' });
    link.set({ phase: 'down' });
    await probeService('svc');
    expect(probes).toHaveLength(1);
  });

  it('草稿在请求中变了：回来的结果作废', async () => {
    const done = probeService('svc');
    setCredDraft('svc', 'HOST', 'changed.example.invalid');
    probes[0].ok({ ok: true, durationMs: 100 });
    await done;
    expect(stateOf('svc').probe).toEqual({ phase: 'idle' });
  });
});

describe('应用', () => {
  it('没有草稿时什么都不做', async () => {
    expect(await applyService('svc')).toBeUndefined();
    expect(saves).toHaveLength(0);
  });

  it('有草稿的几项一次送出（文字整理后送，清除送空字符串）；成功后草稿清掉', async () => {
    setCredDraft('svc', 'HOST', ' new.example.invalid ');
    setCredDraft('svc', 'KEY', null);
    const done = applyService('svc');
    expect(stateOf('svc').applying).toBe(true);
    expect(saves).toHaveLength(1);
    expect(saves[0].values).toEqual({ HOST: 'new.example.invalid', KEY: '' });
    saves[0].ok(applied(saves[0].values));
    expect(await done).toEqual({ ok: true, enabled: true });
    expect(stateOf('svc').drafts).toEqual({});
    expect(stateOf('svc').applying).toBe(false);
    expect((settings.get().items.HOST as { value: string }).value).toBe('new.example.invalid');
    expect(draftCount('tools')).toBe(0);
  });

  it('应用以后服务是停用着的：返回 enabled 为假，界面写「启用服务后生效」', async () => {
    settings.set((s) => ({
      items: { ...s.items, SVC_ENABLED: { ...s.items.SVC_ENABLED, value: false } as SettingItem },
    }));
    setCredDraft('svc', 'HOST', 'new.example.invalid');
    const done = applyService('svc');
    saves[0].ok(applied(saves[0].values));
    expect(await done).toEqual({ ok: true, enabled: false });
  });

  it('只清掉送出去的那几项：应用中又改的别的项还在', async () => {
    setCredDraft('svc', 'HOST', 'a.example.invalid');
    const done = applyService('svc');
    setCredDraft('svc', 'KEY', 'later');
    saves[0].ok(applied(saves[0].values));
    await done;
    expect(stateOf('svc').drafts).toEqual({ KEY: 'later' });
  });

  it('核心服务没收（400）指明了哪一项：原因写在那一项下面，草稿留着', async () => {
    setCredDraft('svc', 'HOST', 'bad');
    setCredDraft('svc', 'KEY', 'k');
    const done = applyService('svc');
    saves[0].fail(
      new ApiError('有项不合规', 400, [{ name: 'HOST', code: 'config', text: '主机名的写法不对' }]),
    );
    expect(await done).toEqual({ ok: false });
    expect(stateOf('svc').errors).toEqual({ HOST: { code: 'config', text: '主机名的写法不对' } });
    expect(stateOf('svc').foot).toBeNull();
    expect(stateOf('svc').drafts).toEqual({ HOST: 'bad', KEY: 'k' });
    expect(stateOf('svc').applying).toBe(false);
  });

  it('认不出是哪一项的（原因里没有这个服务的凭据）：写在操作条上，用服务给的第一句', async () => {
    setCredDraft('svc', 'HOST', 'x.example.invalid');
    const done = applyService('svc');
    saves[0].fail(
      new ApiError('有项不合规', 400, [{ name: 'UNRELATED', code: 'type', text: '值的类型有误' }]),
    );
    await done;
    expect(stateOf('svc').errors).toEqual({});
    expect(stateOf('svc').foot).toEqual({ kind: 'rejected', text: '值的类型有误' });
  });

  it('连不上、500：操作条上写「核心服务未响应」，草稿留着', async () => {
    setCredDraft('svc', 'HOST', 'x.example.invalid');
    const done = applyService('svc');
    saves[0].fail(new ApiError('请求失败（HTTP 500）', 500));
    expect(await done).toEqual({ ok: false });
    expect(stateOf('svc').foot).toEqual({ kind: 'failed' });
    expect(stateOf('svc').drafts).toEqual({ HOST: 'x.example.invalid' });
  });

  it('草稿一动，上一次的红字、操作条上的失败就清掉', async () => {
    setCredDraft('svc', 'HOST', 'bad');
    const done = applyService('svc');
    saves[0].fail(
      new ApiError('有项不合规', 400, [{ name: 'HOST', code: 'config', text: '写法不对' }]),
    );
    await done;
    setCredDraft('svc', 'HOST', 'good.example.invalid');
    expect(stateOf('svc').errors).toEqual({});
    await tick();
  });

  it('连接中断时不能应用，草稿留着；应用中不能再应用', async () => {
    setCredDraft('svc', 'HOST', 'x.example.invalid');
    link.set({ phase: 'down' });
    expect(await applyService('svc')).toBeUndefined();
    expect(saves).toHaveLength(0);
    link.set({ phase: 'ready' });
    const done = applyService('svc');
    expect(await applyService('svc')).toBeUndefined();
    expect(saves).toHaveLength(1);
    saves[0].ok(applied(saves[0].values));
    await done;
  });
});
