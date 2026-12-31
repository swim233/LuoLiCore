import { useEffect } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import { Input, Textarea } from '@luoli/ui/forms';
import { useStore } from '@luoli/ui/store';
import type { SettingItem, SettingsService, SettingsTool } from '../../../server/types';
import {
  credIsSet,
  credProblemText,
  fileNote,
  footText,
  isCredDraft,
  probeNote,
  quotaNote,
} from '../../model/creds-rules';
import { useLinkPhase } from '../../model/link';
import { isRunning, pluginItems } from '../../model/plugins-rules';
import {
  applyService,
  blurCred,
  credItems,
  dropCredDraft,
  dropCredDrafts,
  focusCred,
  probeService,
  serviceCreds,
  setCredDraft,
  svcDraftCount,
  useServiceCreds,
} from '../../model/service-creds';
import { settings, useSettings } from '../../model/settings';
import {
  clearToolCred,
  dropToolCred,
  probeTool,
  saveToolCred,
  setToolCred,
  startToolCred,
  toolCreds,
  useToolCreds,
} from '../../model/tool-creds';
import { fieldOfItem, groupCredentials, groupProbeTool } from '../../model/tools-rules';
import { toast } from '../../state/ui';
import { DraftBar, ProbeLine, Unsaved } from './DraftBar';
import { focusKey, holdFocus } from './focus';
import { ErrText, Field, Mark, SecBlock } from './parts';
import { SettingField } from './rows';
import { SecretBox, secretNote } from './Secret';
import type { SecretDraft } from './Secret';

/* 凭据（ADR-0023）的两种：
   - 一组工具自己的（在线搜索的 API key）：密钥填好以后点「保存」就送出，「清除」点两次马上清除；
   - 一个服务的：都是草稿，点「保存」一起送、一起成败。同一个服务的凭据在它自己和它的插件的详情里是同一份草稿。
   数据和操作在 model/tool-creds.ts、service-creds.ts */

const labelOf = (item: SettingItem) => item.title ?? item.name;
const boxId = (item: SettingItem) => 'st-' + item.name;
const boxOf = (item: SettingItem) => () => document.getElementById(boxId(item));
const typedIn = (text: string | undefined) => (text ?? '').trim() !== '';

/** 密钥名称那一行右边的字 */
function SecretMark({ set, draft }: { set: boolean; draft: SecretDraft }) {
  const text = secretNote(set, draft?.trim() === '' && !set ? undefined : draft);
  if (text === '未保存') return <Unsaved />;
  return text ? <Mark tone={set ? undefined : 'dim'}>{text}</Mark> : null;
}

/* ---------- 一组工具的 ---------- */

/** 保存一项填好的密钥；存好以后输入框换成「替换」，焦点跟过去 */
async function saveSecret(item: SettingItem, probeFor: string | undefined) {
  const label = labelOf(item);
  const give = document.activeElement && holdFocus(document.activeElement, boxOf(item));
  const ok = await saveToolCred(item.name, label, probeFor);
  if (ok) toast(`已保存：${label}`);
  if (ok !== undefined) give?.();
}

async function clearSecret(item: SettingItem, probeFor: string | undefined) {
  const label = labelOf(item);
  const give = document.activeElement && holdFocus(document.activeElement, boxOf(item));
  const ok = await clearToolCred(item.name, label, probeFor);
  if (ok) toast(`已清除：${label}`);
  if (ok !== undefined) give?.();
}

const typedSecrets = (creds: readonly SettingItem[]) =>
  creds.filter((i) => i.kind === 'secret' && typedIn(toolCreds.get().edits[i.name]));

async function saveSecrets(creds: readonly SettingItem[], probeFor: string | undefined) {
  for (const item of typedSecrets(creds)) await saveSecret(item, probeFor);
}

function ToolSecret({ item, probeFor }: { item: SettingItem; probeFor: string | undefined }) {
  const c = useToolCreds();
  const down = useLinkPhase() === 'down';
  const { name } = item;
  const label = labelOf(item);
  const set = credIsSet(item);
  const draft = c.edits[name];
  const problem = c.errors[name];
  const file = fileNote(item);
  return (
    <Field
      dataKey={name}
      label={label}
      note={<SecretMark set={set} draft={draft} />}
      desc={
        item.desc || file ? (
          <>
            {item.desc}
            {file && <span className="set-report">{file}</span>}
          </>
        ) : undefined
      }
      error={problem ? <ErrText>{problem}</ErrText> : undefined}
    >
      <SecretBox
        id={boxId(item)}
        label={label}
        set={set}
        draft={draft}
        open={!set}
        multiline={item.multiline}
        rows={4}
        placeholder={set ? '粘贴新的值' : `粘贴 ${label}`}
        disabled={down}
        busy={!!c.busy[name]}
        invalid={!!problem}
        onDraft={(next) => {
          if (next === null) void clearSecret(item, probeFor);
          else if (next === undefined) dropToolCred(name, probeFor);
          else if (next === '' && draft === undefined) startToolCred(name);
          else setToolCred(name, probeFor, next);
        }}
        onEnter={typedIn(draft) ? () => void saveSecret(item, probeFor) : undefined}
      />
    </Field>
  );
}

/** 一组工具（或者一个插件自己）的凭据，下面是「测试」 */
export function CredsSection({
  creds,
  probeT,
}: {
  creds: SettingItem[];
  probeT: SettingsTool | undefined;
}) {
  const c = useToolCreds();
  const probe = (probeT && c.probe[probeT.name]) || { phase: 'idle' as const };
  // 每一项要么存着、要么密码框里有字才能测（测的是框里的）
  const ready = creds.every((i) => credIsSet(i) || typedIn(c.edits[i.name]));
  return (
    <SecBlock title="凭据">
      {creds.map((i) =>
        i.kind === 'secret' ? (
          <ToolSecret key={i.name} item={i} probeFor={probeT?.name} />
        ) : (
          <SettingField key={i.name} f={fieldOfItem(i)} />
        ),
      )}
      {probeT && (
        <ProbeLine
          label="测试"
          phase={probe.phase}
          saving={creds.some((i) => c.busy[i.name])}
          disabled={!ready}
          onClick={() =>
            void probeTool(
              probeT.name,
              creds.map((i) => ({ name: i.name, label: labelOf(i) })),
            )
          }
        >
          {probeNote(probe) ?? (probeT.quota && quotaNote(probeT.quota.title))}
        </ProbeLine>
      )}
    </SecBlock>
  );
}

/* ---------- 一个服务的 ---------- */

function CredField({ service, item }: { service: string; item: SettingItem }) {
  const st = useServiceCreds(service);
  const down = useLinkPhase() === 'down';
  const { name } = item;
  const label = labelOf(item);
  const draft = st.drafts[name];
  const problem = st.errors[name];
  const set = credIsSet(item);
  // 输入框带着焦点被拿掉（退回去、关窗口）时没有失焦事件：补上，不然「正在输入」的标记留着
  useEffect(
    () => () => {
      if (serviceCreds.get().by[service]?.focused === name) blurCred(service, name);
    },
    [service, name],
  );
  let note: ReactNode;
  let box: ReactNode;
  if (item.kind === 'secret') {
    note = <SecretMark set={set} draft={draft} />;
    box = (
      <SecretBox
        id={boxId(item)}
        label={label}
        set={set}
        draft={draft}
        open={!set}
        multiline={item.multiline}
        rows={4}
        placeholder={item.multiline ? '粘贴内容' : '粘贴新的值'}
        disabled={down}
        busy={st.applying}
        invalid={!!problem}
        onDraft={(next) =>
          next === undefined ? dropCredDraft(service, name) : setCredDraft(service, name, next)
        }
      />
    );
  } else {
    note = isCredDraft(item, draft) ? <Unsaved /> : undefined;
    const common = {
      id: boxId(item),
      'aria-label': label,
      value: draft ?? (typeof item.value === 'string' ? item.value : ''),
      disabled: down,
      readOnly: st.applying,
      invalid: !!problem,
      placeholder: '未设置',
      spellCheck: false,
      onFocus: () => focusCred(service, name),
      onBlur: () => blurCred(service, name),
      onKeyDown: (e: KeyboardEvent) => {
        if (e.key !== 'Escape' || e.nativeEvent.isComposing || draft === undefined) return;
        e.stopPropagation();
        dropCredDraft(service, name);
      },
    };
    box = item.multiline ? (
      <Textarea
        {...common}
        className="set-code"
        minRows={3}
        maxRows={8}
        onChange={(e) => setCredDraft(service, name, e.target.value)}
      />
    ) : (
      <Input {...common} onValueChange={(t) => setCredDraft(service, name, t)} />
    );
  }
  return (
    <Field
      dataKey={name}
      label={label}
      note={note}
      desc={fileNote(item)}
      error={problem ? <ErrText>{credProblemText(problem, label)}</ErrText> : undefined}
    >
      {box}
    </Field>
  );
}

export function ServiceCredsSection({
  service,
  title = '凭据',
}: {
  service: Pick<SettingsService, 'name' | 'testable'>;
  title?: string;
}) {
  const { name } = service;
  const { probe, applying } = useServiceCreds(name);
  const creds = credItems(name);
  if (!creds.length) return null;
  return (
    <SecBlock title={title}>
      {creds.map((i) => (
        <CredField key={i.name} service={name} item={i} />
      ))}
      {service.testable && (
        <ProbeLine
          label="测试"
          phase={probe.phase}
          saving={applying}
          onClick={() => void probeService(name)}
        >
          {probeNote(probe)}
        </ProbeLine>
      )}
    </SecBlock>
  );
}

/** 一个服务一个服务地保存，没成的那个把焦点带到有误的一项，后面的不送。plugin：在它的插件的详情里 */
async function saveServices(services: readonly string[], plugin?: string) {
  let saved = false;
  let disabled = false;
  for (const service of services) {
    if (svcDraftCount(service) === 0) continue;
    const out = await applyService(service);
    if (!out) continue;
    if (!out.ok) {
      const [first] = Object.keys(serviceCreds.get().by[service]?.errors ?? {});
      if (first) focusKey(first);
      return;
    }
    saved = true;
    if (!out.enabled) disabled = true;
  }
  if (!saved) return;
  // 插件可能在保存期间被卸载
  const owner = plugin && settings.get().plugins.find((x) => x.id === plugin);
  toast(
    owner && !isRunning(owner)
      ? '已保存，安装插件后生效'
      : disabled
        ? '已保存，启用服务后生效'
        : '已保存',
  );
}

/* ---------- 保存 ---------- */

/** 底下的保存条：填好的密钥和各个服务的草稿一起算 */
export function CredsBar({
  creds = [],
  probeT,
  services = [],
  plugin,
}: {
  creds?: SettingItem[];
  probeT?: SettingsTool;
  services?: string[];
  plugin?: string;
}) {
  const c = useToolCreds();
  useSettings();
  const by = useStore(serviceCreds, (s) => s.by);
  const drafts = services.flatMap((s) => by[s] ?? []);
  const problem = drafts.map((d) => d.foot).find((f) => f !== null);
  const typed = creds.filter((i) => i.kind === 'secret' && typedIn(c.edits[i.name]));
  return (
    <DraftBar
      n={typed.length + services.reduce((sum, s) => sum + svcDraftCount(s), 0)}
      busy={typed.some((i) => c.busy[i.name]) || drafts.some((d) => d.applying)}
      problem={problem && footText(problem)}
      onDrop={() => {
        for (const i of typed) dropToolCred(i.name, probeT?.name);
        services.forEach(dropCredDrafts);
      }}
      onSave={() =>
        void saveSecrets(creds, probeT?.name).then(() => saveServices(services, plugin))
      }
    />
  );
}

/* Ctrl+S：开着的那一项 */
export const saveServiceCreds = (name: string) => saveServices([name]);

export async function saveGroupCreds(id: string) {
  const { items, tools, toolGroups } = settings.get();
  const group = toolGroups.find((g) => g.id === id);
  if (!group) return;
  await saveSecrets(groupCredentials(group, { items }), groupProbeTool(group, { tools })?.name);
}

export async function savePluginCreds(id: string) {
  const { items, plugins, tools, toolGroups } = settings.get();
  const p = plugins.find((x) => x.id === id);
  if (!p) return;
  const { plain, byService } = pluginItems(p, items);
  const group = toolGroups.find((g) => g.plugin === p.name);
  await saveSecrets(plain, group && groupProbeTool(group, { tools })?.name);
  await saveServices(
    byService.map((g) => g.service),
    id,
  );
}
