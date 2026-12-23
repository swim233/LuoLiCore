import { withSkipped } from '../../model/parts';
import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { DEFAULT_LABELS, FlowText, Pic, TermResult, TermSum, TermTool } from '@luoli/ui/chat';
import { Chevron, Spinner } from '@luoli/ui/controls';
import { nowModel } from '../../model/nowModel';
import type { Line } from '../../model/nowModel';
import { lineImageMark } from '../../model/open-image';
import { DETAIL_LINES, PARAM_LINES, paramRows, paramsValue } from './detail';
import { Clip, Grow, UNSETTLED, useRemeasure } from './grow';
import type { OnStep } from './grow';

/* 「此刻」终端里的思考行、工具行：一行头（能展开的带小箭头，点了开合），展开时下面是内容。
   内容限高、超出的裁掉（不在终端里再套一个滚动区），真的裁掉了才出「显示全部」。开合记在行对象上（nowModel.setView） */

export type Host = 'col' | 'pane';
export type OnView = (line: Line, view: Pick<Line, 'open' | 'all'>) => void;
/** 这一行的高度过渡走了一帧 */
export type OnRowStep = (line: Line, p: number) => void;

/* 上一次量到的裁没裁：行滚出视野又画回来时第一次就按它排，行高不会先矮后高 */
const clippedBefore = new WeakMap<Line, Set<string>>();

/** 哪几块裁掉了（一行里的几块共用一个「显示全部」） */
function useClipped(line: Line) {
  const [set, setSet] = useState(() => clippedBefore.get(line) ?? new Set<string>());
  const mark = (key: string) => (clipped: boolean) =>
    setSet((prev) => {
      if (prev.has(key) === clipped) return prev;
      const next = new Set(prev);
      if (clipped) next.add(key);
      else next.delete(key);
      clippedBefore.set(line, next);
      return next;
    });
  return { any: set.size > 0, mark };
}

function Head({
  expandable,
  open,
  onToggle,
  children,
}: {
  expandable: boolean;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  if (!expandable) return <span className="tl-head">{children}</span>;
  return (
    <button className="tl-head" type="button" aria-expanded={open} onClick={onToggle}>
      {children}
      <Chevron />
    </button>
  );
}

function More({ line, clipped, onView }: { line: Line; clipped: boolean; onView: OnView }) {
  if (!clipped && !line.all) return null;
  return (
    <button className="tl-more" type="button" onClick={() => onView(line, { all: !line.all })}>
      {line.all ? '收起' : '显示全部'}
    </button>
  );
}

const isOpen = (line: Line) => line.open ?? !!line.live;
const toggle = (line: Line, onView: OnView) => () =>
  onView(line, { open: !isOpen(line), all: false });

/** 思考行。进行中逐字接在下面：这里自己订阅，只重画这一行（和洛璃正在说的那一行一样） */
export function ThinkBody({
  line,
  convId,
  host,
  onView,
  onRowStep,
}: {
  line: Line;
  convId: string;
  host: Host;
  onView: OnView;
  onRowStep: OnRowStep;
}) {
  const [, setN] = useState(0);
  useEffect(() => {
    if (line.done) return;
    setN((n) => n + 1); /* 挂上到订阅之间来的字 */
    return nowModel.sub((type, cid, l) => {
      if (type === 'think' && cid === convId && l === line) setN((n) => n + 1);
    });
  }, [line, convId, line.done]);
  const { any, mark } = useClipped(line);
  const text = line.text ?? '';
  const open = isOpen(line);
  const step: OnStep = (p) => onRowStep(line, p);
  /* 挂上时还没有字（这一行是正在页面上长出来的）：第一批字也照节奏放。之后再挂上（收起又点开）直接显示 */
  const fromStart = useRef(!line.text);
  useEffect(() => {
    if (open && line.text) fromStart.current = false;
  });
  const label = !line.done
    ? DEFAULT_LABELS.thinking
    : line.aborted
      ? DEFAULT_LABELS.thinkAborted
      : line.sec
        ? DEFAULT_LABELS.thought(line.sec)
        : DEFAULT_LABELS.thoughtPlain;
  return (
    <>
      <Head expandable={!!text} open={open} onToggle={toggle(line, onView)}>
        {label}
      </Head>
      <Grow open={open && !!text} stamp={`${open}${line.all}`} onStep={step}>
        <div className="tl-detail ll-inset" data-size="sm" data-kind="think">
          {/* 实时的留最后几行，想完了停在原样；历史消息里的从头看 */}
          <Clip
            lines={DETAIL_LINES[host]}
            anchor={line.live ? 'end' : 'start'}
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

/** 工具行。工具按名字通用显示：进行中是工具名加参数的前一截；结束后是成功或出错、耗时，出错时再加错误的一句话，结果里有图就带缩略图 */
export function ToolBody({
  line,
  host,
  onView,
  onRowStep,
  onOpenImage,
}: {
  line: Line;
  host: Host;
  onView: OnView;
  onRowStep: OnRowStep;
  onOpenImage: (index: number) => void;
}) {
  const { any, mark } = useClipped(line);
  const bad = line.ok === false;
  const name = <TermTool>{line.toolName || '工具'}</TermTool>;
  const params = paramsValue(line.input);
  /* 只有图、没有文字的结果（0 字）：不写「结果」那一栏，图在行里另有缩略图 */
  const output = line.done && !bad && line.output?.chars ? line.output : undefined;
  const expandable = params !== undefined || !!output;
  const open = isOpen(line);
  const step: OnStep = (p) => onRowStep(line, p);
  /* 挂上以后才出来的结果：淡入 */
  const hadOutput = useRef(!!output);
  return (
    <>
      <Head expandable={expandable} open={open} onToggle={toggle(line, onView)}>
        {!line.done ? (
          <>
            正在调用 {name} <TermSum>{line.label}…</TermSum>
            <Spinner className="spin" />
          </>
        ) : line.skipped ? (
          <>
            {name} <TermSum>{withSkipped(line.label ?? '', line.skipped)}</TermSum>
          </>
        ) : (
          <>
            {bad ? '调用出错 ' : '调用了 '}
            {name} <TermSum>{line.label}</TermSum>{' '}
            <TermResult bad={bad} className="is-new">
              {bad ? '×' : '✓'}
              {line.ms !== undefined && ` ${(line.ms / 1000).toFixed(1)}s`}
            </TermResult>
          </>
        )}
      </Head>
      <Grow onStep={step}>
        {line.done && bad && line.error && <span className="tl-sum is-bad">└ {line.error}</span>}
      </Grow>
      <Grow open={open && expandable} stamp={`${open}${line.all}`} onStep={step}>
        <div className="tl-detail ll-inset" data-size="sm" data-kind="tool">
          {params !== undefined && (
            <>
              <div className="tl-k">{DEFAULT_LABELS.params}</div>
              <Clip
                lines={PARAM_LINES}
                anchor="start"
                all={!!line.all}
                mono
                onClipped={mark('params')}
                onStep={step}
              >
                <Params value={params} />
              </Clip>
            </>
          )}
          {output && (
            <div className={hadOutput.current ? undefined : 'tl-new'}>
              <div className="tl-k">{DEFAULT_LABELS.result(output.chars, output.truncated)}</div>
              {output.text && (
                <Clip
                  lines={DETAIL_LINES[host]}
                  anchor="start"
                  all={!!line.all}
                  mono
                  onClipped={mark('result')}
                  onStep={step}
                >
                  {output.text}
                </Clip>
              )}
            </div>
          )}
          <More line={line} clipped={any} onView={onView} />
        </div>
      </Grow>
      <Grow onStep={step}>
        {line.done && line.images && line.images.length > 0 && (
          <span className="tl-pics">
            {line.images.map((img, i) => (
              <Pic
                key={i}
                info={img}
                box={84}
                fallback={[84, 58]}
                onOpen={() => onOpenImage(i)}
                openMark={lineImageMark(line, i)}
              />
            ))}
          </span>
        )}
      </Grow>
    </>
  );
}

/** 参数：对象一个键一行，别的原样 */
function Params({ value }: { value: unknown }) {
  const rows = paramRows(value);
  if (!Array.isArray(rows)) return rows;
  return rows.map(([k, v]) => (
    <div key={k}>
      <span className="tl-key">{k}:</span> {v}
    </div>
  ));
}
