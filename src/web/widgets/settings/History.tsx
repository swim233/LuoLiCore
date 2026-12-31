import { useEffect } from 'react';
import { Button, ConfirmButton, Dot, Spinner, Tag } from '@luoli/ui/controls';
import { Input, PasswordInput } from '@luoli/ui/forms';
import type { SettingsToolGroup } from '../../../server/types';
import {
  applyHistory,
  blurHistory,
  dropHistoryDrafts,
  dropHistoryKeyDraft,
  focusHistory,
  history,
  probeHistory,
  refreshHistoryStatus,
  setHistoryDraft,
  startHistoryKeyEdit,
  useHistory,
} from '../../model/history';
import {
  EMB_KEY,
  defaultPrefix,
  historyDrafted,
  historyProbeText,
  historyStatusLine,
  isHistoryDraft,
  isPrefix,
  keyIsSet,
  prefixKind,
  storedText,
} from '../../model/history-rules';
import type { HistoryName } from '../../model/history-rules';
import { useLinkPhase } from '../../model/link';
import { useSettings } from '../../model/settings';
import { problemText } from '../../model/settings-rules';
import { toast } from '../../state/ui';
import { DSection } from './Detail';
import { ErrLine, RowShell } from './rows';
import { HISTORY_FIELDS, HISTORY_SECTION } from './schema';
import type { FieldDef } from './schema';

/* 「工具与服务」里「历史消息」一组的右栏，除了两个工具的开关（ToolDetail.tsx 的通用部分）以外的两块：
   小节「语义检索」（向量服务的五项：接口地址、模型、API key、查询前缀、文档前缀，底下「测试连接」和「放弃」「应用」）和索引的状态一行。
   做法同模型来源接口的草稿（SourceDetail.tsx）：改了的先是草稿（那一行标「未保存」），「应用」时五项一起送、一起成败；
   「测试连接」用有草稿的地址、模型、API key 请求一次，不保存；「放弃」丢掉五项的草稿。右栏窄，每一行的输入占满名称下面一整行。
   两个前缀：值是默认的时候输入框里是默认的前缀、旁边标「默认」；清空是不加前缀，输入框空着、提示「不加前缀」；不是默认的有「恢复默认」。
   草稿和请求的状态在 model/history.ts，纯逻辑在 model/history-rules.ts。字是用户审过的（.grill/history-search/final.md「面板上的字」）。 */

/** 点完「放弃」「恢复默认」以后，焦点回到那一行的控件（不然键盘用户的焦点落到页面上） */
const refocus = (id: string) => window.setTimeout(() => document.getElementById(id)?.focus(), 0);

/** 把焦点放到某一项的输入框（自己先查不过时，带用户去改） */
const focusField = (name: HistoryName) =>
  document
    .querySelector<HTMLElement>(`[data-key="${name}"] .ll-setrow-ctl :is(input, textarea, button)`)
    ?.focus();

/** 应用：成功后 API key 替换、清除了给一句提示（别的项的草稿消失、状态一行重取，不另外提示） */
export async function applyHistoryDrafts() {
  const out = await applyHistory();
  if (!out) return;
  if (!out.ok) {
    if (out.focus) focusField(out.focus);
    return;
  }
  if (out.key) toast(out.key === 'replaced' ? '已替换：API key' : '已清除：API key');
}

/** 地址、模型、两个前缀：输入框里是草稿（没有草稿是存着的值）。两个前缀另有「默认」「恢复默认」，空着时提示「不加前缀」 */
function TextRow({ f, name }: { f: FieldDef; name: Exclude<HistoryName, typeof EMB_KEY> }) {
  const s = useSettings();
  const h = useHistory();
  const disabled = useLinkPhase() === 'down' || h.applying;
  const item = s.items[name];
  const text = name in h.drafts ? ((h.drafts[name] as string | undefined) ?? '') : storedText(item);
  const dirty = isHistoryDraft(name, h.drafts, s.items);
  const problem = h.errors[name];
  const id = 'st-' + name;
  const prefix = isPrefix(name);
  const kind = prefix ? prefixKind(text, item) : undefined;
  // 输入框带着焦点被拿掉（切分组、关全屏）时不会有失焦事件：补上，不然「正在输入」的标记留着
  useEffect(
    () => () => {
      if (history.get().focused === name) blurHistory(name);
    },
    [name],
  );
  return (
    <RowShell
      dataKey={name}
      wide
      changed={item?.source === 'file'}
      label={f.label}
      desc={f.desc}
      state={
        <>
          {dirty && <Tag tone="accent">未保存</Tag>}
          {kind === 'default' && <Tag>默认</Tag>}
          {prefix && kind !== 'default' && (
            <Button
              size="xs"
              variant="ghost"
              disabled={disabled}
              onClick={() => {
                setHistoryDraft(name, defaultPrefix(item));
                refocus(id);
              }}
            >
              恢复默认
            </Button>
          )}
        </>
      }
      error={problem ? problemText(problem, f.label) : undefined}
    >
      <Input
        id={id}
        className="st-grow"
        aria-label={f.label}
        inputClassName={f.mono ? 'st-mono' : undefined}
        value={text}
        disabled={disabled}
        placeholder={prefix ? '不加前缀' : f.placeholder}
        invalid={!!problem}
        spellCheck={false}
        onValueChange={(t) => setHistoryDraft(name, t)}
        onFocus={() => focusHistory(name)}
        onBlur={() => blurHistory(name)}
      />
    </RowShell>
  );
}

/**
 * API key（可选）：只显示有没有设置；替换（输入后进草稿，密码框）、清除（点两次，点了以后这一行写「保存后清除」，应用时才清除，能撤销）。
 * 存下以后任何地方都不显示它
 */
function KeyRow({ f }: { f: FieldDef }) {
  const s = useSettings();
  const h = useHistory();
  const disabled = useLinkPhase() === 'down' || h.applying;
  const item = s.items[EMB_KEY];
  const set = keyIsSet(item);
  const draft = h.drafts[EMB_KEY];
  const dirty = isHistoryDraft(EMB_KEY, h.drafts, s.items);
  const problem = h.errors[EMB_KEY];
  const id = 'st-' + EMB_KEY;
  const cancel = () => {
    dropHistoryKeyDraft();
    refocus(id);
  };
  let body;
  let shown = false;
  if (draft === null) {
    body = (
      <div className="st-secret">
        <span className="st-secret-note">保存后清除</span>
        <Button size="sm" variant="ghost" disabled={disabled} onClick={cancel}>
          撤销
        </Button>
      </div>
    );
  } else if (typeof draft === 'string') {
    body = (
      <div className="st-credbox">
        <PasswordInput
          id={id}
          autoFocus
          value={draft}
          disabled={disabled}
          placeholder="粘贴新的值"
          invalid={!!problem}
          aria-label={f.label}
          onValueChange={(t) => setHistoryDraft(EMB_KEY, t)}
          onKeyDown={(ev) => {
            if (ev.key === 'Escape') {
              ev.stopPropagation();
              cancel();
            }
          }}
        />
        <Button variant="ghost" size="lg" disabled={disabled} onClick={cancel}>
          放弃
        </Button>
      </div>
    );
  } else {
    shown = true;
    body = (
      <div className="st-secret">
        {set && (
          <span className="set-mask" aria-hidden="true">
            ••••••••••••
          </span>
        )}
        {/* 钮不接行上的 <label for>（会把钮的名字换成「API key」）：名字自己写成「替换 API key」 */}
        <Button
          size="sm"
          id={id}
          aria-label={`${set ? '替换' : '设置'} ${f.label}`}
          disabled={disabled}
          onClick={startHistoryKeyEdit}
        >
          {set ? '替换' : '设置'}
        </Button>
        {set && (
          <ConfirmButton
            size="sm"
            armedLabel="再点一次清除"
            disabled={disabled}
            onConfirm={() => setHistoryDraft(EMB_KEY, null)}
          >
            清除
          </ConfirmButton>
        )}
      </div>
    );
  }
  return (
    <RowShell
      dataKey={EMB_KEY}
      wide
      changed={item?.source === 'file'}
      label={f.label}
      desc={f.desc}
      state={
        <>
          {dirty && <Tag tone="accent">未保存</Tag>}
          {shown && (set ? <Tag>已设置</Tag> : <Tag>未设置</Tag>)}
        </>
      }
      error={problem ? problemText(problem, f.label) : undefined}
    >
      {body}
    </RowShell>
  );
}

/** 测试连接旁边的一句：没测过时写一句提示（同「模型」页），请求中、通了、不通写结果 */
function ProbeNote({ drafted }: { drafted: boolean }) {
  const { probe } = useHistory();
  if (probe.phase === 'busy') {
    return (
      <>
        <Spinner tone="accent" /> 正在请求…
      </>
    );
  }
  const text = historyProbeText(probe);
  if (text !== undefined) {
    return (
      <>
        <Dot tone={probe.phase === 'ok' ? 'ok' : 'danger'} /> {text}
      </>
    );
  }
  return (
    <>{drafted ? '以当前填写的值请求一次，不保存。' : '请求一次，确认接口、key 与模型可用。'}</>
  );
}

/** 底下的操作：测试连接加它的结果；有草稿时「放弃」「应用」 */
function Actions() {
  const s = useSettings();
  const h = useHistory();
  const down = useLinkPhase() === 'down';
  const n = historyDrafted(h.drafts, s.items).length;
  return (
    <>
      <div className="st-hact">
        <div className="st-testrow">
          <Button
            aria-disabled={h.probe.phase === 'busy' || h.applying || down || undefined}
            onClick={() => void probeHistory().then((bad) => bad && focusField(bad))}
          >
            测试连接
          </Button>
          <span
            className="st-probe-note"
            data-tone={h.probe.phase === 'fail' ? 'danger' : undefined}
            role="status"
          >
            <ProbeNote drafted={n > 0} />
          </span>
        </div>
        {n > 0 && (
          <div className="st-hbtns">
            <Button
              variant="ghost"
              aria-disabled={h.applying || undefined}
              onClick={dropHistoryDrafts}
            >
              放弃
            </Button>
            <Button
              variant="primary"
              aria-disabled={h.applying || down || undefined}
              aria-busy={h.applying || undefined}
              title="Ctrl+S"
              onClick={() => void applyHistoryDrafts()}
            >
              应用
            </Button>
          </div>
        )}
      </div>
      {h.footError && (
        <div className="set-footerr">
          <ErrLine>{problemText(h.footError, '')}</ErrLine>
        </div>
      )}
    </>
  );
}

/** 索引的状态一行：已索引多少条消息、片段的情况（就绪、未启用、正在计算、不可用）；检索库打不开时写不可用的原因。读不到状态时不写 */
function StatusLine({ unavailable }: { unavailable: boolean }) {
  const { status } = useHistory();
  const line = historyStatusLine(status, unavailable);
  if (!line) return null;
  return (
    <p className="st-hstatus">
      <span className="st-probe-note" role="status">
        {line.tone === 'busy' ? (
          <Spinner tone="accent" />
        ) : (
          <Dot tone={line.tone === 'ok' ? 'ok' : line.tone === 'warn' ? 'warn' : undefined} />
        )}
        {line.text}
      </span>
    </p>
  );
}

/** 状态是「正在计算」时隔多久重取一次（毫秒） */
const POLL_MS = 3000;

/**
 * 状态是「正在计算」时每隔几秒重取一次，算完（状态变了）、右栏关掉、换了组、连不上核心服务时停下；别的状态不轮询。
 * 一次取完才排下一次（取得慢时不叠着发）
 */
function useStatusPolling(unavailable: boolean) {
  const { status } = useHistory();
  const down = useLinkPhase() === 'down';
  const computing =
    !unavailable && status?.available === true && status.vectors.state === 'computing';
  useEffect(() => {
    if (!computing || down) return;
    let stopped = false;
    let timer: number | undefined;
    const tick = async () => {
      await refreshHistoryStatus();
      if (!stopped) timer = window.setTimeout(() => void tick(), POLL_MS);
    };
    timer = window.setTimeout(() => void tick(), POLL_MS);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [computing, down]);
}

/** 「历史消息」一组右栏里工具的开关下面的两块：索引的状态一行和小节「语义检索」。打开这一组时取一次状态，正在计算时隔几秒再取 */
export function HistoryDetail({ g }: { g: SettingsToolGroup }) {
  const s = useSettings();
  useEffect(() => void refreshHistoryStatus(), []);
  useStatusPolling(!!g.unavailable);
  // 核心服务没给这五项（版本旧）的不显示
  const fields = HISTORY_FIELDS.filter((f) => f.name in s.items);
  return (
    <>
      <StatusLine unavailable={!!g.unavailable} />
      {fields.length > 0 && (
        <DSection title={HISTORY_SECTION}>
          <div className="set-rows">
            {fields.map((f) =>
              f.name === EMB_KEY ? (
                <KeyRow key={f.name} f={f} />
              ) : (
                <TextRow key={f.name} f={f} name={f.name as Exclude<HistoryName, typeof EMB_KEY>} />
              ),
            )}
          </div>
          <Actions />
        </DSection>
      )}
    </>
  );
}
