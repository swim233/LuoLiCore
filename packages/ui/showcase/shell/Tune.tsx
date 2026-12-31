import type { CSSProperties, ReactNode } from 'react';
import { Button, Seg, Switch } from '../../src/controls';
import { Input, Select, Slider, Textarea } from '../../src/forms';
import { withCurrent } from '../lib/demo';
import type { Control, Values } from '../pages/types';

/* 「调节」卡片：每个能调的项一格，名称在前、控件在后，用库自己的控件（下拉选择、分段选择、开关、输入框、多行输入、滑块），都带读屏的名称。
   下拉选择的当前值不在选项里时（舞台里选了别的，比如「很多项」里的第 20 个），选项里补上这一项，调节的格子才和舞台一致。
   改了马上通过 onChange 交出去（整份新的值），舞台和用法代码跟着变；右上角「恢复默认」在各项都是初始值时不能点 */
type Value = string | number | boolean;

/** 分段选择在一格里放不放得下，按字数估：汉字 14、别的 8，每项两边留白 24，一格能给控件大约 190 */
const widthOf = (s: string) => [...s].reduce((n, ch) => n + (ch > '\u2e7f' ? 14 : 8), 0);
const isWide = (c: Control) =>
  c.kind === 'seg' &&
  widthOf(c.label) + c.options.reduce((n, [, text]) => n + widthOf(text) + 24, 0) > 215;

function Cell({
  control: c,
  value,
  onChange,
}: {
  control: Control;
  value: Value;
  onChange: (v: Value) => void;
}) {
  let ctl: ReactNode;
  if (c.kind === 'select')
    ctl = (
      <Select
        size="md"
        aria-label={c.label}
        options={withCurrent(c.options, String(value)).map(([v, label]) => ({ value: v, label }))}
        value={String(value)}
        onValueChange={(v) => v != null && onChange(v)}
      />
    );
  else if (c.kind === 'seg')
    ctl = <Seg label={c.label} value={String(value)} items={c.options} onPick={onChange} />;
  else if (c.kind === 'switch')
    ctl = <Switch aria-label={c.label} checked={value === true} onChange={onChange} />;
  else if (c.kind === 'text')
    ctl = <Input size="md" aria-label={c.label} value={String(value)} onValueChange={onChange} />;
  else if (c.kind === 'multiline')
    ctl = (
      <Textarea
        size="md"
        aria-label={c.label}
        minRows={1}
        maxRows={4}
        value={String(value)}
        onChange={(e) => onChange(e.target.value)}
      />
    );
  else
    ctl = (
      <Slider
        size="md"
        aria-label={c.label}
        value={Number(value)}
        onValueChange={onChange}
        min={c.min}
        max={c.max}
        step={c.step}
        unit={c.unit}
      />
    );
  return (
    <div
      className="sp-cell"
      data-kind={c.kind}
      data-key={c.key}
      data-wide={isWide(c) ? '' : undefined}
    >
      <span className="sp-cell-label">{c.label}</span>
      <span className="sp-cell-ctl">{ctl}</span>
    </div>
  );
}

export function Tune({
  controls,
  values,
  changed,
  onChange,
  onReset,
}: {
  controls: readonly Control[];
  values: Values;
  changed: boolean;
  /** 改了一项：给整份新的值 */
  onChange: (next: Values) => void;
  onReset: () => void;
}) {
  /* 带 hidden 的项不画格子（值照旧在 values 里） */
  const shown = controls.filter((c) => !c.hidden);
  return (
    <section className="sp-card sp-tune" data-card="调节">
      <header className="sp-card-head">
        <h3>调节</h3>
        <Button size="sm" variant="ghost" disabled={!changed} onClick={onReset}>
          恢复默认
        </Button>
      </header>
      <div
        className="sp-tune-grid"
        style={
          {
            '--sp-tune-3': Math.min(3, shown.length),
            '--sp-tune-2': Math.min(2, shown.length),
          } as CSSProperties
        }
      >
        {shown.map((c) => (
          <Cell
            key={c.key}
            control={c}
            value={values[c.key] ?? c.init}
            onChange={(x) => onChange({ ...values, [c.key]: x })}
          />
        ))}
      </div>
    </section>
  );
}
