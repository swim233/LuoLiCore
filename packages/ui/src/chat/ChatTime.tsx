import { fullTime, validTime } from '../controls/time';
import { fmtTime } from '../util';

/** 对话里的时间：只写几点（哪一天由换日的一行说），停上去看完整的年月日时分秒 */
export function ChatTime({ at }: { at: number | Date }) {
  if (!validTime(at)) return null;
  return (
    <time dateTime={new Date(at).toISOString()} title={fullTime(at)}>
      {fmtTime(+at)}
    </time>
  );
}
