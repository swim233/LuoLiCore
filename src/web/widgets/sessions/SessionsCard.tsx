import { useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, RefObject } from 'react';
import { Roll } from '@luoli/ui/controls';
import { colorOf } from '@luoli/ui/chat';
import { Pane } from '@luoli/ui/scroll';
import { SwapStack, useFx, useSwap } from '../../components/Swap';
import { convFx } from '../../model/conv-fx';
import { db } from '../../model/db';
import type { LinkPhase } from '../../model/link';
import { useAssistantName } from '../../model/who';
import type { Conversation } from '../../model/types';
import { avatarChar, heroKind, heroNumber, layoutOf, restConvs, topConvs } from './card-rules';
import type { CardLayout, HeroKind } from './card-rules';
import { ConvList, emptyOf, KIND_TEXT, sideOf } from './ConvList';
import type { Form } from '../types';

/* 「会话」在桌面上的卡片（普通视图的列表那一层），分小、大两种形态（ViewProps.form）；大形态再按卡片的宽高排（card-rules.ts 的 layoutOf），
   排法写在根上的 data-layout，样式在 styles/sessions-card.css：
   - small（1×1，不滚动）：大字（未读数，没有未读时是会话数），下面三个会话；
   - tiles（又宽又高）：上面一排三个格子，下面是其余会话的列表（自己一个窗格，格子固定不跟着滚）；
   - side（宽而矮）：左边大字，右边全部会话的列表；
   - strip（窄的）：上面一条大字，下面全部会话的列表。
   有未读和没有未读之间换的时候，大字、三个会话、格子一起换：旧的下沉淡掉、新的浮上来（components/Swap.tsx）；刷新、重连按现场补发的变化不放（model/conv-fx.ts）。
   没有会话（加载中、连不上服务、确实没有）时不出大字，照列表原来的提示。 */

/** 一个会话在小形态的一行、大形态的一个格子里用到的东西。换字时退场的那一份要留着当时的样子，所以是算好的纯数据 */
interface Brief {
  id: string;
  title: string;
  letter: string;
  color: string;
  unread: number;
  side: { text: string; tone?: 'run' | 'err' };
  preview: string;
  label: string;
}
function briefOf(c: Conversation): Brief {
  const preview = db.previewOf(c) || '还没有消息';
  return {
    id: c.id,
    title: c.title,
    letter: avatarChar(c.title, KIND_TEXT[c.kind]),
    color: colorOf(c.id),
    unread: c.unread,
    side: sideOf(c),
    preview,
    label: `${c.title}，${c.unread ? c.unread + ' 条新消息，' : ''}${preview}`,
  };
}
/** 换字时叠起来的一项：大字是什么（未读数还是会话数）、当时的数、当时最前面的三个会话 */
interface Face {
  kind: HeroKind;
  n: number;
  tops: Brief[];
}

/** 卡片按内容区的宽高排成哪一种：第一次画出来之前量一次（layout effect，不闪），之后跟着大小变。小形态不用量 */
function useCardLayout(ref: RefObject<HTMLElement | null>, form: Form): CardLayout | null {
  const [box, setBox] = useState<{ w: number; h: number } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const w = el.offsetWidth;
      const h = el.offsetHeight;
      if (!w || !h) return;
      setBox((b) => (b && b.w === w && b.h === h ? b : { w, h }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  if (form === 'small') return 'small';
  return box ? layoutOf(form, box.w, box.h) : null;
}

function Hero({ kind, n, on }: { kind: HeroKind; n: number; on: boolean }) {
  return (
    <div className="sc-hero" data-kind={kind}>
      {on ? (
        <Roll className="sc-big w-big" value={n} />
      ) : (
        <span className="sc-big w-big">{n.toLocaleString()}</span>
      )}
      <span className="sc-unit">{kind === 'unread' ? '条未读' : '个会话'}</span>
    </div>
  );
}

function Side({ b }: { b: Brief }) {
  if (b.side.tone) return <span className={'sc-side is-' + b.side.tone}>{b.side.text}</span>;
  if (b.unread > 0) return <b className="sc-side is-unread">{b.unread > 99 ? '99+' : b.unread}</b>;
  return <time className="sc-side">{b.side.text}</time>;
}

/* 小形态下面的三个会话：圆头像、标题、右边是未读数或时间（回复中、出错时照列表的写法）。点一个进全屏并选中它 */
function Minis({ rows, onOpen }: { rows: Brief[]; onOpen: (id: string) => void }) {
  return (
    <ul className="sc-mini-list">
      {rows.map((b) => (
        <li key={b.id}>
          <button
            type="button"
            className="sc-mini sc-lit"
            data-conv={b.id}
            aria-label={b.label}
            onClick={() => onOpen(b.id)}
          >
            <span className="sc-av" style={{ '--a': b.color } as CSSProperties} aria-hidden="true">
              {b.letter}
            </span>
            <span className="sc-mini-t">{b.title}</span>
            <Side b={b} />
          </button>
        </li>
      ))}
    </ul>
  );
}

/* 大形态上面的三个格子：头像、标题、两行预览、底下是时间；有未读的右上角是金色的大数字。点一个在窗口里打开它。
   不到三个会话时有几个出几个，宽度仍是三分之一 */
function Tiles({ rows, onPick }: { rows: Brief[]; onPick: (id: string) => void }) {
  return (
    <div className="sc-tiles">
      {rows.map((b) => (
        <button
          key={b.id}
          type="button"
          className="sc-tile sc-lit"
          data-conv={b.id}
          aria-label={b.label}
          onClick={() => onPick(b.id)}
        >
          <span className="sc-av" style={{ '--a': b.color } as CSSProperties} aria-hidden="true">
            {b.letter}
          </span>
          {b.unread > 0 && <em className="sc-un">{b.unread > 99 ? '99+' : b.unread}</em>}
          <span className="sc-tile-t">{b.title}</span>
          <span className="sc-tile-p">{b.preview}</span>
          {b.side.tone ? (
            <span className={'sc-tile-time is-' + b.side.tone}>{b.side.text}</span>
          ) : (
            <time className="sc-tile-time">{b.side.text}</time>
          )}
        </button>
      ))}
    </div>
  );
}

interface CardProps {
  form: Form;
  convs: Conversation[];
  phase: LinkPhase;
  rev: number;
  /** 窗口里打开这个会话（窄屏进全屏）：格子、列表的行 */
  onPick: (id: string) => void;
  /** 进全屏并选中这个会话：小形态的三行 */
  onOpen: (id: string) => void;
}

function CardBody({ form, convs, rev, onPick, onOpen }: CardProps) {
  useAssistantName(); // 助手的名字变了，预览里的名字跟着变
  const rootRef = useRef<HTMLDivElement>(null);
  const layout = useCardLayout(rootRef, form);
  const fx = useFx(() => convFx.mark());
  const kind = heroKind(convs);
  const tops = topConvs(convs);
  const live: Face = { kind, n: heroNumber(convs, kind), tops: tops.map(briefOf) };
  const items = useSwap(live, kind, fx);
  /* 一叠里在场的那一项用实时的数据，退场的留着它当时的样子 */
  const faceOf = (v: Face, on: boolean): Face => (on ? live : v);
  const list = layout === 'tiles' ? restConvs(convs, tops) : convs;
  return (
    <div className="sc" data-layout={layout ?? undefined} ref={rootRef}>
      <SwapStack
        items={items}
        className="sc-hs"
        render={(v, on) => {
          const f = faceOf(v, on);
          return <Hero kind={f.kind} n={f.n} on={on} />;
        }}
      />
      {layout === 'small' && (
        <SwapStack
          items={items}
          className="sc-ms w-up"
          render={(v, on) => <Minis rows={faceOf(v, on).tops} onOpen={onOpen} />}
        />
      )}
      {layout === 'tiles' && (
        <SwapStack
          items={items}
          className="sc-ts"
          render={(v, on) => <Tiles rows={faceOf(v, on).tops} onPick={onPick} />}
        />
      )}
      {layout && layout !== 'small' && list.length > 0 && (
        <Pane className="sc-list">
          <ConvList convs={list} onPick={onPick} rev={rev} label="会话列表" dim />
        </Pane>
      )}
    </div>
  );
}

/* 没有会话：加载中、连不上服务、确实没有，用列表原来的提示，不出大字 */
function CardNotice({ phase, rev }: { phase: LinkPhase; rev: number }) {
  return (
    <Pane>
      <ConvList convs={[]} onPick={() => {}} rev={rev} label="会话列表" empty={emptyOf(phase)} />
    </Pane>
  );
}

export function SessionsCard(props: CardProps) {
  return props.convs.length ? (
    <CardBody {...props} />
  ) : (
    <CardNotice phase={props.phase} rev={props.rev} />
  );
}
