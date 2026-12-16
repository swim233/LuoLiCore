import { useRef } from 'react';
import type { ReactNode } from 'react';
import { Button, Code, Dot, Spinner, Switch, Tag } from '@luoli/ui/controls';
import { SetRow } from '@luoli/ui/layout';
import { ConfirmDialog } from '@luoli/ui/overlay';
import type { SettingsKept, SettingsPlugin } from '../../../server/types';
import { useLinkPhase } from '../../model/link';
import { footText, probeBad } from '../../model/creds-rules';
import {
  KEPT_NOTE,
  KEPT_REASON,
  KEPT_TITLE,
  forgetText,
  groupOfTool,
  isRunning,
  keptId,
  keptName,
  keptTotal,
  pluginItems,
  pluginReason,
  pluginStatus,
  pluginTitle,
  registeredNote,
  rowFailure,
  serviceCredsTitle,
  shownRegistered,
  sourceText,
  uninstallText,
} from '../../model/plugins-rules';
import {
  askForget,
  cancelForget,
  cancelUninstall,
  confirmForget,
  confirmUninstall,
  togglePlugin,
  usePluginsUi,
} from '../../model/plugins';
import {
  applyService,
  dropCredDrafts,
  probeService,
  serviceCreds,
  svcDraftCount,
} from '../../model/service-creds';
import { settings, useSettings } from '../../model/settings';
import { openDetail } from '../../model/settings-nav';
import type { Sel } from '../../model/settings-nav-rules';
import { fieldOfItem, groupProbeTool } from '../../model/tools-rules';
import { useToolsData } from '../../model/tools';
import { useStore } from '@luoli/ui/store';
import { getDef, hueOf } from '../../state/desk';
import { toast } from '../../state/ui';
import { DSection, DetailBar, DetailShell } from './Detail';
import { SecBlock } from './parts';
import { usePick } from './pick';
import { ErrLine, SettingRow } from './rows';
import { CredsSection, ProbeNote, ServiceCredsSection } from './ToolDetail';

/* 「工具与服务」里的插件（ADR-0030）：中栏最前面的一节「插件」，一个插件一行，最后一行是设置文件里留着的设置；
   右栏是一个插件（状态和开关、失败的原因、它的凭据和设置项、运行中的另列它注册的东西），和留着的设置（一处一块，各有「删除」）。
   行的样子同工具、服务（库的设置行，整行能点，右边是状态和开关）。数据在 model/settings.ts（plugins、kept），操作在 model/plugins.ts，
   纯逻辑在 model/plugins-rules.ts。一切照接口画，不认具体的插件名、服务名、工具名。 */

/* ---------- 状态和开关 ---------- */

/** 一个插件此刻的状态和开关（中栏的行、右栏的栏头是同一个） */
function usePluginView(p: SettingsPlugin) {
  const s = useSettings();
  const ui = usePluginsUi();
  const want = ui.want[p.id];
  return {
    st: pluginStatus(p, s.items, { want }),
    busy: want !== undefined,
    /** 右栏里写的原因：这一页刚才没装上的、清单里的失败原因 */
    reason: pluginReason(p, ui.failed[p.id]),
    /** 中栏的行上写的原因：只有这一页刚才拨开关没装上的 */
    failure: rowFailure(p, ui.failed[p.id]),
  };
}

/** 状态的字：只在不寻常时写；转圈是正在安装，警示的点是失败 */
function PluginMark({ p }: { p: SettingsPlugin }) {
  const { st } = usePluginView(p);
  if (!st.text && !st.spin) return null;
  return (
    <span className="st-mark" data-warn={st.warn ? '' : undefined}>
      {st.spin && <Spinner tone="dim" />}
      {st.warn && <Dot tone="warning" />}
      {st.text}
    </span>
  );
}

/** 「已安装」的开关 */
function PluginSwitch({ p }: { p: SettingsPlugin }) {
  const { st, busy } = usePluginView(p);
  const down = useLinkPhase() === 'down';
  return (
    <span className="st-sw">
      <Switch
        checked={st.on}
        disabled={st.locked || down}
        aria-disabled={busy || undefined}
        aria-busy={busy || undefined}
        aria-label={`安装${pluginTitle(p)}`}
        onChange={(on) => void togglePlugin(p, on)}
      />
    </span>
  );
}

/* ---------- 中栏 ---------- */

function PluginRow({ p }: { p: SettingsPlugin }) {
  const pick = usePick({ t: 'plugin', id: p.id });
  const { failure } = usePluginView(p);
  return (
    <SetRow
      role="listitem"
      className="set-pickrow set-swrow"
      name={
        <>
          {pluginTitle(p)}
          {p.title !== undefined && <Code>{p.name}</Code>}
          {p.source === 'data' && <Tag>{sourceText(p.source)}</Tag>}
        </>
      }
      desc={
        p.description || failure ? (
          <>
            {p.description}
            {failure && (
              <div className="st-prow-reason">
                <ErrLine>{failure}</ErrLine>
              </div>
            )}
          </>
        ) : undefined
      }
      selected={pick.picked}
      onName={pick.onPick}
      data-pick={pick.mark}
    >
      <PluginMark p={p} />
      <PluginSwitch p={p} />
    </SetRow>
  );
}

/** 设置文件里留着的设置：一行，右边写一共几项 */
function KeptRow() {
  const { kept } = useSettings();
  const pick = usePick({ t: 'kept' });
  return (
    <SetRow
      role="listitem"
      className="set-pickrow set-swrow"
      name={KEPT_TITLE}
      desc="没有对应的插件或设置项，原样保留，不生效。"
      selected={pick.picked}
      onName={pick.onPick}
      data-pick={pick.mark}
    >
      <span className="st-reqs">{keptTotal(kept)} 项</span>
    </SetRow>
  );
}

/** 「插件」一节（在「工具」「服务」前面）：没有插件、也没有留着的设置时整节不出 */
export function PluginsSection() {
  const { plugins, kept } = useSettings();
  if (!plugins.length && !kept.length) return null;
  return (
    <SecBlock title="插件">
      <div className="set-rows" role="list" aria-label="插件">
        {plugins.map((p) => (
          <PluginRow key={p.id} p={p} />
        ))}
        {kept.length > 0 && <KeptRow />}
      </div>
    </SecBlock>
  );
}

/* ---------- 右栏：一个插件 ---------- */

/** 跳到右栏里的另一项（一组工具、一个服务）：整行能点的一行，名称后面的箭头 */
function JumpRow({ name, sel }: { name: ReactNode; sel: Sel | undefined }) {
  return (
    <SetRow className="set-pickrow" name={name} onName={sel ? () => openDetail(sel) : undefined} />
  );
}

/** 运行中的插件注册的东西：工具（点了跳到那一组）、服务（点了跳到那个服务）、指令、用到的核心服务模块 */
function Registered({ p }: { p: SettingsPlugin }) {
  const data = useToolsData();
  const r = shownRegistered(p, usePluginsUi().ran[p.id]);
  if (!r) return null;
  return (
    <>
      {r.tools.length > 0 && (
        <DSection title="工具">
          <div className="set-rows">
            {r.tools.map((name) => {
              const tool = data.tools.find((t) => t.name === name);
              const group = groupOfTool(data.groups, name);
              return (
                <JumpRow
                  key={name}
                  name={
                    <>
                      {tool?.title ?? name}
                      <Code>{name}</Code>
                    </>
                  }
                  sel={group ? { t: 'tool', id: group.id } : undefined}
                />
              );
            })}
          </div>
        </DSection>
      )}
      {r.services.length > 0 && (
        <DSection title="服务">
          <div className="set-rows">
            {r.services.map((name) => {
              const svc = data.services.find((x) => x.name === name);
              return (
                <JumpRow
                  key={name}
                  name={
                    <>
                      {svc?.title ?? name}
                      <Code>{name}</Code>
                    </>
                  }
                  sel={svc ? { t: 'service', name } : undefined}
                />
              );
            })}
          </div>
        </DSection>
      )}
      {r.commands.length > 0 && (
        <DSection title="指令">
          <div className="set-rows">
            {r.commands.map((c) => (
              <SetRow key={c.name} name={<Code>{`/${c.name}`}</Code>} desc={c.description} />
            ))}
          </div>
        </DSection>
      )}
      {r.modules.length > 0 && (
        <DSection title="用到的核心服务模块">
          <div className="st-chips">
            {r.modules.map((m) => (
              <Code key={m}>{m}</Code>
            ))}
          </div>
        </DSection>
      )}
    </>
  );
}

/**
 * 保存：属于服务的凭据的草稿，一个服务一个服务地送（各自一起成败）；都成了，底部提示一句。没成功的那个服务，焦点带到有原因的那一项，
 * 后面的不送
 */
async function applyPluginCreds(p: SettingsPlugin, services: readonly string[]) {
  let saved = false;
  let disabled = false;
  for (const service of services) {
    if (svcDraftCount(service) === 0) continue;
    const out = await applyService(service);
    if (!out) continue;
    if (out.ok) {
      saved = true;
      if (!out.enabled) disabled = true;
      continue;
    }
    const first = Object.keys(serviceCreds.get().by[service]?.errors ?? {})[0];
    if (first) {
      document
        .querySelector<HTMLElement>(
          `[data-key="${first}"] .ll-setrow-ctl :is(input, textarea, button)`,
        )
        ?.focus();
    }
    return;
  }
  // 提示同服务右栏：服务停用着写「启用服务后生效」；插件没在运行（保存期间被卸了）时写「安装插件后生效」
  if (!saved) return;
  const now = settings.get().plugins.find((x) => x.id === p.id) ?? p;
  toast(
    !isRunning(now) ? '已保存，安装插件后生效' : disabled ? '已保存，启用服务后生效' : '已保存',
  );
}

/** Ctrl+S：右栏开着的插件有服务的凭据草稿时保存它们 */
export function savePluginCreds(id: string) {
  const { plugins, items } = settings.get();
  const p = plugins.find((x) => x.id === id);
  if (!p) return Promise.resolve();
  return applyPluginCreds(
    p,
    pluginItems(p, items).byService.map((g) => g.service),
  );
}

export function PluginDetail({ id }: { id: string }) {
  const p = useSettings().plugins.find((x) => x.id === id);
  return p ? <PluginBody p={p} /> : null;
}

function PluginBody({ p }: { p: SettingsPlugin }) {
  const s = useSettings();
  const data = useToolsData();
  const by = useStore(serviceCreds, (x) => x.by);
  const down = useLinkPhase() === 'down';
  const ui = usePluginsUi();
  const { reason } = usePluginView(p);
  const { plain, byService, params } = pluginItems(p, s.items);
  const services = byService.map((g) => g.service);
  const n = services.reduce((sum, name) => sum + svcDraftCount(name), 0);
  const applying = services.some((name) => by[name]?.applying);
  // 只有一个服务有凭据时，操作条上带「测试」和结果（同服务的右栏）；几个服务时各在自己那一节的标题旁测试
  const one = services.length === 1 ? by[services[0]] : undefined;
  const oneService =
    services.length === 1 ? data.services.find((x) => x.name === services[0]) : undefined;
  const failed = services.map((name) => by[name]?.foot).find((f) => f != null);
  const foot = failed ? footText(failed) : undefined;
  const group = data.groups.find((g) => g.plugin === p.name);
  const note = registeredNote(p, ui.ran[p.id]);
  return (
    <DetailShell
      title={pluginTitle(p)}
      tag={
        <span className="set-dtags">
          {p.title !== undefined && <Code>{p.name}</Code>}
          <span className="st-from">{sourceText(p.source)}</span>
        </span>
      }
      extra={
        <span className="set-dtags">
          <PluginMark p={p} />
          <PluginSwitch p={p} />
        </span>
      }
      bar={
        <DetailBar
          on={n > 0}
          label="未保存的修改"
          tone={foot || (one && probeBad(one.probe)) ? 'danger' : undefined}
        >
          {oneService?.testable && (
            <Button
              size="sm"
              disabled={down}
              aria-disabled={one?.probe.phase === 'busy' || applying || undefined}
              onClick={() => void probeService(oneService.name)}
            >
              测试
            </Button>
          )}
          <span className="st-bar-note" data-tone={foot ? 'danger' : undefined} role="status">
            {foot ?? (one ? <ProbeNote p={one.probe} /> : null)}
          </span>
          <span className="st-bar-btns">
            <Button
              variant="ghost"
              aria-disabled={applying || undefined}
              onClick={() => services.forEach(dropCredDrafts)}
            >
              放弃
            </Button>
            <Button
              variant="primary"
              disabled={down}
              aria-disabled={applying || undefined}
              title="Ctrl+S"
              onClick={() => void applyPluginCreds(p, services)}
            >
              {applying ? '保存中…' : `保存 ${n} 项修改`}
            </Button>
          </span>
        </DetailBar>
      }
    >
      {p.description && <p className="set-about-desc">{p.description}</p>}
      {reason && (
        <div className="st-reason">
          <ErrLine>{reason}</ErrLine>
        </div>
      )}
      <CredsSection creds={plain} probeT={group ? groupProbeTool(group, data) : undefined} />
      {byService.map((g) => {
        const service = data.services.find((x) => x.name === g.service);
        return (
          <ServiceCredsSection
            key={g.service}
            service={service ?? { name: g.service, testable: false }}
            title={serviceCredsTitle(
              plain.length === 0 && byService.length === 1,
              service?.title ?? g.service,
            )}
          />
        );
      })}
      {params.length > 0 && (
        <DSection title="参数">
          <div className="set-rows">
            {params.map((i) => (
              <SettingRow key={i.name} f={fieldOfItem(i)} plain />
            ))}
          </div>
        </DSection>
      )}
      <Registered p={p} />
      {note && <p className="st-desc">{note}</p>}
    </DetailShell>
  );
}

/* ---------- 右栏：设置文件中保留的设置 ---------- */

function KeptEntry({ k }: { k: SettingsKept }) {
  const ui = usePluginsUi();
  const down = useLinkPhase() === 'down';
  const busy = ui.forgetBusy === keptId(k);
  return (
    <SetRow
      name={k.block === undefined ? keptName(k) : <Code>{keptName(k)}</Code>}
      desc={
        <>
          {KEPT_REASON[k.reason]} · {k.keys.length} 项
          <div className="st-chips st-chips-keys">
            {k.keys.map((name) => (
              <Code key={name}>{name}</Code>
            ))}
          </div>
        </>
      }
    >
      <Button
        size="sm"
        disabled={down}
        aria-disabled={busy || undefined}
        aria-label={`删除${keptName(k)}保留的设置`}
        data-forget=""
        onClick={() => askForget(k)}
      >
        删除
      </Button>
    </SetRow>
  );
}

export function KeptDetail() {
  const { kept } = useSettings();
  return (
    <DetailShell title={KEPT_TITLE}>
      <p className="set-about-desc">{KEPT_NOTE}</p>
      <div className="set-rows">
        {kept.map((k) => (
          <KeptEntry key={keptId(k)} k={k} />
        ))}
      </div>
    </DetailShell>
  );
}

/* ---------- 确认框：卸载、删除留着的设置 ---------- */

/**
 * 删掉一处留着的设置以后：被点的「删除」随这一处卸掉，焦点落到 body。等确认框收完，焦点还在 body 上就带到原处的下一个「删除」
 * （删的是最后一处就带到上一个）；一处都没有了（右栏随之关掉）带到主栏第一行的名称
 */
function focusAfterForget(at: number) {
  const t0 = performance.now();
  const step = () => {
    if (document.querySelector('.ll-dialog') && performance.now() - t0 < 1000) {
      requestAnimationFrame(step);
      return;
    }
    if (document.activeElement && document.activeElement !== document.body) return;
    const dels = [...document.querySelectorAll<HTMLElement>('[data-forget]')];
    const row = document.querySelector<HTMLElement>('.ll-col[data-side="main"] [data-pick]');
    (
      dels[Math.min(at, dels.length - 1)] ??
      (row?.matches('button') ? row : row?.querySelector<HTMLElement>('button.ll-setname'))
    )?.focus();
  };
  requestAnimationFrame(step);
}

/** 卸载、删除留着的设置前的确认框（窗体的光取设置部件此刻的颜色）：关的动画期间对象可能已经没有，文字留着上一次的 */
export function PluginDialogs() {
  const { uninstalling, forgetting } = usePluginsUi();
  const { plugins, services, kept } = useSettings();
  const def = getDef('settings');
  const hue = def ? hueOf(def) : undefined;
  const p = uninstalling ? plugins.find((x) => x.id === uninstalling) : undefined;
  const k = forgetting ? kept.find((x) => keptId(x) === forgetting) : undefined;
  const pText = useRef({ title: '', description: '' });
  const kText = useRef({ title: '', description: '' });
  if (p) pText.current = uninstallText(p, services);
  if (k) kText.current = forgetText(k);
  return (
    <>
      <ConfirmDialog
        hue={hue}
        open={!!p}
        onOpenChange={(o) => {
          if (!o) cancelUninstall();
        }}
        title={pText.current.title}
        description={pText.current.description}
        confirmLabel="卸载"
        cancelLabel="返回"
        tone="danger"
        onConfirm={() => {
          if (uninstalling) void confirmUninstall(uninstalling);
        }}
      />
      <ConfirmDialog
        hue={hue}
        open={!!k}
        onOpenChange={(o) => {
          if (!o) cancelForget();
        }}
        title={kText.current.title}
        description={kText.current.description}
        confirmLabel="删除"
        cancelLabel="返回"
        tone="danger"
        onConfirm={() => {
          if (!k) return;
          const name = keptName(k);
          const at = kept.findIndex((x) => keptId(x) === keptId(k));
          void confirmForget(k).then((reason) => {
            if (reason === null) {
              toast(`已删除：${name}`);
              focusAfterForget(at);
            } else if (typeof reason === 'string') toast(reason);
          });
        }}
      />
    </>
  );
}
