import { colorOf } from '@luoli/ui/chat';
import { Avatar } from '@luoli/ui/controls';
import { useSpeakerAvatar } from '../../model/avatars';
import { chatName } from '../../model/chats-rules';
import type { Chat } from '../../model/chats-rules';
import { Hit } from './user-parts';

/* 选群用的零件 */

export function ChatAvatar({ c, size }: { c: Chat; size: 22 | 28 }) {
  const known = !!(c.convId || c.title);
  // 没有会话的群，头像取了名单以后才有，到了推 avatar 事件
  const src = useSpeakerAvatar('telegram', c.id);
  return (
    <Avatar
      size={size}
      name={chatName(c)}
      src={src ?? c.avatar}
      mark={known ? undefined : '?'}
      color={known ? colorOf(c.convId ?? c.id) : 'var(--ll-fg-dim)'}
      aria-hidden="true"
    />
  );
}

/** 一个群：头像、群名，下面一行 id。没有会话的写「尚无会话」 */
export function ChatInfo({ c, q }: { c: Chat; q: string }) {
  const name = chatName(c);
  return (
    <>
      <ChatAvatar c={c} size={28} />
      <div className="us-who">
        <div className={c.title ? 'us-name' : 'us-name us-id'} title={name}>
          <Hit text={name} q={q} />
        </div>
        <div className="us-sub">
          {c.title && (
            <span className="us-id">
              <Hit text={c.id} q={q} />
            </span>
          )}
          {!c.convId && !c.title && <span>尚无会话</span>}
        </div>
      </div>
    </>
  );
}
