import { CopyName } from '../../components/CopyName';
import { spaceTiers } from '../../lib/tiers';

/* 间距：每档一个条块 */

export function SpaceScale() {
  const tiers = spaceTiers();
  return (
    <section className="sc-group" id="scale-space" data-group="scale-space">
      <h3 className="sc-h3">
        间距 <span className="sc-count">{tiers.length} 档</span>
      </h3>
      <div className="sc-tiers is-bars">
        {tiers.map((t) => (
          <div className="sc-tier" key={t.name} data-tier={t.name}>
            <div className="sc-tier-name">
              <CopyName name={t.name} />
              <span className="sc-px">{t.px}px</span>
            </div>
            <div className="sc-space-viz">
              <div className="sc-space-cell" data-viz="bar">
                <span className="sc-space-cap">实际像素</span>
                <div className="sc-bar-track">
                  <i className="sc-bar-fill" style={{ width: `var(${t.name})` }} />
                </div>
              </div>
              <div className="sc-space-cell" data-viz="gap">
                <span className="sc-space-cap">两个 24px 方块的间隔</span>
                <div className="sc-gap-demo" style={{ gap: `var(${t.name})` }}>
                  <i />
                  <i />
                </div>
              </div>
              <div className="sc-space-cell" data-viz="x4">
                <span className="sc-space-cap">放大 4 倍</span>
                <div className="sc-bar-track">
                  <i className="sc-bar-fill" style={{ width: `calc(var(${t.name}) * 4)` }} />
                </div>
              </div>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
