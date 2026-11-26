/* 光面里的两层：光（两团，各自慢慢挪）和抖动。放在 .ll-lit 窗口里最前面，都在内容下面（样式见 surfaces/lit.css）。
   光的颜色、圆心、挪动的时长由 .ll-lit 上的变量给；抖动的贴图由 startLitGrain() 写进变量 */
export function LitLayers() {
  return (
    <>
      <span className="ll-lit-glow" aria-hidden="true">
        <i className="ll-lit-o1" />
        <i className="ll-lit-o2" />
      </span>
      <i className="ll-lit-grain" aria-hidden="true" />
    </>
  );
}
