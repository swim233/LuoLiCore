import { colorOf } from '@luoli/ui/chat';
import { Avatar, Empty } from '@luoli/ui/controls';
import type { ReactNode } from 'react';
import { KindTag } from '../../components/ConvName';
import { ReadFailed } from '../../components/ReadFailed';
import { useNow } from '../../lib/now';
import { convNameOf } from '../../model/conv-kind';
import { db } from '../../model/db';
import { loadViewOf } from '../../model/link';
import type { LinkPhase } from '../../model/link';
import type { Session } from '../../model/nowModel';
import { status } from '../../model/status';
import { fmtElapsed } from '../../model/status-bar';
import { useAssistantName } from '../../model/who';
import { convsLoaded } from '../sessions/conv-rules';

/* 「此刻」的卡片和整页共用的几样 */

/** 取到过数据没有：没取到时写加载中、读取失败，卡片标题旁边不写状态 */
export const nowLoad = (phase: LinkPhase) =>
  loadViewOf(phase, convsLoaded(phase, db.today !== null));

/** 正在进行的回复的用时，每 0.1 秒走一次 */
export function Elapsed({ since }: { since: number }) {
  useNow(100);
  return <>{fmtElapsed(Date.now() - since)}</>;
}

/** 会话的头像。fly：写上名字，展开成整页时飞过去 */
export function Face({ s, size, fly }: { s: Session; size: number; fly?: string }) {
  const conv = db.conv(s.convId);
  return (
    <Avatar
      size={size}
      name={convNameOf(s.title, conv?.kind)}
      src={conv?.avatar}
      mark={conv?.kind === 'cli' ? '>_' : undefined}
      color={colorOf(s.convId)}
      aria-hidden="true"
      data-fly={fly}
    />
  );
}

/** 终端上面的一行：正看着哪个会话。children 靠右 */
export function ConvHead({
  s,
  size,
  children,
}: {
  s: Session;
  size: number;
  children?: ReactNode;
}) {
  const kind = db.conv(s.convId)?.kind;
  const name = convNameOf(s.title, kind);
  return (
    <div className="now-head">
      <Face s={s} size={size} fly="face" />
      <span className="now-head-n" data-fly="conv" title={name}>
        {name}
      </span>
      <span className="now-head-k" data-fly="kind">
        <KindTag kind={kind} title={s.title} />
      </span>
      {children}
    </div>
  );
}

/** 没有会话可看：加载中、读取失败、空闲、离线 */
export function NowEmpty({ phase }: { phase: LinkPhase }) {
  const name = useAssistantName();
  const view = nowLoad(phase);
  if (view === 'failed') return <ReadFailed flat title="此刻读取失败" />;
  if (view === 'loading') return <Empty flat title="加载中…" />;
  return status.online ? (
    <Empty flat title="空闲中">{`有人触发${name}时，这里会实时显示该会话的对话`}</Empty>
  ) : (
    <Empty flat title={`${name}离线了`}>
      连上 Telegram 后，这里会实时显示进行中的对话
    </Empty>
  );
}
