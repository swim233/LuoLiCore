import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import {
  Button,
  ConfirmButton,
  Dot,
  IconButton,
  Seg,
  Spinner,
  Switch,
  Tag,
} from '@luoli/ui/controls';
import { Input, NumberInput, PasswordInput, Textarea } from '@luoli/ui/forms';
import { IconTrash } from '@luoli/ui/icons';
import { SetRow } from '@luoli/ui/layout';
import { ConfirmDialog, toast } from '@luoli/ui/overlay';
import type { ModelSource, SourceModel } from '../../../server/types';
import { useLinkPhase } from '../../model/link';
import { closeDetail, openDetail, settingsNav } from '../../model/settings-nav';
import { problemText } from '../../model/settings-rules';
import {
  NEW_SOURCE,
  addModels,
  addToForm,
  applySource,
  blurDraft,
  commitName,
  dropDraft,
  dropDrafts,
  dropFromForm,
  editName,
  focusDraft,
  formReady,
  patchModel,
  patchSource,
  probeSource,
  removeModel,
  removeSource,
  resetAdd,
  revertName,
  setAdd,
  setDraft,
  sources,
  submitAdd,
  undoName,
  useAddForm,
  useModelSources,
  useSourceDraft,
  useSourceName,
} from '../../model/sources';
import { FALLBACK_READY, draftedFields, isSourceDraft } from '../../model/sources-rules';
import type { FieldName, SecretName } from '../../model/sources-rules';
import { changedToast } from './changed-toast';
import { DSection, DetailShell } from './Detail';
import { ModelAdder } from './ModelAdder';
import { settingsHue } from './parts';
import {
  ErrButtons,
  ErrLine,
  INT_FORMAT,
  RowShell,
  STEP_SAVE_MS,
  Spin,
  setInputText,
  useLocalCopy,
} from './rows';

/* 设置 → 模型 的右栏：一个来源（接口、模型、其他），或「新来源」表单。
   接口一节的地址和两项密钥是草稿，点「保存」才一起生效；名称按回车或离开时存；其余点了就存。数据和操作在 model/sources.ts。 */

const LABEL: Record<FieldName, string> = {
  name: '名称',
  baseURL: '接口地址',
  apiKey: 'API key',
  headers: '附加请求头',
};
const DESC: Record<FieldName, string | undefined> = {
  name: undefined,
  baseURL: 'OpenAI 兼容接口的地址。',
  apiKey: '仅可替换，保存后不再显示。',
  headers: '连接模型时附加的请求头，每行一个，写作「名称: 值」。',
};
const URL_PLACEHOLDER = 'https://example.invalid/v1';

/** 点完「放弃」「撤销」以后，焦点回到那一行的钮 */
const refocus = (id: string) => window.setTimeout(() => document.getElementById(id)?.focus(), 0);

/* ---------- 接口 ---------- */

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
function NameRow({ source }: { source: ModelSource }) {
  const n = useSourceName(source.id);
  const down = useLinkPhase() === 'down';
  const afterClick = useAfterClick();
  const label = LABEL.name;
  const problem = n?.problem;
  // 输入框带着焦点被拿掉（切分组、关全屏）时不会有失焦事件：补上
  useEffect(() => () => void saveName(source.id), [source.id]);
  // 断线时输入框停用，可能不再有失焦事件：改过的当场记成没存进去
  useEffect(() => {
    if (down) void saveName(source.id);
  }, [down, source.id]);
  return (
    <RowShell
      wide
      dataKey="name"
      label={label}
      state={<Spin busy={!!n?.busy} />}
      error={
        problem ? (
          <>
            {problemText(problem, label)}
            <ErrButtons
              onRetry={n.retry ? () => void saveName(source.id, true) : undefined}
              onRevert={() => revertName(source.id)}
            />
          </>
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
    </RowShell>
  );
}

/** 接口地址：输入框里是草稿（没有草稿是存着的值） */
function URLRow({ source }: { source: ModelSource }) {
  const d = useSourceDraft(source.id);
  const disabled = useLinkPhase() === 'down' || d.applying;
  const name = 'baseURL';
  const label = LABEL[name];
  const text = d.drafts[name] ?? source[name];
  const problem = d.errors[name];
  // 输入框带着焦点被拿掉（切分组、关全屏）时不会有失焦事件：补上，不然「正在输入」的标记留着
  useEffect(
    () => () => {
      if (sources.get().by[source.id]?.focused === name) blurDraft(source.id, name);
    },
    [source.id],
  );
  return (
    <RowShell
      wide
      dataKey={name}
      label={label}
      desc={DESC[name]}
      state={isSourceDraft(name, d.drafts, source) ? <Tag tone="state">未保存</Tag> : null}
      error={problem ? problemText(problem, label) : undefined}
    >
      <Input
        aria-label={label}
        inputClassName="st-mono"
        value={text}
        disabled={disabled}
        placeholder={URL_PLACEHOLDER}
        invalid={!!problem}
        spellCheck={false}
        onValueChange={(t) => setDraft(source.id, name, t)}
        onFocus={() => focusDraft(source.id, name)}
        onBlur={() => blurDraft(source.id, name)}
      />
    </RowShell>
  );
}

/** 两项密钥：只显示有没有设置；替换（输入后进草稿）、清除（点两次，保存时才清除，能撤销） */
function SecretRow({ source, name }: { source: ModelSource; name: SecretName }) {
  const d = useSourceDraft(source.id);
  const disabled = useLinkPhase() === 'down' || d.applying;
  const set = name === 'apiKey' ? source.apiKeySet : source.headersSet;
  const draft = d.drafts[name];
  const label = LABEL[name];
  const problem = d.errors[name];
  const id = 'st-src-' + name;
  const cancel = () => {
    dropDraft(source.id, name);
    refocus(id);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      cancel();
    }
  };
  let body: ReactNode;
  if (draft === null) {
    body = (
      <div className="st-secret">
        <span className="st-secret-note">保存后清除</span>
        <Button size="sm" variant="ghost" disabled={disabled} onClick={cancel}>
          撤销
        </Button>
      </div>
    );
  } else if (draft !== undefined) {
    body = (
      <div className="st-credbox st-grow">
        {name === 'headers' ? (
          <Textarea
            id={id}
            autoFocus
            className="st-pk"
            aria-label={label}
            value={draft}
            minRows={4}
            maxRows={8}
            spellCheck={false}
            disabled={disabled}
            invalid={!!problem}
            placeholder="粘贴内容"
            onChange={(e) => setDraft(source.id, name, e.target.value)}
            onKeyDown={onKeyDown}
          />
        ) : (
          <PasswordInput
            id={id}
            autoFocus
            aria-label={label}
            value={draft}
            disabled={disabled}
            invalid={!!problem}
            placeholder="粘贴新的值"
            onValueChange={(t) => setDraft(source.id, name, t)}
            onKeyDown={onKeyDown}
          />
        )}
        <Button
          variant="ghost"
          size={name === 'headers' ? 'sm' : 'lg'}
          disabled={disabled}
          onClick={cancel}
        >
          放弃
        </Button>
      </div>
    );
  } else {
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
          aria-label={`${set ? '替换' : '设置'} ${label}`}
          disabled={disabled}
          onClick={() => setDraft(source.id, name, '')}
        >
          {set ? '替换' : '设置'}
        </Button>
        {set && (
          <ConfirmButton
            size="sm"
            armedLabel="再点一次清除"
            disabled={disabled}
            onConfirm={() => setDraft(source.id, name, null)}
          >
            清除
          </ConfirmButton>
        )}
      </div>
    );
  }
  return (
    <RowShell
      wide
      dataKey={name}
      label={label}
      desc={DESC[name]}
      state={
        draft === undefined ? (
          <Tag>{set ? '已设置' : '未设置'}</Tag>
        ) : draft === null || draft.trim() ? (
          <Tag tone="state">未保存</Tag>
        ) : null
      }
      error={problem ? problemText(problem, label) : undefined}
    >
      {body}
    </RowShell>
  );
}

/** 测试连接旁边的说明：没测过时写一句提示，请求中、通了、不通写结果 */
function ProbeNote({ id, drafted }: { id: string; drafted: boolean }) {
  const { probe } = useSourceDraft(id);
  switch (probe.phase) {
    case 'busy':
      return (
        <>
          <Spinner tone="state" /> 正在请求…
        </>
      );
    case 'ok':
      return (
        <>
          <Dot tone="ok" /> 连接成功 · {probe.model} · {probe.seconds} 秒
        </>
      );
    case 'fail':
      return (
        <>
          <Dot tone="danger" /> 连接失败：{probe.error}
        </>
      );
    default:
      return (
        <>{drafted ? '以当前填写的值请求一次，不保存。' : '请求一次，确认接口、key 与模型可用。'}</>
      );
  }
}

/** 把焦点放到某一项的输入框（自己先查不过时，带用户去改） */
const focusField = (name: FieldName) =>
  document
    .querySelector<HTMLElement>(
      `.set-dbody [data-key="${name}"] .ll-setrow-ctl :is(input, textarea)`,
    )
    ?.focus();

/**
 * 保存一个来源的接口（「保存」钮、Ctrl+S）：成功后底部的提示，密钥替换、清除另有一句。名称改过时一起存，各成各的。
 * retryName：没存进去的名称也再送一次（Ctrl+S）
 */
export async function saveSource(id: string, { retryName = false } = {}) {
  void saveName(id, retryName);
  const out = await applySource(id);
  if (!out) return;
  if (!out.ok) {
    if (out.focus) focusField(out.focus);
    return;
  }
  toast('已保存，自下一次回复起生效');
  if (out.apiKey) toast(out.apiKey === 'replaced' ? '已替换：API key' : '已清除：API key');
  if (out.headers) toast(out.headers === 'replaced' ? '已替换：附加请求头' : '已清除：附加请求头');
}

function Endpoint({ source }: { source: ModelSource }) {
  const d = useSourceDraft(source.id);
  const down = useLinkPhase() === 'down';
  const n = draftedFields(d.drafts, source).length;
  return (
    <DSection title="接口">
      <div className="set-rows">
        <NameRow source={source} />
        <URLRow source={source} />
        <SecretRow source={source} name="apiKey" />
        <SecretRow source={source} name="headers" />
      </div>
      <div className="set-actions ms-actions">
        <div className="set-actions-side">
          <Button
            aria-disabled={d.probe.phase === 'busy' || d.applying || down || undefined}
            onClick={() => void probeSource(source.id).then((bad) => bad && focusField(bad))}
          >
            测试连接
          </Button>
          <span
            className="set-probe-note"
            data-tone={d.probe.phase === 'fail' ? 'danger' : undefined}
            role="status"
          >
            <ProbeNote id={source.id} drafted={n > 0} />
          </span>
        </div>
        {n > 0 && (
          <div className="set-actions-side ms-save">
            <Button
              variant="ghost"
              aria-disabled={d.applying || undefined}
              onClick={() => dropDrafts(source.id)}
            >
              放弃
            </Button>
            <Button
              variant="primary"
              aria-disabled={d.applying || down || undefined}
              title="Ctrl+S"
              onClick={() => void saveSource(source.id)}
            >
              {d.applying ? '保存中…' : `保存 ${n} 项修改`}
            </Button>
          </div>
        )}
      </div>
      {d.footError && (
        <div className="set-footerr">
          <ErrLine>{problemText(d.footError, '')}</ErrLine>
        </div>
      )}
    </DSection>
  );
}

/* ---------- 模型 ---------- */

/**
 * 上下文上限（界面上的单位是 k token，接口里是 token；空的是不限）：手打的失焦或回车时存，点加减钮的停手一会儿再存，
 * Esc 放弃这次输入
 */
function LimitInput({
  model,
  disabled,
  onSave,
}: {
  model: SourceModel;
  disabled: boolean;
  onSave: (contextLimit: number | null) => void;
}) {
  const stored = model.contextLimit === null ? null : model.contextLimit / 1000;
  const wrap = useRef<HTMLDivElement>(null);
  const quiet = useRef(false);
  const showText = (v: number | null) => {
    const input = wrap.current?.querySelector<HTMLInputElement>('input.ll-input-el');
    if (!input || document.activeElement !== input) return;
    quiet.current = true;
    setInputText(input, v === null ? '' : String(v));
    quiet.current = false;
  };
  const c = useLocalCopy<number | null>(stored, Object.is, showText);
  const stepping = useRef(false);
  const timer = useRef(0);
  const flush = () => {
    window.clearTimeout(timer.current);
    const v = c.take();
    if (v !== undefined) onSave(v === null ? null : v * 1000);
  };
  // 停手的那一会儿里关掉右栏：照样存
  const last = useRef(flush);
  last.current = flush;
  useEffect(() => () => last.current(), []);
  return (
    <div
      ref={wrap}
      className="st-numwrap ms-limit"
      onFocus={() => (c.inside.current = true)}
      onBlur={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
        c.inside.current = false;
        flush();
      }}
      onPointerDownCapture={(e) => (stepping.current = !!(e.target as Element).closest('button'))}
      onKeyDownCapture={(e) => {
        stepping.current = false;
        if (e.key === 'Enter') {
          flush();
          window.setTimeout(() => showText(c.live.current), 0);
        } else if (e.key === 'Escape' && c.dirty.current) {
          e.stopPropagation();
          window.clearTimeout(timer.current);
          showText(stored);
          c.reset(stored);
        }
      }}
    >
      <NumberInput
        size="sm"
        aria-label={`${model.id} 的上下文上限`}
        value={c.local}
        min={1}
        step={1}
        format={INT_FORMAT}
        unit={c.local === null ? undefined : 'k token'}
        placeholder="不限"
        disabled={disabled}
        onValueChange={(x) => {
          if (quiet.current) {
            c.live.current = x;
            return;
          }
          c.edit(x);
          window.clearTimeout(timer.current);
          if (stepping.current) timer.current = window.setTimeout(flush, STEP_SAVE_MS);
        }}
      />
    </div>
  );
}

function ModelRow({ source, model }: { source: ModelSource; model: SourceModel }) {
  const down = useLinkPhase() === 'down';
  const used = model.id === source.currentModel;
  const key = `sources:model:${source.id}:${model.id}`;
  return (
    <SetRow
      wide
      className="ms-mrow"
      data-key={'model-' + model.id}
      name={
        <>
          <span className="ms-mname" title={model.id}>
            {model.id}
          </span>
          {used && <Tag tone="accent">使用中</Tag>}
        </>
      }
      state={
        <IconButton
          size="sm"
          className="ms-remove"
          aria-label={`移除 ${model.id}`}
          aria-disabled={used || down || undefined}
          title={used ? '使用中的模型无法移除' : '移除'}
          onClick={() => {
            if (used || down) return;
            void removeModel(source.id, model.id).then((out) =>
              changedToast(out, key, `已移除：${model.id}`),
            );
          }}
        >
          <IconTrash />
        </IconButton>
      }
    >
      {FALLBACK_READY ? (
        <div className="ms-mctl">
          <span className="ms-lbl">上下文上限</span>
          <LimitInput
            model={model}
            disabled={down}
            onSave={(contextLimit) =>
              void patchModel(source.id, model.id, { contextLimit }).then((out) =>
                changedToast(out, key + ':limit', '已保存：上下文上限'),
              )
            }
          />
          <span className="ms-sp" />
          <span className="ms-lbl" aria-hidden="true">
            支持图片
          </span>
          <Switch
            aria-label={`${model.id} 支持图片`}
            checked={model.images}
            disabled={down}
            onChange={(images) =>
              void patchModel(source.id, model.id, { images }).then((out) =>
                changedToast(out, key + ':images', '已保存：支持图片'),
              )
            }
          />
        </div>
      ) : undefined}
    </SetRow>
  );
}

function Models({ source }: { source: ModelSource }) {
  const d = useSourceDraft(source.id);
  const url = d.drafts.baseURL ?? source.baseURL;
  const add = (models: Parameters<typeof addModels>[1]) =>
    addModels(source.id, models).then((out) => {
      changedToast(
        out,
        'sources:add:' + source.id,
        out?.ok ? `已添加 ${out.count} 个模型` : undefined,
      );
      return !!out?.ok;
    });
  return (
    <DSection title="模型">
      {FALLBACK_READY && (
        <p className="st-desc ms-note">
          上下文超过上限时跳过此模型。不支持图片时，图片以描述代替。
        </p>
      )}
      <div className="set-rows">
        {source.models.map((model) => (
          <ModelRow key={model.id} source={source} model={model} />
        ))}
      </div>
      <ModelAdder
        key={source.id}
        owner={source.id}
        have={source.models.map((m) => m.id)}
        hasURL={!!url.trim()}
        onAdd={add}
        onManual={(model) => add([model])}
      />
    </DSection>
  );
}

/* ---------- 其他 ---------- */

const FILES_DAYS = [1, 7, 30] as const;

function Other({ source, only }: { source: ModelSource; only: boolean }) {
  const down = useLinkPhase() === 'down';
  const [asking, setAsking] = useState(false);
  const save = (patch: Parameters<typeof patchSource>[1], label: string) =>
    void patchSource(source.id, patch).then((out) =>
      changedToast(out, `sources:other:${source.id}:${label}`, `已保存：${label}`),
    );
  return (
    <DSection title="其他">
      <div className="set-rows">
        <SetRow name="附加会话请求头" desc="开启时，请求附加请求头 X-Session-Id，值为会话 id。">
          <Switch
            aria-label="附加会话请求头"
            checked={source.sessionHeader}
            disabled={down}
            onChange={(sessionHeader) => save({ sessionHeader }, '附加会话请求头')}
          />
        </SetRow>
        <SetRow name="通过 Files API 发送图片" desc="须模型服务支持，如 DeepSeek 官方 API。">
          <Switch
            aria-label="通过 Files API 发送图片"
            checked={source.filesApi}
            disabled={down}
            onChange={(filesApi) => save({ filesApi }, '通过 Files API 发送图片')}
          />
        </SetRow>
        {source.filesApi && (
          <SetRow name="文件保留时间">
            <Seg
              label="文件保留时间"
              value={String(source.filesApiDays)}
              items={FILES_DAYS.map((n) => [String(n), `${n} 天`] as const)}
              onPick={(v) => {
                if (!down)
                  save({ filesApiDays: Number(v) as (typeof FILES_DAYS)[number] }, '文件保留时间');
              }}
            />
          </SetRow>
        )}
      </div>
      <div className="ms-delete">
        <Button variant="danger" disabled={only || down} onClick={() => setAsking(true)}>
          删除来源
        </Button>
      </div>
      <ConfirmDialog
        hue={settingsHue()}
        open={asking}
        onOpenChange={setAsking}
        title={`删除来源「${source.name}」？`}
        description={
          FALLBACK_READY
            ? '其中的 API key 与模型一并删除，无法撤销。用到它的用途改为与回复相同。'
            : '其中的 API key 与模型一并删除，无法撤销。'
        }
        cancelLabel="返回"
        confirmLabel="删除"
        tone="danger"
        onConfirm={() =>
          void removeSource(source.id).then((out) =>
            changedToast(out, 'sources:remove:' + source.id),
          )
        }
      />
    </DSection>
  );
}

export function SourceDetail({ id }: { id: string }) {
  const state = useModelSources();
  const source = state?.sources.find((s) => s.id === id);
  if (!state || !source) return null;
  return (
    <DetailShell title={source.name}>
      <Endpoint source={source} />
      <Models source={source} />
      <Other source={source} only={state.sources.length < 2} />
    </DetailShell>
  );
}

/* ---------- 新来源 ---------- */

async function submit() {
  const id = await submitAdd();
  // 回来以前关了右栏、看了别的：不把它打开
  if (id && settingsNav.get().sel?.t === 'source-new') openDetail({ t: 'source', id });
}

export function NewSourceDetail() {
  const a = useAddForm();
  const down = useLinkPhase() === 'down';
  const disabled = down || a.submitting;
  const error = (name: FieldName) => {
    const problem = a.errors[name];
    return problem ? problemText(problem, LABEL[name]) : undefined;
  };
  return (
    <DetailShell title="新来源">
      <DSection title="接口">
        <div className="set-rows">
          <RowShell wide dataKey="name" label={LABEL.name} error={error('name')}>
            <Input
              aria-label={LABEL.name}
              value={a.name}
              disabled={disabled}
              invalid={!!a.errors.name}
              spellCheck={false}
              onValueChange={(v) => setAdd('name', v)}
            />
          </RowShell>
          <RowShell
            wide
            dataKey="baseURL"
            label={LABEL.baseURL}
            desc={DESC.baseURL}
            error={error('baseURL')}
          >
            <Input
              aria-label={LABEL.baseURL}
              inputClassName="st-mono"
              placeholder={URL_PLACEHOLDER}
              spellCheck={false}
              value={a.baseURL}
              disabled={disabled}
              invalid={!!a.errors.baseURL}
              onValueChange={(v) => setAdd('baseURL', v)}
            />
          </RowShell>
          <RowShell
            wide
            dataKey="apiKey"
            label={LABEL.apiKey}
            desc={DESC.apiKey}
            error={error('apiKey')}
          >
            <PasswordInput
              aria-label={LABEL.apiKey}
              className="st-grow"
              value={a.apiKey}
              disabled={disabled}
              invalid={!!a.errors.apiKey}
              onValueChange={(v) => setAdd('apiKey', v)}
            />
          </RowShell>
          <RowShell
            wide
            dataKey="headers"
            label={LABEL.headers}
            desc={DESC.headers}
            error={error('headers')}
          >
            <Textarea
              className="st-pk"
              aria-label={LABEL.headers}
              minRows={3}
              maxRows={8}
              spellCheck={false}
              value={a.headers}
              disabled={disabled}
              invalid={!!a.errors.headers}
              onChange={(e) => setAdd('headers', e.target.value)}
            />
          </RowShell>
        </div>
        <div className="ms-newmodels">
          <span className="ms-newlabel">模型</span>
          {a.models.length > 0 && (
            <div className="set-rows">
              {a.models.map((m, i) => (
                <SetRow
                  key={m.id}
                  className="ms-newrow"
                  name={
                    <>
                      <span className="ms-mname" title={m.id}>
                        {m.id}
                      </span>
                      {i === 0 && <Tag tone="accent">使用中</Tag>}
                    </>
                  }
                >
                  <IconButton
                    size="sm"
                    aria-label={`移除 ${m.id}`}
                    title="移除"
                    onClick={() => dropFromForm([m.id])}
                  >
                    <IconTrash />
                  </IconButton>
                </SetRow>
              ))}
            </div>
          )}
          <ModelAdder
            owner={NEW_SOURCE}
            have={a.models.map((m) => m.id)}
            hasURL={!!a.baseURL.trim()}
            onAdd={(models) => {
              addToForm(models);
              toast(`已添加 ${models.length} 个模型`, {
                id: 'sources:add:new',
                action: { label: '撤销', onClick: () => dropFromForm(models.map((m) => m.id)) },
              });
              return true;
            }}
            onManual={(model) => {
              addToForm([model]);
              return true;
            }}
          />
        </div>
        <div className="set-actions ms-addactions">
          <Button
            variant="ghost"
            onClick={() => {
              resetAdd();
              closeDetail();
            }}
          >
            放弃
          </Button>
          <Button
            variant="primary"
            aria-disabled={!formReady(a) || disabled || undefined}
            onClick={() => void submit()}
          >
            添加来源
          </Button>
        </div>
        {a.foot && (
          <div className="set-footerr">
            <ErrLine>{a.foot}</ErrLine>
          </div>
        )}
      </DSection>
    </DetailShell>
  );
}
