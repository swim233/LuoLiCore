import { Button } from '../../../src/controls';
import { CopyName } from '../../components/CopyName';
import { readTiers } from '../../lib/tiers';

/* 控件的高度（四档）和版面的尺寸（栏里的边距、栏头、全屏的左右栏、时间线两边）：从 tokens.css 读，不查样式（高度没法按属性查，靠零件保证） */

const HEIGHT_SIZES = [
  ['xs', '最小'],
  ['sm', '小'],
  ['md', '默认'],
  ['lg', '大'],
] as const;

/** 版面的尺寸：变量名后面的一段 → 用在哪 */
const LAYOUT_NOTES: Record<string, string> = {
  'col-inset': '栏里：字和图形的边缘离栏边',
  'card-inset': '卡片里：字和图形的边缘离卡片边',
  'row-bleed': '看不见边的行：底往外多出的',
  'col-head-h': '栏头的高',
  'col-left-w': '全屏的左栏宽',
  'col-right-w': '全屏的右栏宽',
  'timeline-inset': '时间线两边留的',
};

export function SizeScale() {
  const heights = readTiers((n) => n.startsWith('--ll-ctl-h-'));
  const layout = readTiers((n) => /^--ll-(col-|card-inset|row-bleed|timeline-inset)/.test(n));
  return (
    <section className="sc-group" id="scale-size" data-group="scale-size">
      <h3 className="sc-h3">
        控件的高度 <span className="sc-count">{heights.length} 档</span>
      </h3>
      <div className="sc-tiers">
        {HEIGHT_SIZES.map(([size, label]) => {
          const t = heights.find((h) => h.name === `--ll-ctl-h-${size}`);
          return (
            <div className="sc-tier" key={size} data-tier={`--ll-ctl-h-${size}`}>
              <div className="sc-tier-name">
                <CopyName name={`--ll-ctl-h-${size}`} />
                <span className="sc-px">{t ? `${t.px}px` : ''}</span>
              </div>
              <div className="sc-tier-samples">
                <div>
                  <Button size={size}>{label}</Button>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      <h4 className="sc-h4">版面的尺寸</h4>
      <div className="sc-tiers">
        {layout.map((t) => (
          <div className="sc-tier" key={t.name} data-tier={t.name}>
            <div className="sc-tier-name">
              <CopyName name={t.name} />
              <span className="sc-px">{t.px}px</span>
            </div>
            <div className="sc-tier-samples">
              <div className="sc-dim">{LAYOUT_NOTES[t.name.replace('--ll-', '')] ?? ''}</div>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
