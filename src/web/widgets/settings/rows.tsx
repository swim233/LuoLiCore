import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Button, Chevron, IconButton, Spinner, Switch, Tag } from '@luoli/ui/controls';
import { Input, ListEdit, NumberInput, Textarea } from '@luoli/ui/forms';
import { IconAlert, IconCheck, IconX } from '@luoli/ui/icons';
import { rowMark } from '../../model/about-rules';
import { useLinkPhase } from '../../model/link';
import { commit, retry, revert, undo, useSettings, valueOf } from '../../model/settings';
import {
  addId,
  addIdText,
  cleanValue,
  idName,
  isValueItem,
  problemText,
  removeId,
} from '../../model/settings-rules';
import type { ValueItem } from '../../model/settings-rules';
import { toast } from '../../state/ui';
import { usePick } from './pick';
import type { PickProps } from './pick';
import type { FieldDef } from './schema';

/* 设置的行：名称和说明在左，控件在右；这一行的状态（保存中、已保存）在控件旁边，出错的一句在控件下面。
   行是无框的（样式在 styles/settings.css）。改一项存一项：开关一拨就存；输入框失焦或回车时存，Esc 放弃这次输入；
   数字框手打的失焦或回车时存，点加减钮的停手一会儿再存；唤醒词删一个马上存，加一个在回车或点「添加」时存；白名单点叉马上存。
   各项的值和保存状态在 model/settings.ts。 */

/** 点加减钮后停手多久再存（毫秒） */
const STEP_SAVE_MS = 600;
/** 整数项：数字框不收小数 */
const INT_FORMAT = { maximumFractionDigits: 0 };

/* ---------- 小零件 ---------- */

export function ErrLine({ children }: { children: ReactNode }) {
  return (
    <p className="ll-form-err st-err" role="alert">
      <IconAlert className="ll-form-err-ic" />
      <span>{children}</span>
    </p>
  );
}

/** 一行设置：名称和说明在左，控件在右；wide 的（列表）控件在名称下面占满一行。pick：名称是个按钮，点了选中这一行 */
export function RowShell({
  id,
  label,
  desc,
  status,
  wide,
  state,
  error,
  children,
  dataKey,
  pick,
  foot,
}: {
  id?: string;
  label: ReactNode;
  desc?: ReactNode;
  /** 插件报的一行状态（ADR-0025）：在说明下面，次要的小字，照原样显示 */
  status?: ReactNode;
  wide?: boolean;
  state?: ReactNode;
  /** 整行宽的一句小字，在名称和控件下面（凭据「由 … 指向的文件提供」：放在名称下面的窄栏里会折得很碎） */
  foot?: ReactNode;
  error?: string;
  children: ReactNode;
  dataKey?: string;
  pick?: PickProps;
}) {
  return (
    <div
      className="st-row"
      data-wide={wide ? '' : undefined}
      data-key={dataKey}
      data-pickable={pick ? '' : undefined}
      aria-current={pick?.picked ? 'true' : undefined}
    >
      <div className="st-row-l">
        <div className="st-label-line">
          {pick ? (
            <button
              type="button"
              className="st-label st-pick"
              data-pick={pick.mark}
              aria-pressed={pick.picked}
              aria-label={pick.label ? `关于此项：${pick.label}` : undefined}
              onClick={pick.onPick}
            >
              {label}
            </button>
          ) : (
            <label className="st-label" htmlFor={id}>
              {label}
            </label>
          )}
          {wide && state}
        </div>
        {desc ? <div className="st-desc">{desc}</div> : null}
        {status ? <div className="st-status">{status}</div> : null}
      </div>
      <div className="st-row-r">
        <div className="st-ctl">
          {!wide && state}
          {children}
        </div>
        {error && <ErrLine>{error}</ErrLine>}
      </div>
      {foot ? <p className="st-desc st-row-foot">{foot}</p> : null}
    </div>
  );
}

/** 这一行的状态：保存中、刚存好（能撤销）、没存进去（能重试、放弃）。值的来历不在行上标 */
export function RowState({ name }: { name: string }) {
  const s = useSettings();
  if (s.busy[name]) {
    return (
      <span className="st-state" role="status">
        <Spinner tone="dim" /> 保存中
      </span>
    );
  }
  if (s.flash[name]) {
    return (
      <span className="st-state" data-tone="ok" role="status">
        <IconCheck /> 已保存
        <Button variant="ghost" size="xs" onClick={() => undo(name)}>
          撤销
        </Button>
      </span>
    );
  }
  if (name in s.pending && s.errors[name]) {
    return (
      <span className="st-state">
        {s.errors[name].retry && (
          <Button variant="ghost" size="xs" onClick={() => retry(name)}>
            重试
          </Button>
        )}
        <Button variant="ghost" size="xs" onClick={() => revert(name)}>
          放弃修改
        </Button>
      </span>
    );
  }
  return null;
}

/** 中栏里只留概况的行（Telegram 四项）名称后面的记号：这一项正在存、没存进去（原因和「重试」「放弃修改」在右栏里） */
export function RowMark({ name }: { name: string }) {
  const s = useSettings();
  const mark = rowMark(s, name);
  if (mark === 'saving') {
    return (
      <span className="st-state" role="status">
        <Spinner tone="dim" /> 保存中
      </span>
    );
  }
  if (mark === 'unsaved') {
    return (
      <span className="st-state" data-tone="danger">
        未保存
      </span>
    );
  }
  return null;
}

/* ---------- 控件里正在编辑的值 ---------- */

/**
 * 控件里正在编辑的那一份：存着的值变了（保存回来、放弃修改、别的标签页改了）就跟着换；
 * 正在输入（有焦点）而且和上次抄来的不一样（改过了）的不被盖掉，失焦时照常存。
 * dirty：用户改过、还没交给 commit 的。失焦时只有 dirty 的才存：没存进去时点「放弃修改」，
 * 点它让输入框失了焦，不能因此又把没存进去的那个值再送一次
 */
function useLocalCopy<T>(
  stored: T,
  same: (a: T, b: T) => boolean,
  /** 有焦点时被外面换成了新值（控件自己留着打下的字、换了值也不跟的，用它把字也换掉） */
  onReplacedFocused?: (v: T) => void,
) {
  const [local, setLocal] = useState(stored);
  const live = useRef(local);
  const mirrored = useRef(stored);
  const inside = useRef(false);
  const dirty = useRef(false);
  useEffect(() => {
    if (same(mirrored.current, stored)) return;
    if (!inside.current || same(live.current, mirrored.current)) {
      live.current = stored;
      dirty.current = false;
      setLocal(stored);
      if (inside.current) onReplacedFocused?.(stored);
    }
    mirrored.current = stored;
  }, [stored]);
  /** 用户改了 */
  const edit = (v: T) => {
    live.current = v;
    dirty.current = true;
    setLocal(v);
  };
  /** 换成 v，不算用户改过（放弃、整理） */
  const reset = (v: T) => {
    live.current = v;
    dirty.current = false;
    setLocal(v);
  };
  /** 取出改过的值去存；没改过的是 undefined */
  const take = (): T | undefined => {
    if (!dirty.current) return undefined;
    dirty.current = false;
    return live.current;
  };
  return { local, live, inside, dirty, edit, reset, take };
}

/** 把输入框里的字换成 text：走原生的 value 写入加 input 事件，数字框当成用户改的（和组件库清除钮的做法一样） */
function setInputText(el: HTMLInputElement, text: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(el, text);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

const sameList = (a: string[], b: string[]) =>
  a.length === b.length && a.every((x, i) => x === b[i]);

/* ---------- 各种控件 ---------- */

export interface CtlProps {
  f: FieldDef;
  item: ValueItem;
  id: string;
  disabled: boolean;
}

/** 文字：失焦或回车时存，Esc 放弃这次输入 */
export function TextCtl({ f, item, id, disabled }: CtlProps) {
  const s = useSettings();
  const name = f.name;
  const c = useLocalCopy<string>((valueOf(s, name) as string | undefined) ?? '', Object.is);
  return (
    <Input
      id={id}
      className="st-text"
      aria-label={f.label}
      value={c.local}
      disabled={disabled}
      placeholder={typeof item.default === 'string' ? item.default : undefined}
      invalid={!!s.errors[name]}
      spellCheck={false}
      onValueChange={c.edit}
      onFocus={() => (c.inside.current = true)}
      onBlur={() => {
        c.inside.current = false;
        const v = c.take();
        if (v !== undefined) void commit(name, v);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
        else if (e.key === 'Escape' && (c.dirty.current || name in s.pending)) {
          e.stopPropagation();
          c.reset(String(item.value ?? ''));
          revert(name);
        }
      }}
    />
  );
}

/** 数字：手打的失焦或回车时存；点加减钮的，停手一会儿再存；Esc 放弃这次输入 */
function NumberCtl({ f, item, id, disabled }: CtlProps) {
  const s = useSettings();
  const name = f.name;
  const wrap = useRef<HTMLDivElement>(null);
  // 把数字框里的字换成 v：不算用户改的（别的标签页改了值，这一页的框正好有焦点但没改过）
  const quiet = useRef(false);
  const showText = (v: number | null) => {
    const input = wrap.current?.querySelector<HTMLInputElement>('input.ll-input-el');
    if (!input || document.activeElement !== input) return;
    quiet.current = true;
    setInputText(input, v === null ? '' : String(v));
    quiet.current = false;
  };
  const c = useLocalCopy<number | null>(valueOf(s, name) as number, Object.is, showText);
  const stepping = useRef(false);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const flush = () => {
    window.clearTimeout(timer.current);
    const v = c.take();
    if (v === undefined) return;
    if (v === null) {
      // 清空了：回到存着的值
      c.reset(item.value as number);
      revert(name);
    } else void commit(name, v);
  };
  return (
    <div
      ref={wrap}
      className="st-numwrap"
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
          // 回车不让数字框失焦，它自己要到失焦才把字整理成实际的值（下限、上限夹住的、小数取整的）：存完先把字换成整理后的
          window.setTimeout(() => showText(c.live.current), 0);
        } else if (e.key === 'Escape' && (c.dirty.current || name in s.pending)) {
          e.stopPropagation();
          window.clearTimeout(timer.current);
          // 数字框有焦点时它自己留着打下的字，换了值也不改；走一次原生的输入把字换回存着的值
          showText(item.value as number);
          c.reset(item.value as number);
          revert(name);
        }
      }}
    >
      <NumberInput
        id={id}
        aria-label={f.label}
        className="st-num"
        value={c.local}
        min={item.kind === 'int' ? item.min : undefined}
        max={item.kind === 'int' ? item.max : undefined}
        step={f.step}
        format={INT_FORMAT}
        unit={f.unit}
        disabled={disabled}
        invalid={!!s.errors[name]}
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

/** 唤醒词：删一个马上存；加一个在回车或点「添加」时存（那时上一个填好的词算定下了）；别的改动在焦点离开整个列表时存 */
export function WordList({ f, item, disabled }: Pick<CtlProps, 'f' | 'item' | 'disabled'>) {
  const s = useSettings();
  const name = f.name;
  const c = useLocalCopy<string[]>((valueOf(s, name) as string[] | undefined) ?? [], sameList);
  return (
    <div
      className="st-words"
      onFocus={() => (c.inside.current = true)}
      onBlur={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
        c.inside.current = false;
        // 离开列表：改过没存的才存；空行、大小写都照存下来的写法整理好
        const v = c.take();
        const cleaned = cleanValue(item, v ?? c.live.current) as string[];
        c.reset(cleaned);
        if (v !== undefined) void commit(name, cleaned);
      }}
    >
      <ListEdit
        value={c.local}
        disabled={disabled}
        onChange={(xs) => {
          const grew = xs.length > c.live.current.length;
          const shrank = xs.length < c.live.current.length;
          if (grew || shrank) {
            // 加了一行（上一个词填好了）或删了一行：马上存
            c.reset(xs);
            void commit(name, xs);
          } else c.edit(xs);
        }}
        placeholder={f.placeholder}
        aria-label={f.label}
      />
    </div>
  );
}

/** 白名单：每行是 id 加核心服务认得的名称。添加、移除都马上存；移除后底部一条提示，能撤销 */
export function IdList({ f, item, id, disabled }: CtlProps) {
  const s = useSettings();
  const name = f.name;
  const items = (valueOf(s, name) as string[] | undefined) ?? [];
  const names = item.kind === 'ids' ? item.names : undefined;
  const busy = !!s.busy[name];
  const [text, setText] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const add = () => {
    const r = addId(items, text);
    if (!r.ok) {
      if (r.code !== 'empty') setErr(addIdText(r.code));
      return;
    }
    void commit(name, r.list);
    setText('');
    setErr(null);
  };
  const remove = (x: string) => {
    const before = items;
    // 撤销只在底部的提示里，行上不再同时出「已保存 · 撤销」
    void commit(name, removeId(items, x), { quiet: true }).then((saved) => {
      if (!saved) return;
      toast(`已移出白名单：${names?.[x] ?? x}`, {
        action: { label: '撤销', onClick: () => void commit(name, before, { quiet: true }) },
      });
    });
  };
  return (
    <div className="st-ids">
      {items.length > 0 ? (
        <ul className="st-ids-list">
          {items.map((x) => (
            <li key={x} className="st-id ll-inset" data-size="sm">
              <code>{x}</code>
              <span className="st-id-name" data-unknown={names?.[x] ? undefined : ''}>
                {idName(names, x)}
              </span>
              <IconButton
                aria-label={`移除 ${names?.[x] ?? x}`}
                title="移出白名单"
                disabled={disabled || busy}
                onClick={() => remove(x)}
              >
                <IconX />
              </IconButton>
            </li>
          ))}
        </ul>
      ) : (
        <p className="st-ids-empty">尚未添加。</p>
      )}
      <div className="st-id-add">
        <Input
          id={id}
          className="st-grow"
          inputClassName="st-mono"
          value={text}
          disabled={disabled}
          onValueChange={(t) => {
            setText(t);
            setErr(null);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              add();
            }
          }}
          placeholder={f.placeholder}
          invalid={!!err}
          spellCheck={false}
        />
        <Button size="lg" disabled={disabled || busy || !text.trim()} onClick={add}>
          添加
        </Button>
      </div>
      {err && <ErrLine>{err}</ErrLine>}
    </div>
  );
}

export function Control({ f, item, id, disabled }: CtlProps) {
  const s = useSettings();
  switch (item.kind) {
    case 'int':
      return <NumberCtl f={f} item={item} id={id} disabled={disabled} />;
    case 'switch':
      return (
        <Switch
          id={id}
          checked={valueOf(s, f.name) as boolean}
          disabled={disabled}
          onChange={(on) => void commit(f.name, on)}
          aria-label={f.label}
        />
      );
    case 'words':
      return <WordList f={f} item={item} disabled={disabled} />;
    case 'ids':
      return <IdList f={f} item={item} id={id} disabled={disabled} />;
    default:
      return <TextCtl f={f} item={item} id={id} disabled={disabled} />;
  }
}

/**
 * 一行设置。核心服务没有这一项（版本旧）时不显示。名称点了选中这一行（「关于此项」）。
 * plain：放在右栏里的（工具、服务的参数和限制）：名称不是按钮（右栏已经开着，没有再往里的详情），名称后面写变量名（等宽的小字）
 */
export function SettingRow({ f, plain }: { f: FieldDef; plain?: boolean }) {
  const s = useSettings();
  const disabled = useLinkPhase() === 'down';
  const pick = usePick({ t: 'about', name: f.name }, f.label);
  if (f.locked) return <TokenRow f={f} />;
  const item = s.items[f.name];
  if (!isValueItem(item)) return null;
  const id = 'st-' + f.name;
  const problem = s.errors[f.name];
  return (
    <RowShell
      id={item.kind === 'words' ? undefined : id}
      dataKey={f.name}
      wide={f.wide}
      label={
        plain ? (
          <>
            {f.label}
            <code className="st-code">{f.name}</code>
          </>
        ) : (
          f.label
        )
      }
      desc={f.desc}
      status={f.status}
      pick={plain ? undefined : pick}
      state={<RowState name={f.name} />}
      error={problem ? problemText(problem, f.label) : undefined}
    >
      <Control f={f} item={item} id={id} disabled={disabled} />
    </RowShell>
  );
}

/** Bot token：只读，写已设置还是未设置（看启动项），不能改；名称点了在右栏看「关于此项」 */
function TokenRow({ f }: { f: FieldDef }) {
  const s = useSettings();
  const pick = usePick({ t: 'about', name: f.name }, f.label);
  const set = s.startup.some((x) => x.name === f.name && 'secret' in x && x.set);
  return (
    <RowShell
      pick={pick}
      label={
        <>
          {f.label}
          <Tag variant="soft">只读</Tag>
        </>
      }
      desc={f.desc}
    >
      <div className="st-secret">{set ? <Tag variant="soft">已设置</Tag> : <Tag>未设置</Tag>}</div>
    </RowShell>
  );
}

/* ---------- 点开才能改的项（Telegram 的四项）：中栏一行概况，末尾一个小箭头；编辑控件在右栏 ---------- */

/** 中栏的一行：名称和说明在左，右边是概况加小箭头，整行能点（名称那个按钮的 ::after 盖满整行，行里别的东西不受影响） */
export function PickRow({
  label,
  desc,
  summary,
  state,
  pick,
}: {
  label: ReactNode;
  desc?: ReactNode;
  summary: ReactNode;
  /** 名称后面的记号（保存中、未保存） */
  state?: ReactNode;
  pick: PickProps;
}) {
  return (
    <div
      className="st-row st-pickrow"
      data-pickable=""
      aria-current={pick.picked ? 'true' : undefined}
    >
      <div className="st-row-l">
        <div className="st-label-line">
          <button
            type="button"
            className="st-label st-hit"
            data-pick={pick.mark}
            aria-pressed={pick.picked}
            onClick={pick.onPick}
          >
            {label}
          </button>
          {state}
        </div>
        {desc ? <div className="st-desc">{desc}</div> : null}
      </div>
      <div className="st-row-r">
        <div className="st-ctl st-sumctl">
          <span className="st-sum">{summary}</span>
          <Chevron />
        </div>
      </div>
    </div>
  );
}

/** 出错提示：多行的输入框，失焦或回车时存（文字里不许有换行），Esc 放弃这次输入 */
function TextAreaCtl({ f, item, id, disabled }: CtlProps) {
  const s = useSettings();
  const name = f.name;
  const c = useLocalCopy<string>((valueOf(s, name) as string | undefined) ?? '', Object.is);
  return (
    <Textarea
      id={id}
      aria-label={f.label}
      value={c.local}
      minRows={3}
      maxRows={8}
      disabled={disabled}
      placeholder={typeof item.default === 'string' ? item.default : undefined}
      invalid={!!s.errors[name]}
      spellCheck={false}
      onChange={(e) => c.edit(e.target.value.replace(/[\r\n]+/g, ' '))}
      onFocus={() => (c.inside.current = true)}
      onBlur={() => {
        c.inside.current = false;
        const v = c.take();
        if (v !== undefined) void commit(name, v);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          e.currentTarget.blur();
        } else if (e.key === 'Escape' && (c.dirty.current || name in s.pending)) {
          e.stopPropagation();
          c.reset(String(item.value ?? ''));
          revert(name);
        }
      }}
    />
  );
}

/** 右栏里的编辑控件（Telegram 的四项）：说明、控件、这一项的保存状态和出错的一句 */
export function DetailControl({ f }: { f: FieldDef }) {
  const s = useSettings();
  const disabled = useLinkPhase() === 'down';
  const item = s.items[f.name];
  if (!isValueItem(item)) return null;
  const id = 'st-' + f.name;
  const problem = s.errors[f.name];
  return (
    <div className="st-dctl" data-key={f.name}>
      {f.desc && <p className="st-desc">{f.desc}</p>}
      {item.kind === 'text' ? (
        <TextAreaCtl f={f} item={item} id={id} disabled={disabled} />
      ) : (
        <Control f={f} item={item} id={id} disabled={disabled} />
      )}
      <div className="st-dstate">
        <RowState name={f.name} />
      </div>
      {problem && <ErrLine>{problemText(problem, f.label)}</ErrLine>}
    </div>
  );
}
