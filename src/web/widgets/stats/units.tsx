import { Tooltip } from '@luoli/ui/overlay';
import { nf } from '@luoli/ui/util';
import type { Cue } from './anim/cues';
import { AnimNum } from './anim/AnimNum';
import { abbrCount, unitParts } from './format';

/* 数里的单位（K、M、%、秒、分）单独包一层，灰、比数字小。卡片和全屏共用；样式在 card-stats.css，全屏的字号在 stats-full.css */
export const withUnits = (text: string) =>
  unitParts(text).map((p, i) =>
    p.unit ? (
      <i className="st-unit" key={i}>
        {p.text}
      </i>
    ) : (
      p.text
    ),
  );

/* 消耗分布里单位单独占一格（没有单位时空着）：几行的数字右边对齐、单位左边对齐 */
const withUnitSlot = (text: string) => {
  const parts = unitParts(text);
  return (
    <>
      {parts.find((p) => !p.unit)?.text}
      <i className="st-unit tf-use-unit">{parts.find((p) => p.unit)?.text}</i>
    </>
  );
};

/* 全屏里缩写的 token 数：看得见的是缩写；完整的数在提示气泡里，读屏念的也是完整的数（气泡读屏念不到）。
   slot：单位占固定宽的一格；align、className、side 给用的地方排版 */
export function TokenNum({
  value,
  cue,
  slot,
  align,
  className,
  side,
}: {
  value: number;
  cue: Cue;
  slot?: boolean;
  align?: 'end';
  className?: string;
  side?: 'top' | 'right';
}) {
  return (
    <Tooltip content={nf(value)} side={side}>
      <span className={className}>
        <span aria-hidden="true">
          <AnimNum
            value={value}
            fmt={abbrCount}
            cue={cue}
            align={align}
            render={slot ? withUnitSlot : withUnits}
          />
        </span>
        <span className="sr-only">{nf(value)}</span>
      </span>
    </Tooltip>
  );
}
