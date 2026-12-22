import { Button, Empty, Seg } from '@luoli/ui/controls';
import { setPrefs, usePrefs } from '../../lib/prefs';
import { loadHistory } from '../../model/sync';
import { RANGE_KEYS, RANGE_LABELS } from './range';
import type { RangeKey } from './range';

/* 时间范围的选择（卡片和全屏共用一个，记在浏览器里）和过去的数读不到时的一块。样式在 styles/stats-range.css。 */

/** 「7 天」里的空格单独包一层：卡片很窄时收掉 */
const label = (text: string) => {
  const [n, unit] = text.split(' ');
  return unit ? (
    <>
      {n}
      <span className="tr-sp"> </span>
      {unit}
    </>
  ) : (
    text
  );
};
const ITEMS = RANGE_KEYS.map((k) => [k, label(RANGE_LABELS[k])] as const);

export function RangeSeg({ className }: { className?: string }) {
  const range = usePrefs((p) => p.statsRange);
  return (
    <Seg<RangeKey>
      className={className ? `tk-seg st-range ${className}` : 'tk-seg st-range'}
      label="时间范围"
      value={range}
      items={ITEMS}
      onPick={(v) => setPrefs({ statsRange: v })}
      /* 双击钮和钮之间的空不进全屏 */
      data-no-open=""
    />
  );
}

export function HistoryFailed({ flat }: { flat?: boolean }) {
  return (
    <Empty
      flat={flat}
      title="历史数据读取失败"
      action={
        <Button size="sm" onClick={() => void loadHistory()}>
          重试
        </Button>
      }
    />
  );
}
