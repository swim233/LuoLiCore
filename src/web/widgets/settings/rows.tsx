import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Button, Code, IconButton, Seg, Spinner, Switch, Tag } from '@luoli/ui/controls';
import { Input, ListEdit, NumberInput, Textarea } from '@luoli/ui/forms';
import { IconAlert, IconCheck, IconX } from '@luoli/ui/icons';
import { SetRow } from '@luoli/ui/layout';
import { toast } from '@luoli/ui/overlay';
import { rowMark } from '../../model/about-rules';
import { restoredText } from '../../model/changed-rules';
import type { ChangedRow } from '../../model/changed-rules';
import { useLinkPhase } from '../../model/link';
import { restoreRow } from '../../model/restore';
import {
  commit,
  putBack,
  retry,
  revert,
  settings,
  undo,
  useSettings,
  valueOf,
} from '../../model/settings';
import {
  addId,
  addIdText,
  cleanValue,
  freshSaves,
  idName,
  isValueItem,
  problemText,
  removeId,
} from '../../model/settings-rules';
import type { ValueItem } from '../../model/settings-rules';
import type { PickProps } from './pick';
import { TOOL_GROUP_FIELDS, fieldOf, inDetailColumn } from './schema';
import type { FieldDef } from './schema';

/* 设置的行：用库的设置行（SetRow）：名称和说明在左，控件在右；这一行的状态（保存中、已保存）在控件旁边，出错的一句在控件下面。
   名称是一段字，不能点（能点的是 Telegram 的四项，见 PickRow），改过的（来历是设置文件）名称后面一个点。改一项存一项：开关一拨就存；输入框失焦或回车时存，Esc 放弃这次输入；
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

/** 一行设置：库的设置行。wide 的（列表、长的输入）控件在名称下面占满一行；changed：来历是设置文件（名称后面一个点） */
export function RowShell({
  label,
  desc,
  status,
  wide,
  state,
  error,
  children,
  dataKey,
  foot,
  changed,
  className,
}: {
  label: ReactNode;
  desc?: ReactNode;
  /** 插件报的一行状态（ADR-0025）：在说明下面，次要的小字，照原样显示 */
  status?: ReactNode;
  wide?: boolean;
  state?: ReactNode;
  /** 整行宽的一句小字，在控件下面（凭据「由 … 指向的文件提供」：放在名称下面的窄栏里会折得很碎） */
  foot?: ReactNode;
  error?: ReactNode;
  children: ReactNode;
  dataKey?: string;
  changed?: boolean;
  className?: string;
}) {
  const tail = [
    foot ? (
      <p key="foot" className="set-foot">
        {foot}
      </p>
    ) : null,
    error ? <ErrLine key="err">{error}</ErrLine> : null,
  ].filter(Boolean);
  return (
    <SetRow
      className={className}
      name={label}
      desc={
        desc || status ? (
          <>
            {desc}
            {status ? <div className="set-status">{status}</div> : null}
          </>
        ) : undefined
      }
      changed={changed}
      wide={wide}
      state={state}
      foot={tail.length ? tail : undefined}
      data-key={dataKey}
    >
      {children}
    </SetRow>
  );
}

/** 点「恢复」：成功后底部提示带「撤销」（密钥没有）；没成功时原因由 model/restore.ts 记着，写在那一行下面（运行信息、Telegram 四项的详情用） */
export async function restoreWithToast(row: ChangedRow) {
  const out = await restoreRow(row);
  if (!out?.ok) return;
  const undo = out.undo;
  toast(
    restoredText(row),
    undo ? { action: { label: '撤销', onClick: () => void undo() } } : undefined,
  );
}

/** 没存进去时的两个钮：重试（retriable：有办法重试的）、放弃修改 */
function RetryRevert({ name, retriable }: { name: string; retriable: boolean }) {
  return (
    <>
      {retriable && (
        <Button variant="ghost" size="xs" onClick={() => retry(name)}>
          重试
        </Button>
      )}
      <Button variant="ghost" size="xs" onClick={() => revert(name)}>
        放弃修改
      </Button>
    </>
  );
}

/**
 * 设置的行、中栏里只留概况的行、账号里一把通行密钥旁边的状态记号：保存中、已保存加「撤销」、没存进去（重试、放弃修改）、未保存。
 * 四种都是同一个组件的同一个 span，状态一变原地改属性和文字：读屏软件读到的是同一个 status 节点里的字变了，不是新插进来一个
 */
export function StateMark(
  p:
    | { kind: 'saving' }
    | { kind: 'saved'; onUndo: () => void }
    | { kind: 'failed'; name: string; retriable: boolean }
    | { kind: 'unsaved' },
) {
  switch (p.kind) {
    case 'saving':
      return (
        <span className="st-state" role="status">
          <Spinner tone="dim" /> 保存中
        </span>
      );
    case 'saved':
      return (
        <span className="st-state" data-tone="ok" role="status">
          <IconCheck /> 已保存
          <Button variant="ghost" size="xs" onClick={p.onUndo}>
            撤销
          </Button>
        </span>
      );
    case 'failed':
      return (
        <span className="st-state">
          <RetryRevert name={p.name} retriable={p.retriable} />
        </span>
      );
    case 'unsaved':
      return (
        <span className="st-state" data-tone="danger">
          未保存
        </span>
      );
  }
}

/** 这一行的状态：保存中、刚存好（能撤销）、没存进去（能重试、放弃）。值的来历不在行上标 */
function RowState({ name }: { name: string }) {
  const s = useSettings();
  if (s.busy[name]) return <StateMark kind="saving" />;
  if (s.flash[name]) return <StateMark kind="saved" onUndo={() => undo(name)} />;
  if (name in s.pending && s.errors[name]) {
    return <StateMark kind="failed" name={name} retriable={!!s.errors[name].retry} />;
  }
  return null;
}

/**
 * 右栏里存的时候的转圈：只有一个转圈，不写「保存中」；不占宽（宽 0，往回缩 8 抵掉和控件之间的间距），转圈挂在控件左边的空隙里，
 * 出现、消失时下面和旁边的东西都不动。存好以后的提示在底部（SavedToasts）；没存进去的原因在这一行下面（ErrActions）
 */
export function DetailSpin({ name, bare }: { name: string; bare?: boolean }) {
  const busy = !!useSettings().busy[name];
  return (
    <span
      className={bare ? 'st-spin-bare' : 'st-spin'}
      role="status"
      aria-label={busy ? '保存中' : undefined}
    >
      {busy && <Spinner tone="dim" />}
    </span>
  );
}

/** 右栏里没存进去的红字后面的两个钮：重试（有办法重试的）、放弃修改 */
function ErrActions({ name }: { name: string }) {
  const s = useSettings();
  if (!(name in s.pending) || !s.errors[name]) return null;
  return (
    <span className="st-err-acts">
      <RetryRevert name={name} retriable={!!s.errors[name].retry} />
    </span>
  );
}

const labelOfName = (name: string, item: { title?: string } | undefined) =>
  fieldOf(name)?.f.label ??
  Object.values(TOOL_GROUP_FIELDS)
    .flat()
    .find((f) => f.name === name)?.label ??
  item?.title ??
  name;

/**
 * 右栏里的项存好以后，底部出一条提示（「已保存：{名称}」带「撤销」，和恢复、服务凭据用的是同一种提示条）；主栏里的行仍在行上写「已保存 · 撤销」。
 * 整页挂一份：行在存好之前被换掉（点了别的项）时提示照出；同一项再存时换掉上一条；撤销送的是存之前记下的值，行上的撤销过了几秒不能用，提示条里的不受它限
 */
export function SavedToasts() {
  const flash = useSettings().flash;
  const seen = useRef(new Map<string, number>());
  useEffect(() => {
    for (const name of freshSaves(flash, seen.current)) {
      const item = settings.get().items[name];
      if (!inDetailColumn(name, item)) continue;
      const back = flash[name].undo;
      toast(`已保存：${labelOfName(name, item)}`, {
        id: 'saved:' + name,
        action: {
          label: '撤销',
          onClick: () => {
            if (!settings.get().busy[name]) void putBack(name, back);
          },
        },
      });
    }
  }, [flash]);
  return null;
}

/** 中栏里只留概况的行（Telegram 四项）名称后面的记号：这一项正在存、没存进去（原因和「重试」「放弃修改」在右栏里） */
export function RowMark({ name }: { name: string }) {
  const s = useSettings();
  const mark = rowMark(s, name);
  if (mark === 'saving') return <StateMark kind="saving" />;
  if (mark === 'unsaved') return <StateMark kind="unsaved" />;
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

interface CtlProps {
  f: FieldDef;
  item: ValueItem;
  id: string;
  disabled: boolean;
}

/** 文字项输入框里的提示字：字段里写了的用它（{systemTimeZone} 换成核心服务的系统时区，如「系统时区 Asia/Singapore」），没写的是默认值 */
function textPlaceholder(f: FieldDef, item: ValueItem, systemTimeZone: string): string | undefined {
  if (f.placeholder === undefined)
    return typeof item.default === 'string' ? item.default : undefined;
  return f.placeholder.replace('{systemTimeZone}', systemTimeZone).trim();
}

/** 文字：失焦或回车时存，Esc 放弃这次输入 */
function TextCtl({ f, item, id, disabled }: CtlProps) {
  const s = useSettings();
  const name = f.name;
  const c = useLocalCopy<string>((valueOf(s, name) as string | undefined) ?? '', Object.is);
  return (
    <Input
      id={id}
      aria-label={f.label}
      value={c.local}
      disabled={disabled}
      placeholder={textPlaceholder(f, item, s.systemTimeZone)}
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
function WordList({ f, item, disabled }: Pick<CtlProps, 'f' | 'item' | 'disabled'>) {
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
function IdList({ f, item, id, disabled }: CtlProps) {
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

/** 只许几个值的整数项（Files API 文件保留时间）：一排互斥的按钮，点哪个存哪个；按钮上写数加单位 */
function OptionsCtl({
  f,
  options,
  disabled,
}: Pick<CtlProps, 'f' | 'disabled'> & { options: number[] }) {
  const s = useSettings();
  const value = valueOf(s, f.name) as number;
  return (
    <Seg
      label={f.label}
      value={String(value)}
      items={options.map((n) => [String(n), f.unit ? `${n} ${f.unit}` : String(n)] as const)}
      disabled={disabled}
      onPick={(v) => {
        if (Number(v) !== value) void commit(f.name, Number(v));
      }}
    />
  );
}

function Control({ f, item, id, disabled }: CtlProps) {
  const s = useSettings();
  switch (item.kind) {
    case 'int':
      return item.options ? (
        <OptionsCtl f={f} options={item.options} disabled={disabled} />
      ) : (
        <NumberCtl f={f} item={item} id={id} disabled={disabled} />
      );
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
 * 一行设置。核心服务没有这一项（版本旧）时不显示。
 * plain：放在右栏里的（工具、服务的参数和限制）：名称后面写变量名（等宽的小字），存的时候只有一个转圈，没存进去的红字后面带「重试」「放弃修改」
 */
export function SettingRow({ f, plain }: { f: FieldDef; plain?: boolean }) {
  const s = useSettings();
  const disabled = useLinkPhase() === 'down';
  if (f.locked) return <TokenRow f={f} />;
  const item = s.items[f.name];
  if (!isValueItem(item)) return null;
  const id = 'st-' + f.name;
  const problem = s.errors[f.name];
  return (
    <RowShell
      dataKey={f.name}
      changed={item.source === 'file'}
      wide={f.wide}
      label={
        plain ? (
          <>
            {f.label}
            <Code>{f.name}</Code>
          </>
        ) : (
          f.label
        )
      }
      desc={f.desc}
      status={f.status}
      state={plain ? <DetailSpin name={f.name} /> : <RowState name={f.name} />}
      error={
        problem ? (
          <>
            {problemText(problem, f.label)}
            {plain && <ErrActions name={f.name} />}
          </>
        ) : undefined
      }
    >
      <Control f={f} item={item} id={id} disabled={disabled} />
    </RowShell>
  );
}

/** Bot token：只读，写已设置还是未设置（看启动项），不能改 */
function TokenRow({ f }: { f: FieldDef }) {
  const s = useSettings();
  const set = s.startup.some((x) => x.name === f.name && 'secret' in x && x.set);
  return (
    <RowShell
      label={
        <>
          {f.label}
          <Tag>只读</Tag>
        </>
      }
      desc={f.desc}
    >
      {set ? <Tag>已设置</Tag> : <Tag>未设置</Tag>}
    </RowShell>
  );
}

/* ---------- 点开才能改的项（Telegram 的四项）：中栏一行概况；编辑控件在右栏 ---------- */

/** 中栏的一行：名称和说明在左，右边是概况，整行能点（名称那个按钮的 ::after 盖满整行，样式里写），改过的名称后面一个点 */
export function PickRow({
  label,
  desc,
  summary,
  state,
  pick,
  changed,
}: {
  label: ReactNode;
  desc?: ReactNode;
  summary: ReactNode;
  /** 概况前面的记号（保存中、未保存） */
  state?: ReactNode;
  pick: PickProps;
  changed?: boolean;
}) {
  return (
    <SetRow
      className="set-pickrow"
      name={label}
      desc={desc}
      changed={changed}
      selected={pick.picked}
      onName={pick.onPick}
      state={state}
      data-pick={pick.mark}
    >
      <span className="set-sum">{summary}</span>
    </SetRow>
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

/** 右栏里的编辑控件（Telegram 的四项）：说明、控件、出错的一句（存的时候的转圈在栏头里，存好的提示在底部，见 DetailSpin、SavedToasts） */
export function DetailControl({ f }: { f: FieldDef }) {
  const s = useSettings();
  const disabled = useLinkPhase() === 'down';
  const item = s.items[f.name];
  if (!isValueItem(item)) return null;
  const id = 'st-' + f.name;
  const problem = s.errors[f.name];
  return (
    <div className="st-dctl" data-key={f.name}>
      {f.desc && <p className="set-about-desc">{f.desc}</p>}
      {item.kind === 'text' ? (
        <TextAreaCtl f={f} item={item} id={id} disabled={disabled} />
      ) : (
        <Control f={f} item={item} id={id} disabled={disabled} />
      )}
      {problem && (
        <ErrLine>
          {problemText(problem, f.label)}
          <ErrActions name={f.name} />
        </ErrLine>
      )}
    </div>
  );
}
