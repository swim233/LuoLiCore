import { useLayoutEffect, useRef } from 'react';
import { Button, IconButton } from '@luoli/ui/controls';
import { IconSettings } from '../components/icons';
import { Moon } from '../components/Moon';
import type { MoonLook } from '../components/Moon';
import { focusWhileHeld } from '../lib/held-key';
import { useNow } from '../lib/now';
import { bus } from '../model/bus';
import { beginRetry, useLinkPhase, useRetrying } from '../model/link';
import { viewGroup } from '../model/settings-nav';
import { getSource } from '../model/source';
import { status, useStatus } from '../model/status';
import { barView } from '../model/status-bar';
import type { BarView } from '../model/status-bar';
import { useAssistantName } from '../model/who';
import { closeFull, justOpened, openFull } from '../state/actions';
import { useDesk } from '../state/desk';
import { SayLine } from '../widgets/sessions/SayLine';
import { entryGroup } from '../widgets/settings/entry';

const LOOK: Record<BarView['kind'], MoonLook> = {
  idle: 'moon',
  work: 'star',
  error: 'error',
  offline: 'offline',
  down: 'down',
};

/* 左列的头：记号、名字、状态，最右边「设置」钮（设置的整页从它长出来）。
   状态说什么见 model/status-bar.ts：空闲带上次回复的时间，工作中带所在的会话，正在输出的那一句由「此刻」卡片显示，卡片被盖住时写在状态下面（SayLine）。
   点名字和状态这一块打开「此刻」的整页：按钮盖在字上面，字自己不进读屏，免得念两遍。连不上核心服务时右边多一个「立即重连」 */
export function ListHead() {
  const snap = useStatus();
  const down = useLinkPhase() === 'down';
  const name = useAssistantName();
  const inSettings = useDesk((s) => s.full?.id === 'settings');
  /* 「上次回复在 20 分钟前」要变：每 30 秒重算；会话列表整批换了（上次回复的时间也可能是新的）时也算 */
  const now = useNow(30_000, { on: (refresh) => bus.on('data:reset', refresh) });
  const view = barView({ snap, down, lastReplyAt: status.lastReplyAt, now });
  const label = [name, view.text, view.where, view.hint].filter(Boolean).join('，');
  return (
    <header className="lt" data-kind={view.kind}>
      <Moon look={LOOK[view.kind]} />
      <h1 className="lt-name">{name}</h1>
      <div className="lt-words">
        <div className="lt-state">
          <Words view={view} />
        </div>
        <SayLine convId={view.convId} />
      </div>
      <button
        type="button"
        id="status"
        className="lt-hit"
        aria-label={label}
        title={label}
        onClick={() => openFull('now')}
      />
      {down && <Retry />}
      <IconButton
        size="lg"
        edge="end"
        className="lt-gear"
        data-src="settings"
        aria-label="设置"
        title="设置"
        aria-expanded={inSettings}
        onClick={(e) => {
          if (inSettings) {
            /* 双击的第二下不算 */
            if (!justOpened(e)) void closeFull();
            return;
          }
          /* 第一下是收起的双击，第二下不再打开 */
          if (e.detail >= 2) return;
          viewGroup(entryGroup());
          openFull('settings');
        }}
      >
        {IconSettings}
      </IconButton>
    </header>
  );
}

/** 连上以后这个钮就没了：焦点还在它上面的，交给旁边的名字和状态 */
function Retry() {
  const retrying = useRetrying();
  const ref = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const btn = ref.current;
    return () => {
      if (document.activeElement !== btn) return;
      const to = document.getElementById('status');
      if (to) focusWhileHeld(to, { preventScroll: true });
    };
  }, []);
  return (
    <Button
      ref={ref}
      size="sm"
      className="lt-retry"
      aria-disabled={retrying}
      onClick={() => {
        if (beginRetry()) getSource().reconnect();
      }}
    >
      {retrying ? '重连中' : '立即重连'}
    </Button>
  );
}

function Words({ view }: { view: BarView }) {
  if (view.kind === 'idle' && view.hint)
    return (
      <span>
        {/* 左列窄的时候只留后面这一句（styles/shell.css） */}
        <span className="lt-idle">{view.text} · </span>
        {view.hint}
      </span>
    );
  return <span>{view.where ? `${view.text} · ${view.where}` : view.text}</span>;
}
