import { Dot } from '@luoli/ui/controls';
import { lastOnlineText, STATE_TEXT, STATE_TONE, status, useStatus } from '../model/status';
import { useAssistantName } from '../model/who';
import { lastReplyText } from '../lib/util';
import { Popover, PopoverContent } from '@luoli/ui/overlay';
import { popHandle } from '../state/ui';

/* 各群的状态：悬停「此刻」全屏里的大徽记时弹出 */
export function Pop() {
  const s = useStatus();
  const name = useAssistantName();
  return (
    <Popover handle={popHandle} hoverOnly>
      <PopoverContent
        passive
        side="bottom"
        align="start"
        collisionPadding={16}
        collisionAvoidance={{ side: 'flip', align: 'shift', fallbackAxisSide: 'end' }}
        className="pop-body"
      >
        <div className="pop-title">
          {s.state === 'offline'
            ? `${name}离线`
            : s.count
              ? `${s.count} 个会话在回复`
              : '没有进行中的对话'}
        </div>
        {s.state === 'offline' && (
          <div className="pop-row">
            <Dot tone={STATE_TONE.offline} />
            <b>{lastOnlineText()}</b>
          </div>
        )}
        {s.state !== 'offline' && !s.count && (
          <div className="pop-row">
            <Dot tone={STATE_TONE.idle} />
            <b>{status.lastReplyAt ? lastReplyText(status.lastReplyAt) : '今天还没有新的回复'}</b>
          </div>
        )}
        {s.list.map((x) => (
          <div className="pop-row" key={x.id}>
            <Dot tone={STATE_TONE[x.state]} />
            <b>{x.title}</b>
            <span>{x.state === 'tool' ? '调用 ' + (x.tool || '工具') : STATE_TEXT[x.state]}</span>
          </div>
        ))}
        {!s.tgEnabled && (
          <div className="pop-row">
            <Dot tone={STATE_TONE.offline} />
            <b>Telegram 服务未启动</b>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
