import { useEffect, useRef, useState } from 'react';
import { Seg, Switch, Tag } from '@luoli/ui/controls';
import { Input } from '@luoli/ui/forms';
import { toast } from '@luoli/ui/overlay';
import { rowMark } from '../../model/about-rules';
import { useLinkPhase } from '../../model/link';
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
import type { Problem } from '../../model/settings-rules';
import { freshSaves, isValueItem, problemText } from '../../model/settings-rules';
import type { ValueItem } from '../../model/settings-rules';
import { Num } from './num/Num';
import { SLIDES, slideOf } from './num/rules';
import type { SlideSpec } from './num/rules';
import { ErrText, Field, Mark, Row, StatusSlot, useLate, useNarrow } from './parts';
import { fieldOf, savesInToast } from './schema';
import type { FieldDef } from './schema';
import { WordChips } from './WordChips';

/* 一项设置的行：控件，和这一项的状态（保存中、已保存能撤销、没存进去能重试和放弃）。行的样子在 parts.tsx。
   改一项存一项：开关一拨就存；输入框失焦或回车时存，Esc 放弃这次输入；数字见 num/，唤醒词见 WordChips.tsx，白名单点叉马上存。
   各项的值和保存状态在 model/settings.ts。 */

/* ---------- 状态 ---------- */

/** 这一行的状态：保存中（等久了才写）、刚存好（能撤销） */
function RowState({ name }: { name: string }) {
  const s = useSettings();
  const saving = useLate(!!s.busy[name]);
  return (
    <StatusSlot
      status={
        saving
          ? { kind: 'saving' }
          : s.flash[name] && !s.busy[name]
            ? { kind: 'saved', onUndo: () => undo(name) }
            : null
      }
    />
  );
}

/** 没存进去的原因。重试的时候字藏着、地方留着，又没成就原样回来，下面的行不来回跳 */
export function RowError({ name, label }: { name: string; label: string }) {
  const s = useSettings();
  const busy = !!s.busy[name];
  const last = useRef<Problem | undefined>(undefined);
  const now = s.errors[name];
  if (now || !busy) last.current = now;
  const problem = now ?? last.current;
  if (!problem) return null;
  const stuck = name in s.pending;
  return (
    <ErrText
      hush={busy}
      onRetry={stuck && problem.retry ? () => retry(name) : undefined}
      onRevert={stuck ? () => revert(name) : undefined}
    >
      {problemText(problem, label)}
    </ErrText>
  );
}

/** 点进去才能改的行上的记号：没存进去（原因在详情里） */
export function RowMark({ name }: { name: string }) {
  const mark = rowMark(useSettings(), name);
  return mark === 'unsaved' ? <Mark tone="danger">未保存</Mark> : null;
}

/**
 * 行上写不下状态的几项（两个白名单、只选一个人的两项）存好以后，底部出一条提示「已保存：{名称}」带「撤销」；别的写在行上。
 * 整个窗口挂一份：存好之前换到了别处，提示照出；同一项再存时换掉上一条；撤销送的是存之前记下的值，不受行上那几秒的限
 */
export function SavedToasts() {
  const flash = useSettings().flash;
  const seen = useRef(new Map<string, number>());
  useEffect(() => {
    for (const name of freshSaves(flash, seen.current)) {
      if (!savesInToast(name)) continue;
      const back = flash[name].undo;
      toast(`已保存：${fieldOf(name)?.f.label ?? name}`, {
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

/* ---------- 控件里正在编辑的值 ---------- */

/**
 * 控件里正在编辑的那一份：存着的值变了（保存回来、放弃修改、别的标签页改了）就跟着换；
 * 正在输入（有焦点）而且和上次抄来的不一样（改过了）的不被盖掉，失焦时照常存。
 * dirty：用户改过、还没交给 commit 的。失焦时只有 dirty 的才存：没存进去时点「放弃修改」，
 * 点它让输入框失了焦，不能因此又把没存进去的那个值再送一次
 */
export function useLocalCopy<T>(stored: T, same: (a: T, b: T) => boolean) {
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
  const flush = () => {
    c.inside.current = false;
    const v = c.take();
    if (v !== undefined) void commit(name, v);
  };
  // 带着焦点被拿掉（换了分组、关了窗口）时不会有失焦事件：补上
  const last = useRef(flush);
  last.current = flush;
  useEffect(() => () => last.current(), []);
  return (
    <Input
      id={id}
      aria-label={f.label || f.desc}
      value={c.local}
      disabled={disabled}
      placeholder={textPlaceholder(f, item, s.systemTimeZone)}
      invalid={!!s.errors[name]}
      spellCheck={false}
      onValueChange={c.edit}
      onFocus={() => (c.inside.current = true)}
      onBlur={flush}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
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

/** 单位是 token 的按 k token 显示、改 */
const K_TOKEN = 'k token';
const THOUSAND = 1000;

function NumberCtl({
  f,
  item,
  id,
  disabled,
  slide,
}: CtlProps & {
  item: ValueItem;
  slide?: SlideSpec;
}) {
  const s = useSettings();
  const name = f.name;
  const scale = f.unit === 'token' ? THOUSAND : 1;
  const { min, max } = item.kind === 'int' ? item : {};
  return (
    <Num
      id={id}
      label={f.label}
      value={valueOf(s, name) as number}
      unit={scale === 1 ? f.unit : K_TOKEN}
      min={min}
      max={max}
      step={scale === 1 ? f.step : undefined}
      scale={scale}
      slide={slide ?? SLIDES[name] ?? slideOf(min, max, f.step)}
      def={typeof item.default === 'number' ? item.default : undefined}
      disabled={disabled}
      invalid={!!s.errors[name]}
      onSave={(v) => {
        if (v !== null) void commit(name, v);
      }}
      onEscape={() => {
        if (!(name in s.pending)) return false;
        revert(name);
        return true;
      }}
    />
  );
}

/** 只许几个值的整数项：一排互斥的按钮，点哪个存哪个；按钮上写数加单位 */
function OptionsCtl({
  f,
  options,
  disabled,
}: Pick<CtlProps, 'f' | 'disabled'> & { options: number[] }) {
  const s = useSettings();
  const value = valueOf(s, f.name) as number;
  return (
    <Seg
      className="set-seg"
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

function Control(p: CtlProps & { slide?: SlideSpec }) {
  const { f, item, id, disabled } = p;
  const s = useSettings();
  switch (item.kind) {
    case 'int':
      return item.options ? (
        <OptionsCtl f={f} options={item.options} disabled={disabled} />
      ) : (
        <NumberCtl {...p} />
      );
    case 'switch':
      return (
        <Switch
          id={id}
          checked={valueOf(s, f.name) as boolean}
          disabled={disabled}
          onChange={(on) => void commit(f.name, on)}
          aria-label={f.label || f.desc}
        />
      );
    case 'words':
      return <WordChips f={f} item={item} disabled={disabled} />;
    default:
      return <TextCtl f={f} item={item} id={id} disabled={disabled} />;
  }
}

/**
 * 一行设置。核心服务没有这一项（版本旧）时不显示。名称是空的（用户删掉的）时，说明升上来当名称。
 * 左右两栏里的数字占满名称下面一行；slide 是这一处自己定的滑杆两头
 */
export function SettingRow({ f, slide }: { f: FieldDef; slide?: SlideSpec }) {
  const s = useSettings();
  const disabled = useLinkPhase() === 'down';
  const narrow = useNarrow();
  if (f.locked) return <TokenRow f={f} />;
  const item = s.items[f.name];
  if (!isValueItem(item)) return null;
  return (
    <Row
      data-key={f.name}
      name={f.label || f.desc}
      desc={
        (f.label && f.desc) || f.status ? (
          <>
            {f.label && f.desc}
            {/* 插件报的一行状态（ADR-0025），照原样显示 */}
            {f.status && <span className="set-report">{f.status}</span>}
          </>
        ) : undefined
      }
      stack={f.wide || (narrow && item.kind !== 'switch')}
      status={<RowState name={f.name} />}
      error={<RowError name={f.name} label={f.label} />}
    >
      <Control f={f} item={item} id={'st-' + f.name} disabled={disabled} slide={slide} />
    </Row>
  );
}

/** 同一项设置，名称在上、框在下：没装上的插件的主机名、id，和密钥排在一张卡片里 */
export function SettingField({ f }: { f: FieldDef }) {
  const item = useSettings().items[f.name];
  const disabled = useLinkPhase() === 'down';
  if (!isValueItem(item)) return null;
  return (
    <Field
      dataKey={f.name}
      label={f.label}
      desc={f.desc}
      note={<RowState name={f.name} />}
      error={<RowError name={f.name} label={f.label} />}
    >
      <Control f={f} item={item} id={'st-' + f.name} disabled={disabled} />
    </Field>
  );
}

/** Bot token：只读，写已设置还是未设置（看启动项），不能改 */
function TokenRow({ f }: { f: FieldDef }) {
  const s = useSettings();
  const set = s.startup.some((x) => x.name === f.name && 'secret' in x && x.set);
  return (
    <Row name={f.label} tags={<Tag>只读</Tag>} desc={f.desc}>
      <Mark tone={set ? undefined : 'dim'}>{set ? '已设置' : '未设置'}</Mark>
    </Row>
  );
}
