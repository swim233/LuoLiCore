import { useEffect } from 'react';
import { Button, Spinner, Tag } from '@luoli/ui/controls';
import { Input } from '@luoli/ui/forms';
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
import { DraftBar, ProbeLine, Unsaved, tryNote } from './DraftBar';
import { focusKey, passFocus } from './focus';
import { ErrText, Field, Mark, SecBlock } from './parts';
import { HISTORY_FIELDS, HISTORY_SECTION } from './schema';
import type { FieldDef } from './schema';
import { SecretBox, secretNote } from './Secret';

/* 「历史消息」一组的「语义检索」：索引的状态、向量服务的五项（都是草稿，点「应用」一起送、一起成败）、测试连接。
   两个前缀清空是不加前缀，不是默认的有「恢复默认」。数据和操作在 model/history.ts，字是审过的 */

type TextName = Exclude<HistoryName, typeof EMB_KEY>;

/** 应用。成功后 API key 替换、清除了说一句；别的项草稿消失、状态重取，不另外说 */
export async function applyHistoryDrafts() {
  const out = await applyHistory();
  if (!out) return;
  if (!out.ok) {
    if (out.focus) focusKey(out.focus);
    return;
  }
  if (out.key) toast(out.key === 'replaced' ? '已替换：API key' : '已清除：API key');
}

function TextField({ f, name }: { f: FieldDef; name: TextName }) {
  const { items } = useSettings();
  const h = useHistory();
  const down = useLinkPhase() === 'down';
  const item = items[name];
  const text = h.drafts[name] ?? storedText(item);
  const problem = h.errors[name];
  const id = 'st-' + name;
  const prefix = isPrefix(name);
  const plain = prefix && prefixKind(text, item) === 'default';
  // 输入框带着焦点被拿掉（退回去、关窗口）时不会有失焦事件：补上，不然「正在输入」的标记留着
  useEffect(
    () => () => {
      if (history.get().focused === name) blurHistory(name);
    },
    [name],
  );
  return (
    <Field
      dataKey={name}
      label={f.label}
      tags={plain && <Tag>默认</Tag>}
      desc={f.desc}
      note={
        <>
          {isHistoryDraft(name, h.drafts, items) && <Unsaved />}
          {prefix && !plain && (
            <Button
              variant="link"
              size="sm"
              disabled={down}
              onClick={(e) => {
                if (h.applying) return;
                passFocus(e.currentTarget, () => document.getElementById(id));
                setHistoryDraft(name, defaultPrefix(item));
              }}
            >
              恢复默认
            </Button>
          )}
        </>
      }
      error={problem ? <ErrText>{problemText(problem, f.label)}</ErrText> : undefined}
    >
      <Input
        id={id}
        aria-label={f.label}
        value={text}
        disabled={down}
        readOnly={h.applying}
        placeholder={prefix ? '不加前缀' : f.placeholder}
        invalid={!!problem}
        spellCheck={false}
        onValueChange={(t) => setHistoryDraft(name, t)}
        onFocus={() => focusHistory(name)}
        onBlur={() => blurHistory(name)}
      />
    </Field>
  );
}

/** API key，可以不填 */
function KeyField({ f }: { f: FieldDef }) {
  const { items } = useSettings();
  const h = useHistory();
  const down = useLinkPhase() === 'down';
  const set = keyIsSet(items[EMB_KEY]);
  const draft = h.drafts[EMB_KEY];
  const problem = h.errors[EMB_KEY];
  return (
    <Field
      dataKey={EMB_KEY}
      label={f.label}
      tags={f.desc && <Tag>{f.desc}</Tag>}
      note={
        isHistoryDraft(EMB_KEY, h.drafts, items) ? (
          <Unsaved />
        ) : draft === undefined ? (
          <Mark tone={set ? undefined : 'dim'}>{secretNote(set, draft)}</Mark>
        ) : undefined
      }
      error={problem ? <ErrText>{problemText(problem, f.label)}</ErrText> : undefined}
    >
      <SecretBox
        id={'st-' + EMB_KEY}
        label={f.label}
        set={set}
        draft={draft}
        placeholder="粘贴新的值"
        disabled={down}
        busy={h.applying}
        invalid={!!problem}
        onDraft={(next) => {
          if (next === undefined) dropHistoryKeyDraft();
          else if (next === '' && draft === undefined) startHistoryKeyEdit();
          else setHistoryDraft(EMB_KEY, next);
        }}
      />
    </Field>
  );
}

function Probe() {
  const { items } = useSettings();
  const { probe, applying, drafts } = useHistory();
  return (
    <ProbeLine
      label="测试连接"
      phase={probe.phase}
      saving={applying}
      onClick={() => void probeHistory().then((bad) => bad && focusKey(bad))}
    >
      {historyProbeText(probe) ?? tryNote(historyDrafted(drafts, items).length > 0)}
    </ProbeLine>
  );
}

export function HistoryBar() {
  const { items } = useSettings();
  const h = useHistory();
  return (
    <DraftBar
      n={historyDrafted(h.drafts, items).length}
      busy={h.applying}
      problem={h.footError && problemText(h.footError, '')}
      label="应用"
      onDrop={dropHistoryDrafts}
      onSave={() => void applyHistoryDrafts()}
    />
  );
}

/* ---------- 索引的状态 ---------- */

/** 状态是「正在计算」时隔多久重取一次（毫秒） */
const POLL_MS = 3000;
/** 一次取完才排下一次（取得慢时不叠着发）；算完、退回列表、连不上核心服务时停下。别的状态不重取 */
function usePolling(on: boolean) {
  useEffect(() => {
    if (!on) return;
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
  }, [on]);
}

export function HistorySection({ g }: { g: SettingsToolGroup }) {
  const { items } = useSettings();
  const { status } = useHistory();
  const down = useLinkPhase() === 'down';
  useEffect(() => void refreshHistoryStatus(), []);
  usePolling(
    !down && !g.unavailable && status?.available === true && status.vectors.state === 'computing',
  );
  const line = historyStatusLine(status, !!g.unavailable);
  // 核心服务没给这五项（版本旧）的不显示
  const fields = HISTORY_FIELDS.filter((f) => f.name in items);
  if (!line && !fields.length) return null;
  return (
    <SecBlock title={HISTORY_SECTION}>
      {line && (
        <p
          className="set-mark set-index"
          data-tone={line.tone === 'warn' ? 'warn' : line.tone === 'none' ? 'dim' : undefined}
          data-spin={line.tone === 'busy' ? '' : undefined}
          role="status"
        >
          {line.tone === 'busy' && <Spinner tone="accent" />}
          <span>{line.text}</span>
        </p>
      )}
      {fields.map((f) =>
        f.name === EMB_KEY ? (
          <KeyField key={f.name} f={f} />
        ) : (
          <TextField key={f.name} f={f} name={f.name as TextName} />
        ),
      )}
      {fields.length > 0 && <Probe />}
    </SecBlock>
  );
}
