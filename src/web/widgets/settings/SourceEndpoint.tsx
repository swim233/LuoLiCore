import { useEffect, useRef } from 'react';
import { Input } from '@luoli/ui/forms';
import { toast } from '@luoli/ui/overlay';
import type { ModelSource } from '../../../server/types';
import { useLinkPhase } from '../../model/link';
import { problemText } from '../../model/settings-rules';
import {
  applySource,
  blurDraft,
  commitName,
  dropDraft,
  editName,
  focusDraft,
  probeSource,
  revertName,
  setDraft,
  sources,
  undoName,
  useSourceDraft,
  useSourceName,
} from '../../model/sources';
import { draftedFields, isSourceDraft } from '../../model/sources-rules';
import type { Probe } from '../../model/sources';
import type { FieldName, SecretName } from '../../model/sources-rules';
import { ProbeLine, Unsaved, tryNote } from './DraftBar';
import { focusKey } from './focus';
import { ErrText, Field, Mark, SecBlock, useLate } from './parts';
import { SecretBox, secretNote } from './Secret';

/* 来源的「接口」一节：名称按回车或离开时存；地址和两项密钥是草稿，点底下的「保存」才一起生效。数据和操作在 model/sources.ts */

export const LABEL: Record<FieldName, string> = {
  name: '名称',
  baseURL: '接口地址',
  apiKey: 'API key',
  headers: '附加请求头',
};
export const DESC: Record<Exclude<FieldName, 'name'>, string> = {
  baseURL: 'OpenAI 兼容接口的地址。',
  apiKey: '仅可替换，保存后不再显示。',
  headers: '连接模型时附加的请求头，每行一个，写作「名称: 值」。',
};
export const URL_PLACEHOLDER = 'https://example.invalid/v1';

/** 名称交去存；存下了在底部出提示，带「撤销」 */
async function saveName(id: string, retry = false) {
  const saved = await commitName(id, { retry });
  if (!saved) return;
  toast(`已保存：${LABEL.name}`, {
    id: 'sources:name:' + id,
    action: { label: '撤销', onClick: () => void undoName(id, saved.before) },
  });
}

/** 松手以后这么久还没有 click（拖走了、划走了），就当点完了 */
const NO_CLICK_MS = 300;

/**
 * 点别处让输入框失焦时，等那一下点完（click 过去）再做 fn。马上做的话，出来的红字会把下面的东西推开，点的那一下就落不到
 * 原来的钮上。鼠标在按下时就失焦，触屏在松手以后才失焦，所以认 click 不认松手。没在点（键盘离开）时马上做
 */
function useAfterClick() {
  const state = useRef<{ pressing: boolean; queued: (() => void)[] }>({
    pressing: false,
    queued: [],
  });
  useEffect(() => {
    const press = state.current;
    let timer = 0;
    const release = () => {
      press.pressing = false;
      for (const fn of press.queued.splice(0)) fn();
    };
    const later = (ms: number) => {
      window.clearTimeout(timer);
      timer = window.setTimeout(release, ms);
    };
    const on = {
      pointerdown: () => {
        window.clearTimeout(timer);
        press.pressing = true;
      },
      pointerup: () => later(NO_CLICK_MS),
      pointercancel: () => later(0),
      click: () => press.pressing && later(0),
    };
    for (const [type, fn] of Object.entries(on)) document.addEventListener(type, fn, true);
    return () => {
      window.clearTimeout(timer);
      for (const [type, fn] of Object.entries(on)) document.removeEventListener(type, fn, true);
    };
  }, []);
  return (fn: () => void) => {
    if (state.current.pressing) state.current.queued.push(fn);
    else fn();
  };
}

/** 名称：按回车或离开时存；没存下的字和原因留着 */
function NameField({ source }: { source: ModelSource }) {
  const n = useSourceName(source.id);
  const down = useLinkPhase() === 'down';
  const saving = useLate(!!n?.busy);
  const afterClick = useAfterClick();
  const label = LABEL.name;
  const problem = n?.problem;
  // 输入框带着焦点被拿掉（切分组、关窗口）时不会有失焦事件：补上
  useEffect(() => () => void saveName(source.id), [source.id]);
  // 断线时输入框停用，可能不再有失焦事件：改过的当场记成没存进去
  useEffect(() => {
    if (down) void saveName(source.id);
  }, [down, source.id]);
  return (
    <Field
      dataKey="name"
      label={label}
      note={
        saving ? (
          <Mark spin tone="dim">
            保存中
          </Mark>
        ) : undefined
      }
      error={
        problem ? (
          <ErrText
            onRetry={n.retry ? () => void saveName(source.id, true) : undefined}
            onRevert={() => revertName(source.id)}
          >
            {problemText(problem, label)}
          </ErrText>
        ) : undefined
      }
    >
      <Input
        aria-label={label}
        value={n?.text ?? source.name}
        disabled={down}
        invalid={!!problem}
        spellCheck={false}
        onValueChange={(t) => editName(source.id, t)}
        onBlur={() => afterClick(() => void saveName(source.id))}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'Enter') e.currentTarget.blur();
          else if (e.key === 'Escape' && (n?.dirty || n?.problem)) {
            e.stopPropagation();
            revertName(source.id);
          }
        }}
      />
    </Field>
  );
}

/** 接口地址：输入框里是草稿（没有草稿是存着的值） */
function URLField({ source }: { source: ModelSource }) {
  const d = useSourceDraft(source.id);
  const disabled = useLinkPhase() === 'down';
  const name = 'baseURL';
  const label = LABEL[name];
  const problem = d.errors[name];
  // 带着焦点被拿掉时没有失焦事件：补上，不然「正在输入」的标记留着
  useEffect(
    () => () => {
      if (sources.get().by[source.id]?.focused === name) blurDraft(source.id, name);
    },
    [source.id],
  );
  return (
    <Field
      dataKey={name}
      label={label}
      desc={DESC[name]}
      note={isSourceDraft(name, d.drafts, source) ? <Unsaved /> : undefined}
      error={problem ? <ErrText>{problemText(problem, label)}</ErrText> : undefined}
    >
      <Input
        aria-label={label}
        value={d.drafts[name] ?? source[name]}
        disabled={disabled}
        readOnly={d.applying}
        placeholder={URL_PLACEHOLDER}
        invalid={!!problem}
        spellCheck={false}
        onValueChange={(t) => setDraft(source.id, name, t)}
        onFocus={() => focusDraft(source.id, name)}
        onBlur={() => blurDraft(source.id, name)}
      />
    </Field>
  );
}

function SecretField({ source, name }: { source: ModelSource; name: SecretName }) {
  const d = useSourceDraft(source.id);
  const down = useLinkPhase() === 'down';
  const set = name === 'apiKey' ? source.apiKeySet : source.headersSet;
  const draft = d.drafts[name];
  const label = LABEL[name];
  const problem = d.errors[name];
  const note = secretNote(set, draft);
  return (
    <Field
      dataKey={name}
      label={label}
      desc={DESC[name]}
      note={
        draft === undefined ? (
          <Mark tone={set ? undefined : 'dim'}>{note}</Mark>
        ) : note ? (
          <Unsaved />
        ) : undefined
      }
      error={problem ? <ErrText>{problemText(problem, label)}</ErrText> : undefined}
    >
      <SecretBox
        id={'st-src-' + name}
        label={label}
        set={set}
        draft={draft}
        multiline={name === 'headers'}
        placeholder={name === 'headers' ? '粘贴内容' : '粘贴新的值'}
        disabled={down}
        busy={d.applying}
        invalid={!!problem}
        onDraft={(next) =>
          next === undefined ? dropDraft(source.id, name) : setDraft(source.id, name, next)
        }
      />
    </Field>
  );
}

/** 「测试连接」和旁边的说明：没测过时写一句提示，请求中、通了、不通写结果 */
export function TestLine({
  probe,
  saving,
  drafted,
  run,
}: {
  probe: Probe;
  saving: boolean;
  drafted: boolean;
  /** 测一次。返回没填对的那一项 */
  run: () => Promise<FieldName | undefined>;
}) {
  const { phase } = probe;
  return (
    <ProbeLine
      label="测试连接"
      phase={phase}
      saving={saving}
      onClick={() => void run().then((bad) => bad && focusKey(bad))}
    >
      {phase === 'ok'
        ? `连接成功 · ${probe.model} · ${probe.seconds} 秒`
        : phase === 'fail'
          ? `连接失败：${probe.error}`
          : phase === 'invalid'
            ? problemText(probe.problem, '')
            : tryNote(drafted)}
    </ProbeLine>
  );
}

/**
 * 保存一个来源的接口（「保存」钮、Ctrl+S）。名称改过时一起存，各成各的。
 * retryName：没存进去的名称也再送一次（Ctrl+S）
 */
export async function saveSource(id: string, { retryName = false } = {}) {
  void saveName(id, retryName);
  const out = await applySource(id);
  if (!out) return;
  if (out.ok) toast('已保存，自下一次回复起生效');
  else if (out.focus) focusKey(out.focus);
}

export function Endpoint({ source }: { source: ModelSource }) {
  const d = useSourceDraft(source.id);
  return (
    <SecBlock title="接口" className="set-fields">
      <NameField source={source} />
      <URLField source={source} />
      <SecretField source={source} name="apiKey" />
      <SecretField source={source} name="headers" />
      <TestLine
        probe={d.probe}
        saving={d.applying}
        drafted={draftedFields(d.drafts, source).length > 0}
        run={() => probeSource(source.id)}
      />
    </SecBlock>
  );
}
