import { useEffect, useRef } from 'react';
import type { MouseEvent } from 'react';
import { Button } from '@luoli/ui/controls';
import { SetRow } from '@luoli/ui/layout';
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
import { DSection } from './Detail';
import { settingsHue } from './parts';

/* 「工具与服务 → 记忆」右栏的「合并」一节和它的确认框（ADR-0042）。数据和操作在 model/memory-sharing.ts */

/** 合了哪几处：设置里和确认框里是同一张表 */
function PlacesTable({
  places,
  existing = 0,
}: {
  places: MemorySharingPlace[];
  /** 合并后的那份里原有的条数：只合并私聊时列在第一行，表才加得出合计 */
  existing?: number;
}) {
  return (
    <table className="ms-table">
      <tbody>
        {existing > 0 && (
          <tr>
            <td colSpan={2}>已合并的记忆</td>
            <td>{existing} 条</td>
          </tr>
        )}
        {places.map((p) => (
          <tr key={p.place}>
            <td>
              <KindTag kind={p.place} />
            </td>
            <td>
              {p.place === 'private' ? (
                <>
                  {p.title}
                  <span className="ms-uid" data-alone={p.title ? undefined : ''}>
                    {p.userId}
                  </span>
                </>
              ) : (
                `${p.conversations} 个会话`
              )}
            </td>
            <td>{p.memories} 条</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/* 「前往填写」：所有者那一项在 Telegram 那一页。滚到选人的钮并聚焦，不替用户打开 */
function goOwner() {
  viewGroup('telegram');
  focusWhenShown(() =>
    document.querySelector<HTMLElement>('[data-user-pick="LUOLI_TELEGRAM_OWNER"]'),
  );
}

function Rows({
  status,
  onButton,
}: {
  status: MemorySharingResponse;
  onButton: (e: MouseEvent<HTMLElement>, act: () => void) => void;
}) {
  const down = useLinkPhase() === 'down';
  const busy = useSharing((s) => s.busy);
  const { joined, owner, blocked } = status;
  const lock = { 'aria-disabled': down || busy || undefined };
  const merge = (
    <Button
      size="sm"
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
        <div className="set-rows">
          <SetRow name="合并记忆" desc={<Unbroken text={startDesc(!!owner)} />}>
            {merge}
          </SetRow>
        </div>
        {!owner && (
          <p className="ms-owner">
            {NO_OWNER_NOTE}
            <Button size="xs" variant="ghost" onClick={goOwner}>
              前往填写
            </Button>
          </p>
        )}
      </>
    );
  }
  const undo = joined.undo;
  return (
    <div className="set-rows">
      <SetRow
        name="合并记忆"
        wide
        className="ms-onrow"
        state={<span className="st-mark">已合并</span>}
        desc={
          <>
            {/* 两句叠在一起只露一句：高按长的那句算，整理开始、结束时下面不跳动 */}
            <span className="ms-swap">
              <span data-off={status.tidying ? '' : undefined}>
                <Unbroken text={mergedDesc(status)} />
              </span>
              <span data-off={status.tidying ? undefined : ''}>{TIDYING_DESC}</span>
            </span>
            {joined.places.length > 0 && (
              <div className="ms-mini">
                <PlacesTable places={joined.places} />
              </div>
            )}
            {joinedTotal(status) && (
              <p className="ms-total">
                <Unbroken text={joinedTotal(status)!} />
              </p>
            )}
          </>
        }
      />
      {needsPrivate(status) && (
        <SetRow name="合并私聊的记忆" desc={<Unbroken text={privateDesc(!!owner?.replaced)} />}>
          {merge}
        </SetRow>
      )}
      {undo && (
        <SetRow
          name={undoName(!!undo.private)}
          desc={<Unbroken text={undoDesc(undo.until, !!undo.private)} />}
        >
          <Button size="sm" {...lock} onClick={(e) => onButton(e, openUndo)}>
            撤销
          </Button>
        </SetRow>
      )}
    </div>
  );
}

/* 放在框里面：框收起的动画放完、整个卸掉时它跟着卸掉。库的 ConfirmDialog 没有把「关完了」的回调露出来 */
function Gone({ then }: { then: () => void }) {
  const latest = useRef(then);
  latest.current = then;
  useEffect(() => () => latest.current(), []);
  return null;
}

/** 框收起的动画里内容不能跟着没了：留着最后一次的 */
function Dialogs({
  onGone,
  onSubmit,
}: {
  /** 框卸掉了（取消、确认、别处变了） */
  onGone: () => void;
  /** 点了确认，请求发出去了 */
  onSubmit: (request: Promise<void>) => void;
}) {
  const dialog = useSharing((s) => s.dialog);
  const last = useRef<SharingDialog | null>(null);
  if (dialog) last.current = dialog;
  const d = last.current;
  const close = (open: boolean) => {
    if (!open) closeSharingDialog();
  };
  return (
    <>
      <ConfirmDialog
        hue={settingsHue()}
        open={dialog?.kind === 'join'}
        onOpenChange={close}
        title={d?.kind === 'join' ? joinTitle(d.onlyPrivate) : ''}
        confirmLabel="合并"
        cancelLabel="返回"
        onConfirm={() => {
          if (dialog) onSubmit(confirmSharing(dialog));
        }}
      >
        <Gone then={onGone} />
        {d?.kind === 'join' && (
          <div className="ms-dlg">
            {d.preview.places.length > 0 && (
              <PlacesTable
                places={d.preview.places}
                existing={d.onlyPrivate ? d.preview.existing : 0}
              />
            )}
            {joinNotes(d.preview).map((t) => (
              <p key={t}>
                <Unbroken text={t} />
              </p>
            ))}
          </div>
        )}
      </ConfirmDialog>
      <ConfirmDialog
        hue={settingsHue()}
        open={dialog?.kind === 'undo'}
        onOpenChange={close}
        title={d?.kind === 'undo' ? `${undoName(d.onlyPrivate)}？` : ''}
        confirmLabel="撤销"
        cancelLabel="返回"
        tone="danger"
        onConfirm={() => {
          if (dialog) onSubmit(confirmSharing(dialog));
        }}
      >
        <Gone then={onGone} />
        {d?.kind === 'undo' && (
          <div className="ms-dlg">
            <p>
              <Unbroken text={undoDesc(d.until, d.onlyPrivate)} />
            </p>
          </div>
        )}
      </ConfirmDialog>
    </>
  );
}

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
        btn?.focus();
      }, 0),
    );
  return (
    <div ref={root} className="ms-root">
      <DSection title="合并">
        {status ? (
          <Rows
            status={status}
            onButton={(e, act) => {
              opener.current = e.currentTarget;
              act();
            }}
          />
        ) : (
          load === 'error' && (
            <div className="ms-failed">
              <span className="st-desc">读取失败</span>
              <Button size="sm" onClick={() => void refreshSharing()}>
                重试
              </Button>
            </div>
          )
        )}
      </DSection>
      <Dialogs onGone={refocus} onSubmit={(p) => (request.current = p)} />
    </div>
  );
}
