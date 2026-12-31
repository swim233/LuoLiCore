import { JumpDown } from '../../components/JumpDown';
import type { Session } from '../../model/nowModel';
import { useDayNow, useHeld } from './hooks';
import { CardLine, DayLine, FullLine } from './TermLine';
import { termItems } from './term-items';
import type { TermItem } from './term-items';
import type { Host } from './term-memory';
import { useTerm } from './use-term';

/* 「此刻」的终端：一个会话最近的话、思考、工具调用和回复，从上到下。整页中间那一栏和右列的卡片都用它，行的排法不同（TermLine.tsx）。
   怎么滚、怎么贴底见 use-term.ts。形变开头要量每一行在哪，所以挂上的那一次提交里就滚到了底 */

/* 一轮开头的分隔线占多高、没量过的一行先按多高排：和 now-term.css 里的一致 */
const ROUND = { card: 20, full: 24 };
const ROW = { card: 26, full: 32 };
const DAY = { card: 33, full: 44 };
/* 洛璃的话按字数猜折成几行 */
const SAID = { card: { per: 25, lh: 23, pad: 6 }, full: { per: 48, lh: 24, pad: 8 } };

const estimateOf = (host: Host) => (item: TermItem) => {
  if ('day' in item) return DAY[host];
  const extra = item.cut ? ROUND[host] : 0;
  if (item.line.kind !== 'luoli') return ROW[host] + extra;
  const { per, lh, pad } = SAID[host];
  return Math.max(1, Math.ceil((item.line.text ?? '').length / per)) * lh + pad + extra;
};
const estimate = { card: estimateOf('card'), full: estimateOf('full') };

/** from：一开始停在哪边记着的位置（从卡片展开成整页时接着卡片的），不写就是自己的 */
export function Terminal({
  session,
  host,
  from = host,
}: {
  session: Session;
  host: Host;
  from?: Host;
}) {
  const shown = useHeld([...session.lines]);
  /* 整页里不写最后那行用量：右栏已经写了 */
  const lines = host === 'full' ? shown.filter((l) => l.kind !== 'stats') : shown;
  const dayNow = useDayNow();
  const items = termItems(lines, dayNow);
  const t = useTerm({
    session,
    host,
    from,
    items,
    estimate: estimate[host],
    overscan: 6,
    round: host === 'card' ? ROUND.card : undefined,
  });
  const Row = host === 'full' ? FullLine : CardLine;
  return (
    <div className="now-term" data-host={host} {...t.focusHandlers}>
      <div
        className="now-term-sc ll-col-scroll"
        ref={t.clipRef}
        role="log"
        aria-live="polite"
        aria-label="实时对话"
        data-conv={session.convId}
        data-fly-clip=""
        data-over={t.over ? '' : undefined}
        {...t.handlers}
      >
        <div className="now-term-rows" ref={t.rowsRef} style={{ height: t.height }}>
          {t.rows.map(({ key, index, top }) => {
            const item = items[index];
            if (!item) return null;
            const isLine = 'line' in item;
            const fresh = t.isNew(item.id);
            return (
              <div
                key={key}
                ref={t.measure}
                data-index={index}
                data-round={isLine && item.cut ? '' : undefined}
                className={fresh ? 'is-new' : undefined}
                style={{ top }}
                data-ride=""
              >
                {isLine && item.cut && <hr className="now-cut" data-late="" />}
                {isLine ? (
                  <Row
                    line={item.line}
                    ver={t.vers.get(item.id) || 0}
                    fresh={fresh}
                    convId={session.convId}
                    onView={t.onView}
                    onRowStep={t.onRowStep}
                    root={t.clipRef}
                  />
                ) : (
                  <DayLine value={item.day} now={dayNow} />
                )}
              </div>
            );
          })}
        </div>
      </div>
      {/* 钮浮在字上面。卡片展开时它不跟着走，字要从它上面过：先淡掉 */}
      <div data-late={host === 'card' ? '' : undefined}>
        <JumpDown shown={t.far} onClick={t.toLatest} />
      </div>
    </div>
  );
}
