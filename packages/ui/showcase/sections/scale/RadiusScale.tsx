import { CopyName } from '../../components/CopyName';
import { Stage } from '../../components/Stage';
import { cssVar } from '../../lib/css-read';
import { parsePx, radiusTiers } from '../../lib/tiers';

/* 圆角：每档一个方块，专用值单独一排 */

const px = (v: number | null) => (v == null ? '' : `${v}px`);

export function RadiusScale() {
  const tiers = radiusTiers();
  const litPx = parsePx(cssVar('--ll-radius-lit'));
  return (
    <section className="sc-group" id="scale-radius" data-group="scale-radius">
      <h3 className="sc-h3">
        圆角 <span className="sc-count">{tiers.length} 档</span>
      </h3>
      <div className="sc-tiers is-squares">
        {tiers.map((t) => (
          <div className="sc-tier" key={t.name} data-tier={t.name}>
            <div className="sc-square" style={{ borderRadius: `var(${t.name})` }} />
            <div className="sc-tier-name">
              <CopyName name={t.name} />
              <span className="sc-px">{t.px}px</span>
            </div>
          </div>
        ))}
      </div>

      <h4 className="sc-h4">专用值</h4>
      <div className="sc-tiers is-squares is-special">
        <div className="sc-tier" data-tier="--ll-radius-window">
          <Stage kind="page" className="sc-square-stage">
            <div
              className="sc-square is-window"
              style={{ borderRadius: 'var(--ll-radius-window)' }}
            />
          </Stage>
          <div className="sc-tier-name">
            <CopyName name="--ll-radius-window" />
            <span className="sc-px">22px</span>
          </div>
          <span className="sc-tag is-ded">专用，不在档上</span>
        </div>
        <div className="sc-tier" data-tier="--ll-radius-lit">
          <Stage kind="page" className="sc-square-stage">
            <div className="sc-square" style={{ borderRadius: 'var(--ll-radius-lit)' }} />
          </Stage>
          <div className="sc-tier-name">
            <CopyName name="--ll-radius-lit" />
            <span className="sc-px">{px(litPx)}</span>
          </div>
          <span className="sc-tag is-ded">专用，不在档上</span>
        </div>
        <div className="sc-tier" data-tier="--ll-bubble-radius">
          <Stage kind="lit" className="sc-square-stage">
            <div
              className="sc-square is-bubble"
              style={{
                borderRadius:
                  'var(--ll-bubble-radius) var(--ll-bubble-radius) var(--ll-bubble-radius) var(--ll-bubble-radius-tail)',
              }}
            />
          </Stage>
          <div className="sc-tier-name">
            <CopyName name="--ll-bubble-radius" />
            <span className="sc-px">16px</span>
          </div>
          <div className="sc-tier-name">
            <CopyName name="--ll-bubble-radius-tail" />
            <span className="sc-px">5px</span>
          </div>
          <span className="sc-tag is-ded">专用，不在档上</span>
        </div>
      </div>
    </section>
  );
}
