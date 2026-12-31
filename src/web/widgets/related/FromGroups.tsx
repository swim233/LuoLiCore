import { colorOf } from '@luoli/ui/chat';
import { Avatar, Chevron } from '@luoli/ui/controls';
import { focusWhenShown } from '../../components/focus-when-shown';
import { KindTag } from '../../components/ConvName';
import { db } from '../../model/db';
import type { MemoryList } from '../../model/memory';
import { groupUpdatedText } from '../../model/memory-rules';
import { pickConv } from '../sessions/sessionsState';
import { byGroup } from './related-rules';
import { pickTab } from './related-state';

/** 换到那个群的会话，资料停在「记忆」，焦点落到它那一页能聚焦的第一处 */
function goGroup(id: string) {
  pickConv(id);
  pickTab('memory');
  focusWhenShown(() => {
    const page = document.querySelector(`.rl-page[data-memory-of="${CSS.escape(id)}"]`);
    // 列表读出来以前页面上还没有钮
    if (!page?.querySelector('.rl-bar .ll-icon-btn, .ll-empty button')) return null;
    return page.querySelector<HTMLElement>('button, input:not(:disabled)');
  });
}

/** 来自群聊：各个群的记忆里和这个人有关的。群名和内容是别人写的，只当普通文字画 */
export function FromGroups({ groups }: { groups: MemoryList['groups'] }) {
  return (
    <section className="rl-groups" aria-label="来自群聊">
      <h3>来自群聊</h3>
      {byGroup(groups).map((g) => (
        <div key={g.conversationId}>
          <button
            type="button"
            className="rl-group"
            title="在群聊中查看"
            onClick={() => goGroup(g.conversationId)}
          >
            <Avatar
              size={26}
              name={g.title}
              src={db.conv(g.conversationId)?.avatar}
              color={colorOf(g.conversationId)}
              aria-hidden="true"
            />
            <b>{g.title}</b>
            <KindTag kind="group" title={g.title} />
            <small>{groupUpdatedText(g.updatedAt)}</small>
            <Chevron edge="end" />
          </button>
          {g.contents.map((text, i) => (
            <p className="rl-row rl-text" key={i}>
              {text}
            </p>
          ))}
        </div>
      ))}
    </section>
  );
}
