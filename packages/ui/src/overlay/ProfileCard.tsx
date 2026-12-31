import { useMemo, useRef } from 'react';
import type { ReactNode, RefObject } from 'react';
import { copyText } from '../clipboard';
import { Button } from '../controls/Button';
import { IconButton } from '../controls/IconButton';
import { Skeleton } from '../controls/Skeleton';
import { Tag } from '../controls/Tag';
import { IconCopy } from '../icons';
import { mergeLabels } from '../merge-labels';
import { Popover, PopoverContent, PopoverTrigger } from './Popover';
import { COVER, useAvatarFly, useCloseWhenGone, useStillAnchor } from './profile-place';
import type { ProfileCardProps, ProfileLabels, ProfileRow } from './profile-types';
import { Tooltip } from './Tooltip';
import { toast } from './toast';

/* 资料卡：盖在点的那个东西（trigger）上弹出来的一小张卡片，用来看一个人、一个群的资料。库的 Popover 打底（点外面、Esc 都收起，
   关了焦点回到它；打开时焦点进卡片），Popup 是浮层的面。库不认识人、群、会话：头像、名字、几行、统计的字都由用的地方算好交进来（profile-types.ts）。
   - 从点的那个头像处长出来：头像从原来的大小长成卡片里的，统计那一块从下面淡入上来，收起时头像飞回去；位置按点开那一刻定住，
     不跟着滚，点的东西滚出去看不见了就收起（profile-place.ts）；
   - 头部：头像（64）在左，右边名字（最多两行）和可选的标签；头部下面几行「名称 值 [复制钮]」；一道细线后是统计的几行字；
   - 复制钮是 22 高的图标钮（悬停说明就是 copy.label，读屏名字同），复制成功出提示条 labels.copied，失败出 labels.copyFailed；不是安全上下文时照样能复制（clipboard.ts）；
   - 四种状态（status）：ready 统计是取回来的；loading 统计那一块画骨架；error 统计那一块是一句话加「重试」；
     missing 没有头像、几行和统计，只有名字当标题和一句 labels.missing；
   - trigger 是一个元素，库把它当弹出框的触发元素（Base UI 的 render）：它自己的类名、属性、子元素都留着；
     不是原生 <button> 的（如 @ 那一段的 <span>）自动按「像按钮的元素」处理：Tab 走得到、回车和空格能点、读屏认作按钮；
   - 同一时刻只开一张由用的地方管（open 是受控的）；container 同别的浮层；autoFocus 写 false 时焦点哪也不去（展示页同时摆几张卡片用）。
   样子见 profile.css。入口加载时不碰 DOM。 */
export const DEFAULT_PROFILE_LABELS: ProfileLabels = {
  copied: '已复制',
  copyFailed: '复制失败',
  error: '读取失败',
  retry: '重试',
  missing: '未找到此用户',
  loading: '加载中',
};
/** 组件里用：只写了要换的几条（值是 undefined 的当作没写），别的用默认的；labels 的内容没变（引用没变）时拿到的是同一个对象 */
export function useProfileLabels(labels?: Partial<ProfileLabels>): ProfileLabels {
  return useMemo(() => mergeLabels(DEFAULT_PROFILE_LABELS, labels), [labels]);
}

function Flying({
  trigger,
  inView,
  open,
  children,
}: {
  trigger: RefObject<HTMLElement | null>;
  inView: RefObject<boolean>;
  open: boolean;
  children: ReactNode;
}) {
  return (
    <div className="ll-profile-av" ref={useAvatarFly(trigger, inView, open)}>
      {children}
    </div>
  );
}

function Row({ row, L }: { row: ProfileRow; L: ProfileLabels }) {
  const { copy } = row;
  return (
    <div className="ll-profile-row">
      {row.name !== undefined && <span className="ll-profile-row-name">{row.name}</span>}
      <span className="ll-profile-row-value" data-mono={row.mono ? '' : undefined}>
        {row.value}
      </span>
      {copy && (
        <Tooltip content={copy.label}>
          <IconButton
            size="sm"
            className="ll-profile-copy"
            aria-label={copy.label}
            onClick={() =>
              void copyText(copy.text).then((ok) =>
                ok ? toast(L.copied) : toast(L.copyFailed, { tone: 'danger' }),
              )
            }
          >
            <IconCopy />
          </IconButton>
        </Tooltip>
      )}
    </div>
  );
}

function Stats({
  status,
  stats,
  onRetry,
  L,
}: Pick<ProfileCardProps, 'status' | 'stats' | 'onRetry'> & { L: ProfileLabels }) {
  if (status === 'loading')
    return (
      <div className="ll-profile-stats" aria-busy="true" role="status" aria-label={L.loading}>
        <Skeleton style={{ width: '82%' }} />
        <Skeleton style={{ width: '64%' }} />
        <Skeleton style={{ width: '72%' }} />
      </div>
    );
  if (status === 'error')
    return (
      <div className="ll-profile-stats" data-state="error" role="status">
        <span>{L.error}</span>
        <Button size="sm" onClick={onRetry}>
          {L.retry}
        </Button>
      </div>
    );
  if (!stats?.length) return null;
  return (
    <div className="ll-profile-stats">
      {stats.map((line, i) => (
        <div key={i}>{line}</div>
      ))}
    </div>
  );
}

export function ProfileCard({
  open,
  onOpenChange,
  trigger,
  avatar,
  name,
  tag,
  rows,
  stats,
  status = 'ready',
  onRetry,
  label,
  container,
  within,
  autoFocus,
  labels,
}: ProfileCardProps) {
  const L = useProfileLabels(labels);
  /* 原生标签里只有 button 是原生按钮；自己写的组件（<Button>、<IconButton>）渲染的是 button，按原生处理 */
  const native = typeof trigger.type === 'string' ? trigger.type === 'button' : true;
  const missing = status === 'missing';
  /* 打开时焦点落在卡片自己上（不是第一个复制钮）：复制钮拿到键盘焦点会弹出它的提示，第一下 Esc 只收提示、卡片不收，要按两下 */
  const popupRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const anchor = useStillAnchor(triggerRef, open, within, container);
  const inView = useCloseWhenGone(triggerRef, open, () => onOpenChange(false));
  return (
    <Popover open={open} onOpenChange={(o) => onOpenChange(o)}>
      <PopoverTrigger render={trigger} nativeButton={native} ref={triggerRef}>
        {(trigger.props as { children?: ReactNode }).children}
      </PopoverTrigger>
      <PopoverContent
        className="ll-profile"
        side="bottom"
        align="start"
        anchor={anchor}
        sideOffset={({ anchor: a }) => -a.height - COVER}
        alignOffset={-COVER}
        sticky
        collisionAvoidance={{ side: 'shift', align: 'shift', fallbackAxisSide: 'none' }}
        container={container}
        ref={popupRef}
        initialFocus={autoFocus === false ? false : popupRef}
        finalFocus={autoFocus === false ? false : undefined}
        aria-label={label ?? name}
      >
        {missing ? (
          <>
            <h2 className="ll-profile-name">{name}</h2>
            <p className="ll-profile-missing">{L.missing}</p>
          </>
        ) : (
          <>
            <div className="ll-profile-head">
              {avatar && (
                <Flying trigger={triggerRef} inView={inView} open={open}>
                  {avatar}
                </Flying>
              )}
              <div className="ll-profile-who">
                <div className="ll-profile-line">
                  <h2 className="ll-profile-name">{name}</h2>
                  {tag && <Tag>{tag}</Tag>}
                </div>
                {rows?.map((r, i) => (
                  <Row key={i} row={r} L={L} />
                ))}
                {status === 'loading' &&
                  !rows?.length &&
                  [82, 110].map((w) => (
                    <div key={w} className="ll-profile-row">
                      <Skeleton style={{ width: w }} />
                    </div>
                  ))}
              </div>
            </div>
            <Stats status={status} stats={stats} onRetry={onRetry} L={L} />
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}
