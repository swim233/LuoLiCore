import { CopyName } from '../../components/CopyName';
import { dedicatedText, textTiers } from '../../lib/tiers';

/* 字号：每档两行示例（界面字体、等宽字体），专用值（统计数字的 28 和 42）一排 */

export function FontScale() {
  const tiers = textTiers();
  const dedicated = dedicatedText();
  return (
    <section className="sc-group" id="scale-font" data-group="scale-font">
      <h3 className="sc-h3">
        字号 <span className="sc-count">{tiers.length} 档</span>
      </h3>
      <div className="sc-tiers">
        {tiers.map((t) => (
          <div className="sc-tier" key={t.name} data-tier={t.name}>
            <div className="sc-tier-name">
              <CopyName name={t.name} />
              <span className="sc-px">{t.px}px</span>
            </div>
            <div className="sc-tier-samples">
              <div style={{ fontSize: `var(${t.name})`, fontFamily: 'var(--ll-font-ui)' }}>
                星空观测站 Stargazing Club 12:30 · 0123456789
              </div>
              <div
                className="sc-dim"
                style={{ fontSize: `var(${t.name})`, fontFamily: 'var(--ll-font-mono)' }}
              >
                星空观测站 const stars = 12.5; // 0123456789
              </div>
            </div>
          </div>
        ))}
      </div>

      <h4 className="sc-h4">专用值</h4>
      <div className="sc-figures">
        {dedicated.map((d) => (
          <div className="sc-figure" key={d.name} data-tier={d.name}>
            <div className="sc-tier-name">
              <CopyName name={d.name} />
              <span className="sc-px">{d.px}px</span>
              <span className="sc-tag is-ded">专用，不在档上</span>
            </div>
            <b style={{ fontSize: `var(${d.name})` }}>1,284</b>
            <span className="sc-dim">
              {d.px === 28 ? '今日概况数字格里的数字' : '今日概况头条的大数字'}
            </span>
          </div>
        ))}
      </div>
    </section>
  );
}
