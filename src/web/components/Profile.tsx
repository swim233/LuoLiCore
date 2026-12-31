import { memo, useCallback, useId } from 'react';
import type { ReactElement, ReactNode } from 'react';
import { colorOf } from '@luoli/ui/chat';
import type { MentionLinkProps } from '@luoli/ui/chat';
import { Avatar } from '@luoli/ui/controls';
import { ProfileCard } from '@luoli/ui/overlay';
import type { ProfileStatus } from '@luoli/ui/overlay';
import { useStore } from '@luoli/ui/store';
import { useSpeakerAvatar } from '../model/avatars';
import {
  atName,
  DETAIL_TEXT,
  groupStats,
  peerNameOf,
  personRows,
  personStats,
} from '../model/detail-rules';
import { KIND_TEXT, convNameOf } from '../model/conv-kind';
import { profile, useRemote } from '../model/profile';
import type { Remote } from '../model/profile';
import { boundApi } from '../model/sync';
import type { Conversation } from '../model/types';
import { viewer } from '../model/viewer';
import { Catch } from './ErrorBoundary';

/* 资料卡：点时间线里群友的头像、会话的头像（资料那一列最上面）、正文里的 @用户名弹出来（库的 ProfileCard）。
   - 卡片盖在点的头像上，头像长大成卡片里的，收起时飞回去；@用户名没有头像飞；
   - 同一时刻只开一张（model/profile.ts）；看图层开着时不开；
   - 人的卡片：头部先用手上有的（这条消息里存的名字、用户名、面板里的头像），统计那一块加载中，取回来换成接口给的；
   - 会话的头像：群的是群的卡片（头像、群名、「群」、ID，统计是这个群里的消息数、说话的人数、最早的一条）；私聊的是对方的人的卡片；网页、命令行的会话不能点；
   - @用户名：点了才按用户名找（所有会话里找，取最近一次用这个用户名发过言的人），找不到写「@xxx」加「未找到此用户」。
   - 资料卡出错时退成不能点的头像（@用户名退成普通的字），不算到所在的那一块上；
   能点的头像是按钮（Tab 走得到，读屏名字「查看 小明 的资料」，悬停手形），@ 悬停有下划线（样式在 styles/log-parts.css）。 */

/** 这一个触发的东西开没开：全页同一时刻只有一个 id 是开着的 */
function useCardOpen(): [boolean, (open: boolean) => void] {
  const id = useId();
  const open = useStore(profile, (s) => s.openId === id);
  const setOpen = useCallback(
    (next: boolean) => {
      if (next) {
        if (!viewer.get().open) profile.set({ openId: id });
      } else if (profile.get().openId === id) profile.set({ openId: null });
    },
    [id],
  );
  return [open, setOpen];
}

/** 对话那一栏：时间线里点开的卡片不出它的右边 */
const LOG = '.chat';

/* 资料卡出错时换成 fallback；开着的那一张一起关掉 */
const Card = ({ fallback, children }: { fallback: ReactNode; children: ReactNode }) => (
  <Catch at="profile" fallback={fallback} onError={() => profile.set({ openId: null })}>
    {children}
  </Catch>
);

const statusOf = (r: Remote<unknown>): ProfileStatus =>
  r.status === 'ok' ? 'ready' : r.status === 'loading' ? 'loading' : 'error';

/* ---------- 人的卡片 ---------- */

interface PersonProps {
  convId: string;
  /** 平台里的 id（消息里发言人的 id；私聊是会话在平台里的编号） */
  personId: string;
  /** 手上有的名字、用户名、头像：取回来之前先用 */
  name: string;
  username?: string;
  avatarSrc?: string;
  /** 私聊的对方（会话的头像）：对方在平台里一条消息都没有时，服务给的名字是会话的标题「与 X 的私聊」，取出 X */
  peer?: boolean;
  /** 选择器：卡片的右边不出它的右边（时间线里的不盖到资料那一列） */
  within?: string;
  /** 点的那个东西 */
  trigger: (label: string) => ReactElement;
}

function PersonCardInner({
  convId,
  personId,
  name,
  username,
  avatarSrc,
  peer,
  within,
  trigger,
}: PersonProps) {
  const [open, setOpen] = useCardOpen();
  const [r, retry] = useRemote(`person:${convId}:${personId}`, open, () =>
    boundApi().person(convId, personId),
  );
  const card = r.status === 'ok' ? r.data : undefined;
  const shownName = card?.name ? (peer ? peerNameOf(card.name) : card.name) : name;
  const shownUser = card?.username ?? username;
  return (
    <ProfileCard
      open={open}
      onOpenChange={setOpen}
      trigger={trigger(DETAIL_TEXT.openProfile(name))}
      within={within}
      avatar={
        <Avatar
          size={64}
          name={shownName}
          src={avatarSrc}
          color={colorOf(personId)}
          aria-hidden="true"
        />
      }
      name={shownName}
      rows={personRows(personId, shownUser)}
      stats={card ? personStats(card.here) : undefined}
      status={statusOf(r)}
      onRetry={retry}
    />
  );
}

/** 时间线里群友的头像（28）：点了弹出他的卡片。没有平台里的 id（网页、命令行）的不能点，只是头像。className 给按钮（位置由用的地方定） */
export const PersonAvatar = memo(function PersonAvatar({
  convId,
  platform,
  who,
  username,
  className,
}: {
  convId: string;
  platform: string;
  who: { id: string; name: string };
  username?: string;
  className?: string;
}) {
  const avatarSrc = useSpeakerAvatar(platform, who.id);
  const color = colorOf(who.id || who.name);
  const clickable = platform === 'telegram' && who.id !== '';
  const avatar = (
    <Avatar
      size={28}
      name={who.name}
      src={avatarSrc}
      color={color}
      className={clickable ? undefined : className}
      aria-hidden="true"
    />
  );
  if (!clickable) return avatar;
  return (
    <Card
      fallback={
        <Avatar size={28} name={who.name} src={avatarSrc} color={color} className={className} />
      }
    >
      <PersonCardInner
        convId={convId}
        personId={who.id}
        name={who.name}
        username={username}
        avatarSrc={avatarSrc}
        within={LOG}
        trigger={(label) => (
          <button type="button" className={`pf-av ${className ?? ''}`} aria-label={label}>
            {avatar}
          </button>
        )}
      />
    </Card>
  );
});

/* ---------- 群的卡片 ---------- */

function GroupCardInner({
  conv,
  trigger,
}: {
  conv: Conversation;
  trigger: (label: string) => ReactElement;
}) {
  const [open, setOpen] = useCardOpen();
  const [r, retry] = useRemote(`group:${conv.id}`, open, () => boundApi().groupCard(conv.id));
  const pid = conv.platformConversationId;
  return (
    <ProfileCard
      open={open}
      onOpenChange={setOpen}
      trigger={trigger(DETAIL_TEXT.openProfile(conv.title))}
      avatar={
        <Avatar
          size={64}
          name={conv.title}
          src={conv.avatar}
          color={colorOf(conv.id)}
          aria-hidden="true"
        />
      }
      name={conv.title}
      tag={KIND_TEXT.group}
      rows={pid ? personRows(pid).filter((x) => x.name) : []}
      stats={r.status === 'ok' ? groupStats(r.data) : undefined}
      status={statusOf(r)}
      onRetry={retry}
    />
  );
}

/** 会话的头像（资料那一列最上面）：Telegram 的群、私聊能点（群的卡片、对方的人的卡片），别的就是头像 */
export function ConvProfileAvatar({
  conv,
  size,
  className,
}: {
  conv: Conversation;
  size: number;
  className?: string;
}) {
  const pid = conv.platformConversationId;
  const clickable =
    conv.platform === 'telegram' && !!pid && (conv.kind === 'group' || conv.kind === 'private');
  const plain = (cls?: string) => (
    <Avatar
      size={size}
      name={convNameOf(conv.title, conv.kind)}
      src={conv.avatar}
      mark={conv.kind === 'cli' ? '>_' : undefined}
      color={colorOf(conv.id)}
      className={cls}
      aria-hidden="true"
    />
  );
  if (!clickable || !pid) return plain(className);
  const avatar = plain();
  const trigger = (label: string) => (
    <button type="button" className={`pf-av ${className ?? ''}`} aria-label={label}>
      {avatar}
    </button>
  );
  return (
    <Card fallback={plain(className)}>
      {conv.kind === 'group' ? (
        <GroupCardInner conv={conv} trigger={trigger} />
      ) : (
        <PersonCardInner
          convId={conv.id}
          personId={pid}
          name={peerNameOf(conv.title)}
          avatarSrc={conv.avatar}
          peer
          trigger={trigger}
        />
      )}
    </Card>
  );
}

/* ---------- 正文里的 @用户名 ---------- */

function MentionCard({
  convId,
  username,
  className,
  children,
}: MentionLinkProps & { convId: string }) {
  const [open, setOpen] = useCardOpen();
  const [r, retry] = useRemote(`user:${convId}:${username.toLowerCase()}`, open, () =>
    boundApi().personByUsername(convId, username),
  );
  const card = r.status === 'ok' ? r.data : undefined;
  const avatarSrc = useSpeakerAvatar('telegram', card?.id);
  const shown = atName(username);
  const missing = r.status === 'missing';
  return (
    <ProfileCard
      open={open}
      onOpenChange={setOpen}
      trigger={<span className={`${className} pf-at`}>{children}</span>}
      within={LOG}
      avatar={
        <Avatar
          size={64}
          name={card?.name || username}
          src={avatarSrc}
          color={colorOf(card?.id || username)}
          aria-hidden="true"
        />
      }
      name={card?.name || shown}
      label={card ? card.name : shown}
      rows={card ? personRows(card.id, card.username) : []}
      stats={card ? personStats(card.here) : undefined}
      status={missing ? 'missing' : statusOf(r)}
      onRetry={retry}
    />
  );
}

/** 能点的 @用户名：点了才按用户名找人。找不到时卡片写「@xxx」加「未找到此用户」 */
export function MentionLink(props: MentionLinkProps & { convId: string }) {
  return (
    <Card fallback={<span className={props.className}>{props.children}</span>}>
      <MentionCard {...props} />
    </Card>
  );
}
