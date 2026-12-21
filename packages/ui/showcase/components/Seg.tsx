/* 展示页外壳自己的分段选择（顶栏的动画开关和缩放、页首的「舞台的底」、提示条的停留时间、曲线的时长用）：一排互斥的按钮，aria-pressed 表示当前项。
   和库的分段选择（controls 里的 Seg）是两个东西：值可以是数字，窄了折行，钮高 28；样式在 showcase.css 的 .sc-seg。被展示的东西里的分段选择用库的 */
export function Seg<T extends string | number>({
  label,
  value,
  items,
  onPick,
}: {
  label: string;
  value: T;
  items: readonly (readonly [T, string])[];
  onPick: (v: T) => void;
}) {
  return (
    <div className="sc-seg" role="group" aria-label={label}>
      {items.map(([v, text]) => (
        <button
          key={String(v)}
          type="button"
          data-v={String(v)}
          aria-pressed={v === value}
          onClick={() => onPick(v)}
        >
          {text}
        </button>
      ))}
    </div>
  );
}
