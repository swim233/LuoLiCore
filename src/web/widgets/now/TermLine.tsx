import { memo, useEffect, useState } from 'react';
import type { ReactNode, RefObject } from 'react';
import { Hl, Pic, Typed } from '@luoli/ui/chat';
import { formatDay, fullDay } from '@luoli/ui/controls';
import { fmtTime } from '@luoli/ui/util';
import { nowModel } from '../../model/nowModel';
import type { Line } from '../../model/nowModel';
import { lineImageMark, useLineImageOpener } from '../../model/open-image';
import { markOf } from '../../model/quote';
import { useAssistantName } from '../../model/who';
import { UNSETTLED } from './grow';
import { useHeld } from './hooks';
import { ThinkStep, ToolStep } from './Step';
import type { OnRowStep, OnView } from './Step';
import type { Host } from './term-memory';

/* 「此刻」终端里的一行，两种排法：整页里是时间、名字、正文三列（FullLine），卡片里是一行一条的摘要（CardLine）。
   两边写着同名 data-fly（行的 id）的字，展开成整页时从一处飞到另一处，所以那几个字单独包一层、两边写得一样 */

export interface LineProps {
  line: Line;
  /** 行对象是就地改的，靠它知道要重画 */
  ver: number;
  /** 终端开着时刚来的 */
  fresh: boolean;
  convId: string;
  onView: OnView;
  onRowStep: OnRowStep;
  /** 终端自己的滚动区 */
  root: RefObject<HTMLElement | null>;
}

/* 洛璃说的一行。文字是 nowModel 里就地累加的（line.text），到一批来一次 delta：这里自己订阅，只重画这一行；
   卡片和整页各挂各的、各按全文放，同一步。说完以后还是同一个组件，节点不换 */
function Said({ line, convId }: { line: Line; convId: string }) {
  const live = !!line.streaming;
  const [text, setText] = useState(line.text || '');
  useEffect(() => {
    setText(line.text || ''); // 挂上到订阅之间来的字
    if (!live) return;
    return nowModel.sub((type, cid, l) => {
      if (type === 'delta' && cid === convId && l === line) setText(l.text || '');
    });
  }, [line, convId, live]);
  return (
    <Typed
      streamId={convId}
      cursor="block"
      unsettled={UNSETTLED}
      text={useHeld(text, live)}
      streaming={live}
      lingerUntil={line.lingerUntil || 0}
    />
  );
}

/** 别人说的话。飞的只有网址前面的一段：里面有链接的不能当一行字飞，只能两份叠着淡 */
function Words({ line, draw }: { line: Line; draw: (text: string) => ReactNode }) {
  const text = line.text!;
  const link = text.search(/https?:\/\//);
  const head = link > 0 ? text.slice(0, link) : text;
  return (
    <>
      <span data-fly={line.id}>{draw(head)}</span>
      {head !== text && <span data-late="">{draw(text.slice(link))}</span>}
    </>
  );
}

/** 洛璃的话两边排法不同，只能两份叠着淡：说完了、只有一行的才飞，折行的叠着看得出双边 */
const shortSaid = (l: Line) =>
  !l.streaming && l.text && l.text.length <= 24 && !l.text.includes('\n') ? l.id : undefined;

/** 状态（等待合并、重试、出错、任务触发……）、用量：前面一个小点，和步骤的字对齐。用量整页里不写，没有地方可飞 */
function Note({ line }: { line: Line }) {
  const look = line.err ? 'bad' : line.retry ? 'warn' : line.kind === 'stats' ? 'stats' : undefined;
  return (
    <div className="now-note" data-look={look} title={line.title}>
      <span data-fly={look === 'stats' ? undefined : line.id}>{line.text}</span>
    </div>
  );
}

/** 小图多大：卡片里只占两行字高，一排放不下的写还有几张 */
const PIC = {
  card: { w: 52, h: 40, max: 5 },
  full: { w: 112, h: 84, max: Infinity },
};
/** 一行里的图：一排一样高的小图，点开看大图，只在这一行里翻。方的（多是贴纸）不裁；动态贴纸只显示缩略图，没有底 */
function Pics({
  line,
  host,
  convId,
  root,
}: Pick<LineProps, 'line' | 'convId' | 'root'> & { host: Host }) {
  const open = useLineImageOpener(line, convId, root);
  const { w, h, max } = PIC[host];
  const images = line.images!;
  return (
    <div className="now-pics">
      {images.slice(0, max).map((img, i) => (
        <span key={i} className="now-pic" data-sticker={img.motion ? '' : undefined}>
          <Pic
            info={{
              src: img.src,
              width: img.motion || img.width === img.height ? h : w,
              height: h,
            }}
            onOpen={() => open(i)}
            openMark={lineImageMark(line, i)}
          />
        </span>
      ))}
      {images.length > max && <span className="now-pics-n">+{images.length - max}</span>}
    </div>
  );
}

export const FullLine = memo(function FullLine({
  line,
  fresh,
  convId,
  onView,
  onRowStep,
  root,
}: LineProps) {
  const luoli = useAssistantName();
  const pics = line.images?.length ? (
    <Pics line={line} host="full" convId={convId} root={root} />
  ) : null;
  let who: string | undefined;
  let body: ReactNode;
  if (line.kind === 'user') {
    who = line.name;
    // 转发自、回复了哪一条：正文前面一小段淡的字（只写名称）
    const mark = markOf(line.quote, luoli);
    body = (
      <>
        {mark && <span className="now-mark">{mark}</span>}
        {line.text && <Words line={line} draw={(t) => <Hl text={t} hits={false} plain />} />}
        {pics}
      </>
    );
  } else if (line.kind === 'luoli') {
    who = luoli;
    body = (
      <div data-fly={shortSaid(line)}>
        <Said line={line} convId={convId} />
      </div>
    );
  } else if (line.kind === 'think')
    body = (
      <ThinkStep line={line} host="full" convId={convId} onView={onView} onRowStep={onRowStep} />
    );
  else if (line.kind === 'tool')
    body = (
      <ToolStep
        line={line}
        host="full"
        fresh={fresh}
        onView={onView}
        onRowStep={onRowStep}
        pics={pics}
      />
    );
  else body = <Note line={line} />;
  return (
    <div className="now-r" data-kind={line.kind}>
      <time className="now-r-t" data-late="">
        {who !== undefined && fmtTime(line.at)}
      </time>
      <span className="now-r-who" title={who} data-late="">
        {who}
      </span>
      <div className="now-r-main">{body}</div>
    </div>
  );
});

export const CardLine = memo(function CardLine({
  line,
  convId,
  onView,
  onRowStep,
  root,
}: LineProps) {
  const luoli = useAssistantName();
  const pics = line.images?.length ? (
    <Pics line={line} host="card" convId={convId} root={root} />
  ) : null;
  if (line.kind === 'luoli') {
    return (
      <div className="now-l" data-kind="luoli">
        <div data-fly={shortSaid(line)}>
          <Said line={line} convId={convId} />
        </div>
      </div>
    );
  }
  if (line.kind === 'think' || line.kind === 'tool')
    return (
      <div className="now-l" data-kind="step">
        {line.kind === 'think' ? (
          <ThinkStep
            line={line}
            host="card"
            convId={convId}
            onView={onView}
            onRowStep={onRowStep}
          />
        ) : (
          <ToolStep line={line} host="card" onView={onView} onRowStep={onRowStep} pics={pics} />
        )}
      </div>
    );
  if (line.kind !== 'user')
    return (
      <div className="now-l">
        <Note line={line} />
      </div>
    );
  const mark = markOf(line.quote, luoli);
  return (
    <div className="now-l" data-kind="user" data-only-pics={pics && !line.text ? '' : undefined}>
      <em>{line.name}</em>
      {mark && <span className="now-mark">{mark}</span>}
      {line.text && <Words line={line} draw={(t) => t} />}
      {pics}
    </div>
  );
});

/** 换日：居中一个日期，两边细线 */
export function DayLine({ value, now }: { value: number; now: number }) {
  return (
    <div className="now-day" data-late="">
      <time dateTime={fullDay(value)} title={fullDay(value)}>
        {formatDay(value, now)}
      </time>
    </div>
  );
}
