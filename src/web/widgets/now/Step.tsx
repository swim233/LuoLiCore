import { useContext, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { DEFAULT_LABELS, FlowText } from '@luoli/ui/chat';
import { Chevron, Spinner } from '@luoli/ui/controls';
import { IconX } from '@luoli/ui/icons';
import { nowModel } from '../../model/nowModel';
import type { Line } from '../../model/nowModel';
import { skippedText } from '../../model/parts';
import { fmtElapsed } from '../../model/status-bar';
import { DETAIL_LINES, PARAM_LINES, paramRows, paramsValue } from './detail';
import { Clip, Grow, UNSETTLED, useRemeasure } from './grow';
import type { OnStep } from './grow';
import { useHeld } from './hooks';
import { StepIcon } from './icons';
import { FreshReplies, isFresh, isOpen, stepText } from './step-view';
import type { Host } from './term-memory';

/* 「此刻」里的一步，卡片和整页共用（卡片里行矮一点，不写耗时）：一行头（点了开合），下面是想的内容，或者工具的参数和结果。
   内容限高、超出的裁掉（不在终端里再套一个滚动区），真的裁掉了才出「显示全部」。什么时候开着见 step-view.ts */

export type OnView = (line: Line, view: Pick<Line, 'open' | 'all'>) => void;
/** 这一行的高度过渡走了一帧 */
export type OnRowStep = (line: Line, p: number) => void;

/* 上一次量到的裁没裁：行滚出视野又画回来时第一次就按它排，行高不会先矮后高。卡片和整页限的行数不同，各记各的 */
const clippedBefore: Record<Host, WeakMap<Line, Set<string>>> = {
  card: new WeakMap(),
  full: new WeakMap(),
};

/** 哪几块裁掉了（一步里的几块共用一个「显示全部」） */
function useClipped(line: Line, host: Host) {
  const [set, setSet] = useState(() => clippedBefore[host].get(line) ?? new Set<string>());
  const mark = (key: string) => (clipped: boolean) =>
    setSet((prev) => {
      if (prev.has(key) === clipped) return prev;
      const next = new Set(prev);
      if (clipped) next.add(key);
      else next.delete(key);
      clippedBefore[host].set(line, next);
      return next;
    });
  return { any: set.size > 0, mark };
}

/** 行头：图标、写什么、耗时、小箭头。没有内容可看的（can 为假）不给箭头，位置留着 */
function Head({
  line,
  host,
  can,
  onView,
}: Pick<StepProps, 'line' | 'host' | 'onView'> & { can: boolean }) {
  const open = can && isOpen(line, host, useContext(FreshReplies));
  const bad = line.ok === false;
  const side =
    host === 'full' &&
    (line.skipped
      ? skippedText(line.skipped)
      : line.kind === 'tool' && line.done && line.ms !== undefined && fmtElapsed(line.ms));
  return (
    <button
      type="button"
      className="now-step"
      data-run={line.done ? undefined : ''}
      tabIndex={can ? undefined : -1}
      aria-disabled={!can}
      aria-expanded={can ? open : undefined}
      onClick={() => can && onView(line, { open: !open, all: false })}
    >
      <StepIcon kind={line.kind === 'tool' ? 'tool' : 'think'} />
      <span className="now-step-t" data-fly={line.id}>
        {stepText(line)}
      </span>
      {!line.done && (
        <Spinner
          role="img"
          aria-hidden={line.kind === 'think'}
          aria-label={DEFAULT_LABELS.calling}
        />
      )}
      <span
        className="now-step-d"
        data-bad={bad ? '' : undefined}
        data-late={host === 'full' ? '' : undefined}
      >
        {bad && <IconX role="img" aria-label={DEFAULT_LABELS.error} />}
        {side}
      </span>
      <Chevron />
    </button>
  );
}

function More({ line, clipped, onView }: { line: Line; clipped: boolean; onView: OnView }) {
  const shown = clipped || !!line.all;
  const had = useRef(shown);
  if (!shown) return null;
  return (
    <button
      className={had.current ? 'now-more' : 'now-more now-new'}
      type="button"
      onClick={() => onView(line, { all: !line.all })}
    >
      {line.all ? '收起' : '显示全部'}
    </button>
  );
}

interface StepProps {
  line: Line;
  host: Host;
  convId: string;
  onView: OnView;
  onRowStep: OnRowStep;
}

/** 思考。进行中逐字接在下面：这里自己订阅，只重画这一行 */
export function ThinkStep({ line, host, convId, onView, onRowStep }: StepProps) {
  const [, setN] = useState(0);
  useEffect(() => {
    if (line.done) return;
    setN((n) => n + 1); /* 挂上到订阅之间来的字 */
    return nowModel.sub((type, cid, l) => {
      if (type === 'think' && cid === convId && l === line) setN((n) => n + 1);
    });
  }, [line, convId, line.done]);
  const { any, mark } = useClipped(line, host);
  const text = useHeld(line.text ?? '', !line.done);
  const fresh = useContext(FreshReplies);
  const open = isOpen(line, host, fresh);
  /* 开着的时候还在想的留最后几行，想完了停在原样；想完以后才点开的从头看 */
  const wasOpen = useRef(false);
  const tail = useRef(false);
  if (open && !wasOpen.current) tail.current = !line.done;
  wasOpen.current = open;
  const step: OnStep = (p) => onRowStep(line, p);
  /* 开着等来的第一批字也照节奏放。收着时来的、收起又点开的，点开就全在 */
  const fromStart = useRef(!line.text);
  useEffect(() => {
    if (line.text) fromStart.current = false;
  });
  return (
    <>
      <Head line={line} host={host} can={!!text} onView={onView} />
      <Grow open={open && !!text} onStep={step}>
        <div className="now-more-in">
          <Clip
            kind="think"
            lines={DETAIL_LINES[host]}
            anchor={tail.current || (host === 'full' && isFresh(line, fresh)) ? 'end' : 'start'}
            all={!!line.all}
            onClipped={mark('think')}
            onStep={step}
          >
            <ThinkText text={text} fromStart={fromStart.current} />
          </Clip>
          <More line={line} clipped={any} onView={onView} />
        </div>
      </Grow>
    </>
  );
}

function ThinkText({ text, fromStart }: { text: string; fromStart: boolean }) {
  return (
    <FlowText text={text} fromStart={fromStart} unsettled={UNSETTLED} onCommit={useRemeasure()} />
  );
}

/** 一次工具调用。工具按名字通用显示。pics 是结果里的图：不用展开就看得到 */
export function ToolStep({
  line,
  host,
  fresh = false,
  onView,
  onRowStep,
  pics,
}: Omit<StepProps, 'convId'> & {
  /** 刚来的：内容从 0 展开 */
  fresh?: boolean;
  pics: ReactNode;
}) {
  const { any, mark } = useClipped(line, host);
  const params = paramsValue(line.input);
  const error = line.done && line.ok === false ? line.error || DEFAULT_LABELS.noErrorText : null;
  /* 只有图、没有文字的结果（0 字）：不写「结果」那一栏 */
  const output = line.done && !error && line.output?.chars ? line.output : undefined;
  const can = params !== undefined || !!output || !!error;
  const open = isOpen(line, host, useContext(FreshReplies));
  const step: OnStep = (p) => onRowStep(line, p);
  /* 挂上以后才出来的结果：淡入 */
  const had = useRef(!!line.done);
  return (
    <>
      <Head line={line} host={host} can={can} onView={onView} />
      <Grow open={can && open} enter={fresh} onStep={step}>
        <div className="now-more-in">
          {params !== undefined && (
            <>
              <small>{DEFAULT_LABELS.params}</small>
              <Clip
                kind="data"
                lines={PARAM_LINES}
                anchor="start"
                all={!!line.all}
                onClipped={mark('params')}
                onStep={step}
              >
                <Params value={params} />
              </Clip>
            </>
          )}
          {!line.done && <small>{DEFAULT_LABELS.calling}</small>}
          {(output || error) && (
            <div className={had.current ? undefined : 'now-new'}>
              <small data-bad={error ? '' : undefined}>
                {error
                  ? DEFAULT_LABELS.error
                  : DEFAULT_LABELS.result(output!.chars, output!.truncated)}
              </small>
              {(error || output?.text) && (
                <Clip
                  kind={error ? 'bad' : 'data'}
                  lines={DETAIL_LINES[host]}
                  anchor="start"
                  all={!!line.all}
                  onClipped={mark('result')}
                  onStep={step}
                >
                  {error ?? output!.text}
                </Clip>
              )}
            </div>
          )}
          <More line={line} clipped={any} onView={onView} />
        </div>
      </Grow>
      <Grow onStep={step}>{line.done && pics}</Grow>
    </>
  );
}

/** 参数：对象一个键一行，别的原样 */
function Params({ value }: { value: unknown }) {
  const rows = paramRows(value);
  if (!Array.isArray(rows)) return rows;
  return rows.map(([k, v]) => (
    <div key={k}>
      <span>{k}:</span> {v}
    </div>
  ));
}
