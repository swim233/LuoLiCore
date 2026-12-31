import { useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import {
  Button,
  Chevron,
  Code,
  ConfirmButton,
  Dot,
  Fold,
  Meter,
  Spinner,
  Switch,
  Tag,
} from '@luoli/ui/controls';
import { Input, PasswordInput, Textarea } from '@luoli/ui/forms';
import type {
  SettingItem,
  SettingsService,
  SettingsTool,
  SettingsToolGroup,
} from '../../../server/types';
import {
  credIsSet,
  credProblemText,
  fileNote,
  footText,
  isCredDraft,
  probeBad,
  probeNote,
  quotaNote,
} from '../../model/creds-rules';
import type { ProbeState } from '../../model/creds-rules';
import { useLinkPhase } from '../../model/link';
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
import { isValueItem } from '../../model/settings-rules';
import {
  clearToolCred,
  dropToolCred,
  probeTool,
  saveToolCred,
  setToolCred,
  startToolCred,
  useToolCreds,
} from '../../model/tool-creds';
import {
  toggleGroup,
  toggleService,
  toggleTool,
  useToolsData,
  useToolsUi,
} from '../../model/tools';
import {
  callsLine,
  fieldOfItem,
  groupCredentials,
  groupParams,
  groupProbeTool,
  groupQuotas,
  groupStatus,
  groupTools,
  monitorLine,
  serviceItems,
  serviceQuota,
  serviceStatus,
  toolSwitch,
  toolSwitchName,
} from '../../model/tools-rules';
import type { QuotaView } from '../../model/tools-rules';
import { SetRow } from '@luoli/ui/layout';
import { toast } from '../../state/ui';
import { DSection, DetailBar, DetailShell } from './Detail';
import { FromPlugin } from './FromPlugin';
import { HistoryDetail } from './History';
import { MemorySharingSection } from './MemorySharing';
import { RowShell, SettingRow } from './rows';
import { HISTORY_GROUP, TOOL_GROUP_FIELDS } from './schema';

/* 「工具与服务」的右栏：一组工具、一个服务（ADR-0023）。中栏的行在 Tools.tsx，数据和操作在 model/tools.ts、service-creds.ts、tool-creds.ts，
   纯逻辑在 tools-rules.ts、creds-rules.ts。一切照接口给的画：不认具体的插件名、服务名、工具名。
   开关一拨马上存（存的时候旁边转圈，没存进去时底部的提示写原因）；一组工具的凭据（在线搜索的 API key）保存、清除也是马上送出；
   一个服务的凭据都是草稿，底下的操作条「保存」时一起送。 */

/** 开关没存进去时底部的提示（返回的是原因；'confirm' 是停用的确认框开了，什么都不用说） */
const failToast = (reason: string | null | undefined) => {
  if (typeof reason === 'string' && reason !== 'confirm') toast(reason);
};

/* ---------- 小零件 ---------- */

/** 状态的字：只在不寻常时写 */
export function Mark({ text, warn }: { text?: string; warn?: boolean }) {
  if (!text) return null;
  return (
    <span className="st-mark" data-warn={warn ? '' : undefined}>
      {warn && <Dot tone="warn" />}
      {text}
    </span>
  );
}

/** 一组的开关：中栏、右栏标题行是同一个状态 */
export function GroupSwitch({ g }: { g: SettingsToolGroup }) {
  const data = useToolsData();
  const ui = useToolsUi();
  const down = useLinkPhase() === 'down';
  const st = groupStatus(g, data);
  const busy = !!ui.busy['g:' + g.id];
  return (
    <span className="st-sw">
      {busy && <Spinner tone="dim" />}
      <Switch
        checked={st.on}
        disabled={st.locked || down}
        aria-disabled={busy || undefined}
        aria-busy={busy || undefined}
        aria-label={g.title}
        onChange={(on) => void toggleGroup(g, on).then(failToast)}
      />
    </span>
  );
}

/** 一个服务的开关：开是马上送，关有监听任务在用时先过确认框（在 Settings.tsx） */
export function ServiceSwitch({ s }: { s: SettingsService }) {
  const data = useToolsData();
  const ui = useToolsUi();
  const down = useLinkPhase() === 'down';
  const st = serviceStatus(s, data);
  const busy = !!ui.busy['s:' + s.name];
  return (
    <span className="st-sw">
      {busy && <Spinner tone="dim" />}
      <Switch
        checked={st.on}
        disabled={st.locked || down}
        aria-disabled={busy || undefined}
        aria-busy={busy || undefined}
        aria-label={`启用${s.title}`}
        onChange={(on) => void toggleService(s, on).then(failToast)}
      />
    </span>
  );
}

/** 用量条：「今日搜索  12 / 50」（超过上限时条画满，数照实写） */
function Usage({ q }: { q: QuotaView }) {
  return (
    <div className="st-usage st-dusage">
      <span>{q.title}</span>
      <Meter value={q.ratio} label={q.title} />
      <span className="st-usage-n">{q.text}</span>
    </div>
  );
}

/** 测试的结果：请求中转圈，通、不通带点 */
export function ProbeNote({ p }: { p: ProbeState }) {
  const text = probeNote(p);
  if (!text) return null;
  return (
    <span className="st-probe-note" data-tone={probeBad(p) ? 'danger' : undefined} role="status">
      {p.phase === 'busy' ? (
        <Spinner tone="accent" />
      ) : (
        <Dot tone={probeBad(p) ? 'danger' : 'ok'} />
      )}
      {text}
    </span>
  );
}

/** 点完「放弃」以后焦点回到那一行的钮（不然键盘用户的焦点落到页面上） */
const refocus = (id: string) => window.setTimeout(() => document.getElementById(id)?.focus(), 0);

/** 存完以后把焦点还回来：焦点落到 body（存的期间输入框、钮是禁用的，或者被换掉了）才还；用户已经去了别处的不抢 */
const refocusLost = (id: string) =>
  window.setTimeout(() => {
    const now = document.activeElement;
    if (!now || now === document.body) document.getElementById(id)?.focus();
  }, 0);

/**
 * 密钥的输入：允许换行的（私钥）是多行输入，否则是密码框。Esc 放弃这一项的输入（不再往外传，不关右栏），
 * 密码框里回车等于「保存」（多行输入里回车是换行）
 */
function SecretBox({
  id,
  item,
  label,
  value,
  placeholder,
  disabled,
  readOnly,
  invalid,
  autoFocus,
  onChange,
  onEnter,
  onEscape,
}: {
  id: string;
  item: SettingItem;
  label: string;
  value: string;
  placeholder: string;
  disabled: boolean;
  /** 正在存：输入框只读，不用 disabled（带着焦点的输入框变成 disabled 时焦点会丢到 body） */
  readOnly?: boolean;
  invalid: boolean;
  autoFocus?: boolean;
  onChange: (text: string) => void;
  onEnter?: () => void;
  onEscape?: () => void;
}) {
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && onEscape) {
      e.stopPropagation();
      onEscape();
    } else if (e.key === 'Enter' && onEnter && !item.multiline) {
      e.preventDefault();
      onEnter();
    }
  };
  return item.multiline ? (
    <Textarea
      id={id}
      autoFocus={autoFocus}
      className="st-pk"
      aria-label={label}
      value={value}
      minRows={4}
      maxRows={8}
      spellCheck={false}
      disabled={disabled}
      readOnly={readOnly}
      invalid={invalid}
      placeholder={placeholder}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={onKeyDown}
    />
  ) : (
    <PasswordInput
      id={id}
      autoFocus={autoFocus}
      className="st-grow"
      aria-label={label}
      value={value}
      disabled={disabled}
      readOnly={readOnly}
      invalid={invalid}
      placeholder={placeholder}
      onValueChange={onChange}
      onKeyDown={onKeyDown}
    />
  );
}

/* ---------- 一组工具的凭据（保存、清除马上送出） ---------- */

/** 一项密钥：未设置是密码框加「保存」；已设置是「已设置」「替换」「清除」，替换展开密码框加「保存」「放弃」 */
function ToolSecretRow({ item, probeFor }: { item: SettingItem; probeFor: string | undefined }) {
  const c = useToolCreds();
  const down = useLinkPhase() === 'down';
  const name = item.name;
  const label = item.title ?? name;
  const set = credIsSet(item);
  const text = c.edits[name];
  const editing = text !== undefined;
  const busy = !!c.busy[name];
  const id = 'st-' + name;
  const input = !set || editing;
  // 存的期间输入框只读、钮用 aria-disabled（不用原生 disabled：带着焦点变成 disabled，焦点会丢到 body）；
  // 存完焦点还回来：成功后密码框换成「替换」钮、清除后换成密码框，原来的元素没了，焦点只能重新放
  const save = async () => {
    const ok = await saveToolCred(name, label, probeFor);
    if (ok === true) toast(`已保存：${label}`);
    if (ok !== undefined) refocusLost(id);
  };
  const clear = async () => {
    const ok = await clearToolCred(name, label, probeFor);
    if (ok === true) toast(`已清除：${label}`);
    if (ok !== undefined) refocusLost(id);
  };
  const cancel = () => {
    dropToolCred(name, probeFor);
    refocus(id);
  };
  const typed = (text ?? '').trim() !== '';
  let body: ReactNode;
  if (input) {
    body = (
      <div className="st-credbox">
        <SecretBox
          id={id}
          item={item}
          label={label}
          autoFocus={set}
          value={text ?? ''}
          placeholder={set ? '粘贴新的值' : `粘贴 ${label}`}
          disabled={down}
          readOnly={busy}
          invalid={!!c.errors[name]}
          onChange={(t) => setToolCred(name, probeFor, t)}
          onEnter={typed ? () => void save() : undefined}
          onEscape={editing ? cancel : undefined}
        />
        <Button
          variant="primary"
          disabled={down || !typed}
          aria-disabled={busy || undefined}
          onClick={() => void save()}
        >
          {busy ? '保存中…' : '保存'}
        </Button>
        {set && (
          <Button
            variant="ghost"
            disabled={down}
            aria-disabled={busy || undefined}
            onClick={cancel}
          >
            放弃
          </Button>
        )}
      </div>
    );
  } else {
    body = (
      <div className="st-secret">
        <span className="set-mask" aria-hidden="true">
          ••••••••••••
        </span>
        <Button
          size="sm"
          id={id}
          disabled={down}
          aria-disabled={busy || undefined}
          aria-label={`替换 ${label}`}
          onClick={() => startToolCred(name)}
        >
          替换
        </Button>
        <ConfirmButton
          size="sm"
          armedLabel="再点一次清除"
          disabled={down}
          aria-disabled={busy || undefined}
          onConfirm={() => void clear()}
        >
          清除
        </ConfirmButton>
      </div>
    );
  }
  return (
    <RowShell
      dataKey={name}
      wide
      label={label}
      desc={item.desc}
      foot={fileNote(item)}
      state={set ? <Tag>已设置</Tag> : <Tag>未设置</Tag>}
      error={c.errors[name]}
    >
      {body}
    </RowShell>
  );
}

/**
 * 一节凭据：一项一行（保存、清除马上送出），下面是「测试」和结果（有可测试的工具才有）。一组工具的右栏、
 * 插件的右栏（插件自己的、不属于哪个服务的凭据）共用
 */
export function CredsSection({
  title = '凭据',
  creds,
  probeT,
}: {
  title?: string;
  creds: SettingItem[];
  probeT: SettingsTool | undefined;
}) {
  const c = useToolCreds();
  const down = useLinkPhase() === 'down';
  if (!creds.length) return null;
  const probe: ProbeState = (probeT && c.probe[probeT.name]) || { phase: 'idle' };
  // 必需的凭据要么存着、要么密码框里有字才能测（测的是框里的）
  const ready = creds.every((i) => credIsSet(i) || (c.edits[i.name] ?? '').trim() !== '');
  const saving = creds.some((i) => c.busy[i.name]);
  return (
    <DSection title={title}>
      <div className="set-rows">
        {creds.map((i) =>
          i.kind === 'secret' ? (
            <ToolSecretRow key={i.name} item={i} probeFor={probeT?.name} />
          ) : (
            // 主机名、各种 ID 可能很长：输入框占满名称下面一行（同服务右栏里的凭据）
            <SettingRow key={i.name} f={{ ...fieldOfItem(i), wide: true }} plain />
          ),
        )}
      </div>
      {probeT && (
        <div className="st-testrow">
          <Button
            size="sm"
            disabled={down || !ready}
            aria-disabled={saving || probe.phase === 'busy' || undefined}
            onClick={() =>
              void probeTool(
                probeT.name,
                creds.map((i) => ({ name: i.name, label: i.title ?? i.name })),
              )
            }
          >
            测试
          </Button>
          <ProbeNote p={probe} />
          {probeT.quota && <span className="st-quota-note">{quotaNote(probeT.quota.title)}</span>}
        </div>
      )}
    </DSection>
  );
}

/** 这一组工具的凭据一节 */
function ToolCreds({ g }: { g: SettingsToolGroup }) {
  const data = useToolsData();
  return <CredsSection creds={groupCredentials(g, data)} probeT={groupProbeTool(g, data)} />;
}

/* ---------- 一组工具 ---------- */

/* 发给模型的说明。worker 开着时创建任务、修改任务另有一份给 worker 的：默认看洛璃的，可换看 */
function Prompt({ own, worker }: { own: string; worker?: string }) {
  const [other, setOther] = useState(false);
  if (worker === undefined) return <pre className="st-prompt">{own}</pre>;
  return (
    <>
      <pre className="st-prompt">{other ? worker : own}</pre>
      <div className="st-prompt-k">
        {other ? '当前为 worker 使用的说明。' : 'worker 使用的说明与此不同。'}
        <Button size="xs" variant="ghost" onClick={() => setOther(!other)}>
          {other ? '查看洛璃的说明' : '查看 worker 的说明'}
        </Button>
      </div>
    </>
  );
}

/** 组里的一个工具：显示名、工具名；组里不止一个工具时各有开关；收着的「发给模型的说明」 */
function ToolLine({
  g,
  tool,
  perItem,
}: {
  g: SettingsToolGroup;
  tool: SettingsTool;
  perItem: boolean;
}) {
  const data = useToolsData();
  const ui = useToolsUi();
  const down = useLinkPhase() === 'down';
  const sw = toolSwitch(g, data, tool);
  const busy = !!ui.busy['t:' + tool.name];
  const hasSwitch = perItem && toolSwitchName(data.items, tool.name) !== undefined;
  return (
    <SetRow
      className="set-tline"
      name={
        <>
          {tool.title}
          <Code>{tool.name}</Code>
        </>
      }
      desc={
        tool.description !== undefined ? (
          <Fold
            headClassName="st-fold-h"
            head={
              <>
                <Chevron edge="start" /> 发给模型的说明
              </>
            }
          >
            {tool.sharedDescription === undefined ? (
              <Prompt own={tool.description} worker={tool.workerDescription} />
            ) : (
              <>
                <p className="ms-which">已合并的会话</p>
                <pre className="st-prompt">{tool.sharedDescription}</pre>
                <p className="ms-which">其他会话</p>
                <pre className="st-prompt">{tool.description}</pre>
              </>
            )}
          </Fold>
        ) : undefined
      }
    >
      {hasSwitch && (
        <span className="st-sw">
          {busy && <Spinner tone="dim" />}
          <Switch
            checked={sw.on}
            disabled={sw.locked || down}
            aria-disabled={busy || undefined}
            aria-busy={busy || undefined}
            aria-label={tool.title}
            onChange={(on) => void toggleTool(tool.name, on).then(failToast)}
          />
        </span>
      )}
    </SetRow>
  );
}

export function ToolDetail({ id }: { id: string }) {
  const data = useToolsData();
  const g = data.groups.find((x) => x.id === id);
  if (!g) return null;
  const st = groupStatus(g, data);
  const tools = groupTools(g, data);
  // 核心服务自己的组带的设置项（记忆：切段时整理记忆）在插件的设置项前面；核心服务太旧、没有这一项时不出
  const own = (TOOL_GROUP_FIELDS[g.id] ?? []).filter((f) => isValueItem(data.items[f.name]));
  const params = groupParams(g, data);
  const quotas = groupQuotas(g, data);
  const calls = callsLine(g, data);
  const masterNote = g.master ? MASTER_NOTES[g.master] : undefined;
  return (
    <DetailShell
      title={g.title}
      tag={<FromPlugin plugin={g.plugin} />}
      extra={
        <>
          <Mark text={st.text} warn={st.warn} />
          <GroupSwitch g={g} />
        </>
      }
    >
      {masterNote && <p className="set-about-desc">{masterNote}</p>}
      <DSection title="工具">
        <div className="set-rows">
          {tools.map((t) => (
            <ToolLine key={t.name} g={g} tool={t} perItem={tools.length > 1 || !!g.master} />
          ))}
        </div>
      </DSection>
      {g.id === HISTORY_GROUP && <HistoryDetail g={g} />}
      <ToolCreds g={g} />
      {own.length + params.length > 0 && (
        <DSection title="参数">
          <div className="set-rows">
            {own.map((f) => (
              <SettingRow key={f.name} f={f} plain />
            ))}
            {params.map((i) => (
              <SettingRow key={i.name} f={fieldOfItem(i)} plain />
            ))}
          </div>
        </DSection>
      )}
      {g.id === 'memory' && <MemorySharingSection />}
      {(quotas.length > 0 || calls !== undefined) && (
        <DSection title="用量">
          {quotas.map((q) => (
            <Usage key={q.title} q={q} />
          ))}
          {calls !== undefined && <p className="st-desc st-uline">{calls}</p>}
        </DSection>
      )}
    </DetailShell>
  );
}

/** 有总开关的组（记忆、图像描述生成）标题下面的一句：关掉总开关以后怎样；键是总开关的设置名 */
const MASTER_NOTES: Record<string, string> = {
  LUOLI_MEMORY: '关闭后不再读取和修改记忆，已有的记忆保留。',
  LUOLI_IMAGE_CAPTIONS:
    '关闭后，每次请求都发送图片的原图，不再生成描述，也不提供「查看原图」；已有的描述保留。',
};

/* ---------- 一个服务的凭据（草稿，保存时一起送） ---------- */

/** 一项凭据：不是密钥的输入框里是存着的值，改了就是草稿；密钥「已设置」「未设置」加「替换」（展开输入）、「清除」（保存后清除） */
export function CredRow({ service, item }: { service: string; item: SettingItem }) {
  const st = useServiceCreds(service);
  const down = useLinkPhase() === 'down';
  // 保存中：输入框只读、钮 aria-disabled（原生 disabled 会让带着焦点的元素丢焦点）
  const lock = { disabled: down, 'aria-disabled': st.applying || undefined } as const;
  const ro = { disabled: down, readOnly: st.applying } as const;
  const name = item.name;
  const label = item.title ?? name;
  const draft = st.drafts[name];
  const dirty = isCredDraft(item, draft);
  const problem = st.errors[name];
  const id = 'st-' + name;
  const secret = item.kind === 'secret';
  const set = credIsSet(item);
  const cancel = () => {
    dropCredDraft(service, name);
    refocus(id);
  };
  let body: ReactNode;
  // 右栏窄：名称在上、控件占满下面一行；密钥的「已设置」「未设置」在名称那一行的右边（输入、等着清除时不写）
  const wide = true;
  let shown = false;
  if (secret && draft === null) {
    body = (
      <div className="st-secret">
        <span className="st-secret-note">保存后清除</span>
        <Button size="sm" variant="ghost" {...lock} onClick={cancel}>
          撤销
        </Button>
      </div>
    );
  } else if (secret && typeof draft === 'string') {
    body = (
      <div className="st-credbox">
        <SecretBox
          id={id}
          item={item}
          label={label}
          autoFocus
          value={draft}
          placeholder={item.multiline ? '粘贴内容' : '粘贴新的值'}
          {...ro}
          invalid={!!problem}
          onChange={(t) => setCredDraft(service, name, t)}
          onEscape={cancel}
        />
        <Button variant="ghost" size={item.multiline ? 'sm' : 'lg'} {...lock} onClick={cancel}>
          放弃
        </Button>
      </div>
    );
  } else if (secret) {
    shown = true;
    body = (
      <div className="st-secret">
        {set && (
          <span className="set-mask" aria-hidden="true">
            ••••••••••••
          </span>
        )}
        <Button
          size="sm"
          id={id}
          {...lock}
          aria-label={`${set ? '替换' : '设置'} ${label}`}
          onClick={() => setCredDraft(service, name, '')}
        >
          {set ? '替换' : '设置'}
        </Button>
        {set && (
          <ConfirmButton
            size="sm"
            armedLabel="再点一次清除"
            {...lock}
            onConfirm={() => setCredDraft(service, name, null)}
          >
            清除
          </ConfirmButton>
        )}
      </div>
    );
  } else {
    const stored = typeof item.value === 'string' ? item.value : '';
    const text = typeof draft === 'string' ? draft : stored;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && draft !== undefined) {
        e.stopPropagation();
        dropCredDraft(service, name);
      }
    };
    // 主机名、各种 ID 可能很长：名称在上，输入框占满一行（只有「已设置 · 替换 · 清除」那一行是名称在左、操作在右）
    body = item.multiline ? (
      <Textarea
        id={id}
        className="st-pk"
        aria-label={label}
        value={text}
        minRows={3}
        maxRows={8}
        spellCheck={false}
        {...ro}
        invalid={!!problem}
        placeholder="未设置"
        onChange={(e) => setCredDraft(service, name, e.target.value)}
        onFocus={() => focusCred(service, name)}
        onBlur={() => blurCred(service, name)}
        onKeyDown={onKeyDown}
      />
    ) : (
      <Input
        id={id}
        className="st-grow"
        inputClassName="st-mono"
        aria-label={label}
        value={text}
        spellCheck={false}
        {...ro}
        invalid={!!problem}
        placeholder="未设置"
        onValueChange={(t) => setCredDraft(service, name, t)}
        onFocus={() => focusCred(service, name)}
        onBlur={() => blurCred(service, name)}
        onKeyDown={onKeyDown}
      />
    );
  }
  return (
    <RowShell
      dataKey={name}
      wide={wide}
      label={label}
      foot={fileNote(item)}
      state={
        <>
          {dirty && <Tag tone="accent">未保存</Tag>}
          {shown && (set ? <Tag>已设置</Tag> : <Tag>未设置</Tag>)}
        </>
      }
      error={problem ? credProblemText(problem, label) : undefined}
    >
      {body}
    </RowShell>
  );
}

/** 保存：成功后底部的提示；没成功时焦点带到有原因的那一项 */
export async function applyCreds(service: string) {
  const out = await applyService(service);
  if (!out) return;
  if (out.ok) {
    toast(out.enabled ? '已保存' : '已保存，启用服务后生效');
    return;
  }
  const first = Object.keys(serviceCreds.get().by[service]?.errors ?? {})[0];
  if (first) {
    document
      .querySelector<HTMLElement>(
        `[data-key="${first}"] .ll-setrow-ctl :is(input, textarea, button)`,
      )
      ?.focus();
  }
}

/**
 * 一个服务的凭据一节（草稿，保存在底部的操作条里）：服务的右栏、属于这个服务的插件的右栏共用，同一项在哪里改都是同一份草稿。
 * 服务能测试、没有草稿时，标题右边是「测试」和结果；title 不写是「凭据」
 */
export function ServiceCredsSection({
  service: s,
  title = '凭据',
}: {
  service: Pick<SettingsService, 'name' | 'testable'>;
  title?: string;
}) {
  const st = useServiceCreds(s.name);
  const down = useLinkPhase() === 'down';
  const creds = credItems(s.name);
  if (!creds.length) return null;
  const n = svcDraftCount(s.name);
  return (
    <DSection
      title={title}
      aside={
        s.testable && n === 0 ? (
          <>
            <Button
              size="sm"
              disabled={down}
              aria-disabled={st.probe.phase === 'busy' || st.applying || undefined}
              onClick={() => void probeService(s.name)}
            >
              测试
            </Button>
            <ProbeNote p={st.probe} />
          </>
        ) : undefined
      }
    >
      <div className="set-rows">
        {creds.map((i) => (
          <CredRow key={i.name} service={s.name} item={i} />
        ))}
      </div>
    </DSection>
  );
}

export function ServiceDetail({ name }: { name: string }) {
  const data = useToolsData();
  const s = data.services.find((x) => x.name === name);
  const st = useServiceCreds(name);
  const down = useLinkPhase() === 'down';
  if (!s) return null;
  const status = serviceStatus(s, data);
  const n = svcDraftCount(name);
  const quota = serviceQuota(s, data);
  const limits = [
    ...serviceItems(data.items, name, 'max-requests'),
    ...serviceItems(data.items, name, 'min-interval'),
  ];
  const endpoints = s.endpointList ?? [];
  const monitors = monitorLine(s.monitorTasks);
  const foot = st.foot ? footText(st.foot) : undefined;
  const testable = s.testable;
  return (
    <DetailShell
      title={s.title}
      tag={
        <span className="set-dtags">
          <Code>{s.name}</Code>
          <FromPlugin plugin={s.plugin} />
          <Tag tone={status.tag === '已安装' ? 'accent' : undefined}>{status.tag}</Tag>
        </span>
      }
      extra={<ServiceSwitch s={s} />}
      bar={
        <DetailBar
          on={n > 0}
          label="未保存的修改"
          tone={foot || probeBad(st.probe) ? 'danger' : undefined}
        >
          {testable && (
            <Button
              size="sm"
              disabled={down}
              aria-disabled={st.probe.phase === 'busy' || st.applying || undefined}
              onClick={() => void probeService(name)}
            >
              测试
            </Button>
          )}
          <span className="st-bar-note" data-tone={foot ? 'danger' : undefined} role="status">
            {foot ?? <ProbeNote p={st.probe} />}
          </span>
          <span className="st-bar-btns">
            <Button
              variant="ghost"
              aria-disabled={st.applying || undefined}
              onClick={() => dropCredDrafts(name)}
            >
              放弃
            </Button>
            <Button
              variant="primary"
              disabled={down}
              aria-disabled={st.applying || undefined}
              title="Ctrl+S"
              onClick={() => void applyCreds(name)}
            >
              {st.applying ? '保存中…' : `保存 ${n} 项修改`}
            </Button>
          </span>
        </DetailBar>
      }
    >
      {s.summary && <p className="set-about-desc">{s.summary}</p>}
      {quota && (
        <DSection title="用量">
          <Usage q={quota} />
        </DSection>
      )}
      {limits.length > 0 && (
        <DSection title="限制">
          <div className="set-rows">
            {limits.map((i) => (
              <SettingRow key={i.name} f={fieldOfItem(i)} plain />
            ))}
          </div>
        </DSection>
      )}
      <ServiceCredsSection service={s} />
      {endpoints.length > 0 && (
        <DSection title="接口">
          <ul className="st-eps">
            {endpoints.map((e) => (
              <li key={e.id}>
                <span>{e.title}</span>
                <Code>{e.id}</Code>
              </li>
            ))}
          </ul>
        </DSection>
      )}
      {monitors !== undefined && (
        <DSection title="监听任务">
          <p className="st-desc st-uline">{monitors}</p>
        </DSection>
      )}
    </DetailShell>
  );
}
