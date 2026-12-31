import { useEffect, useRef } from 'react';
import type { MouseEvent, ReactNode } from 'react';
import { Button, Spinner } from '@luoli/ui/controls';
import { ConfirmDialog } from '@luoli/ui/overlay';
import type { MemorySharingPlace, MemorySharingResponse } from '../../../server/types';
import { KindTag } from '../../components/ConvName';
import { Unbroken } from '../../components/Unbroken';
import { focusWhenShown } from '../../components/focus-when-shown';
import { useLinkPhase } from '../../model/link';
import {
  closeSharingDialog,
  confirmSharing,
  openJoin,
  openUndo,
  refreshSharing,
  sharing,
  useSharing,
  watchSharing,
} from '../../model/memory-sharing';
import type { SharingDialog } from '../../model/memory-sharing';
import {
  NO_OWNER_NOTE,
  TIDYING_DESC,
  joinNotes,
  joinTitle,
  joinedTotal,
  mergedDesc,
  needsPrivate,
  privateDesc,
  startDesc,
  undoDesc,
  undoName,
} from '../../model/memory-sharing-rules';
import { viewGroup } from '../../model/settings-nav';
import { holdFocus } from './focus';
import { Row, SecBlock } from './parts';

/* 记忆的「合并」一节和它的确认框（ADR-0042）。数据和操作在 model/memory-sharing.ts。
   记忆页的「前往设置」靠 .ms-root、.set-rows、.ms-failed 找到这一节里的钮（widgets/related/MemoryTab.tsx） */

/** 合了哪几处：卡片里和确认框里是同一份 */
function Places({
  places,
  existing = 0,
}: {
  places: MemorySharingPlace[];
  /** 合并后的那份里原有的条数：只合并私聊时列在第一行，才加得出合计 */
  existing?: number;
}) {
  return (
    <ul className="ms-places">
      {existing > 0 && (
        <li>
          <span>已合并的记忆</span>
          <b>{existing} 条</b>
        </li>
      )}
      {places.map((p) => (
        <li key={p.place}>
          <KindTag kind={p.place} />
          {p.place === 'private' ? (
            <span>
              {p.title}
              <small data-alone={p.title ? undefined : ''}>{p.userId}</small>
            </span>
          ) : (
            <span>{p.conversations} 个会话</span>
          )}
          <b>{p.memories} 条</b>
        </li>
      ))}
    </ul>
  );
}

/* 「前往填写」：所有者那一项在 Telegram 那一页。滚到选人的钮并聚焦，不替用户打开 */
function goOwner() {
  viewGroup('telegram');
  focusWhenShown(() =>
    document.querySelector<HTMLElement>('[data-user-pick="LUOLI_TELEGRAM_OWNER"]'),
  );
}

type OnButton = (e: MouseEvent<HTMLElement>, act: () => void) => void;

function Body({ status, onButton }: { status: MemorySharingResponse; onButton: OnButton }) {
  const down = useLinkPhase() === 'down';
  const busy = useSharing((s) => s.busy);
  const { joined, owner, blocked } = status;
  const lock = { 'aria-disabled': down || busy || undefined };
  const merge = (
    <Button
      variant="primary"
      disabled={!!blocked}
      {...lock}
      onClick={(e) => onButton(e, () => void openJoin())}
    >
      合并
    </Button>
  );
  if (!joined) {
    return (
      <>
        <Row name="合并记忆" desc={<Unbroken text={startDesc(!!owner)} />}>
          {merge}
        </Row>
        {!owner && (
          <p className="ms-owner">
            {NO_OWNER_NOTE}
            <Button variant="link" onClick={goOwner}>
              前往填写
            </Button>
          </p>
        )}
      </>
    );
  }
  const total = joinedTotal(status);
  const undo = joined.undo;
  return (
    <>
      <div className="ms-now">
        <p>
          <Unbroken text={mergedDesc(status)} />
        </p>
        {joined.places.length > 0 && <Places places={joined.places} />}
        {total && (
          <p className="ms-total">
            <Unbroken text={total} />
          </p>
        )}
        {/* 一直在，整理完时收起来，下面的行跟着滑上去 */}
        <div className="ms-tidy" data-on={status.tidying ? '' : undefined} role="status">
          <p>
            {status.tidying && <Spinner tone="accent" />}
            {TIDYING_DESC}
          </p>
        </div>
      </div>
      {needsPrivate(status) && (
        <Row name="合并私聊的记忆" desc={<Unbroken text={privateDesc(!!owner?.replaced)} />}>
          {merge}
        </Row>
      )}
      {undo && (
        <Row
          name={undoName(!!undo.private)}
          desc={<Unbroken text={undoDesc(undo.until, !!undo.private)} />}
        >
          <Button {...lock} onClick={(e) => onButton(e, openUndo)}>
            撤销
          </Button>
        </Row>
      )}
    </>
  );
}

/* ---------- 确认框 ---------- */

/* 放在框里面：框收起的动画放完、整个卸掉时它跟着卸掉。库的 ConfirmDialog 没有把「关完了」的回调露出来 */
function Gone({ then }: { then: () => void }) {
  const latest = useRef(then);
  latest.current = then;
  useEffect(() => () => latest.current(), []);
  return null;
}

function Ask({
  kind,
  title,
  label,
  tone,
  onGone,
  onSubmit,
  children,
}: {
  kind: SharingDialog['kind'];
  title: string;
  label: string;
  tone?: 'danger';
  /** 框卸掉了（取消、确认、别处变了） */
  onGone: () => void;
  /** 点了确认，请求发出去了 */
  onSubmit: (request: Promise<void>) => void;
  children: ReactNode;
}) {
  const dialog = useSharing((s) => s.dialog);
  return (
    <ConfirmDialog
      open={dialog?.kind === kind}
      onOpenChange={(open) => {
        if (!open) closeSharingDialog();
      }}
      title={title}
      confirmLabel={label}
      cancelLabel="返回"
      tone={tone}
      focusCancel
      onConfirm={() => {
        if (dialog) onSubmit(confirmSharing(dialog));
      }}
    >
      <Gone then={onGone} />
      <div className="ms-dlg">{children}</div>
    </ConfirmDialog>
  );
}

function Dialogs(on: { onGone: () => void; onSubmit: (request: Promise<void>) => void }) {
  const dialog = useSharing((s) => s.dialog);
  /* 框收起的动画里内容不能跟着没了：留着最后一次的 */
  const last = useRef<SharingDialog | null>(null);
  if (dialog) last.current = dialog;
  const d = last.current;
  const join = d?.kind === 'join' ? d : undefined;
  const undo = d?.kind === 'undo' ? d : undefined;
  return (
    <>
      <Ask kind="join" title={join ? joinTitle(join.onlyPrivate) : ''} label="合并" {...on}>
        {join && join.preview.places.length > 0 && (
          <Places
            places={join.preview.places}
            existing={join.onlyPrivate ? join.preview.existing : 0}
          />
        )}
        {join &&
          joinNotes(join.preview).map((t) => (
            <p key={t}>
              <Unbroken text={t} />
            </p>
          ))}
      </Ask>
      <Ask
        kind="undo"
        title={undo ? `${undoName(undo.onlyPrivate)}？` : ''}
        label="撤销"
        tone="danger"
        {...on}
      >
        {undo && (
          <p>
            <Unbroken text={undoDesc(undo.until, undo.onlyPrivate)} />
          </p>
        )}
      </Ask>
    </>
  );
}

/* ---------- 一节 ---------- */

export function MemorySharingSection() {
  const load = useSharing((s) => s.load);
  const status = useSharing((s) => s.status);
  const root = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  useEffect(() => {
    watchSharing();
    return closeSharingDialog;
  }, []);
  /* 框关掉以后焦点回到原来的钮；做完以后那个钮没了（换了一种状态）时落到这一节里的第一个钮。要等两件事都完：框卸掉
     （在那之前焦点还在框里），点了确认的话请求也回来（在那之前钮还是旧的），谁先谁后不一定。焦点已经在别处的不抢 */
  const request = useRef<Promise<void>>(Promise.resolve());
  const refocus = () =>
    void request.current.then(() =>
      // 让这一轮的重画和框自己归还焦点先做完
      window.setTimeout(() => {
        const now = document.activeElement;
        if (sharing.get().dialog || (now && now !== document.body)) return;
        const btn = opener.current?.isConnected
          ? opener.current
          : root.current?.querySelector<HTMLElement>('button:not(:disabled)');
        btn?.focus({ preventScroll: true });
      }, 0),
    );
  return (
    <div ref={root} className="ms-root set-sec">
      <SecBlock title="合并" className={status ? 'set-rows' : undefined}>
        {status ? (
          <Body
            status={status}
            onButton={(e, act) => {
              opener.current = e.currentTarget;
              act();
            }}
          />
        ) : load === 'error' ? (
          <div className="ms-failed">
            <span>读取失败</span>
            <Button
              onClick={(e) => {
                /* 取到以前这颗钮还在 */
                const give = holdFocus(e.currentTarget, () => null);
                void refreshSharing().then(give);
              }}
            >
              重试
            </Button>
          </div>
        ) : (
          <div className="ms-wait" />
        )}
      </SecBlock>
      <Dialogs onGone={refocus} onSubmit={(p) => (request.current = p)} />
    </div>
  );
}
