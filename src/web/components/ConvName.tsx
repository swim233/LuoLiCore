import type { ReactNode } from 'react';
import { Tag } from '@luoli/ui/controls';
import { KIND_TEXT, convNameOf, tagKindOf } from '../model/conv-kind';
import type { ConvKind } from '../model/types';

/* 会话的名字和种类标识（群聊、私聊、网页、CLI）。面板里写会话名的地方：列表行、标题用 ConvName（或名字加 KindTag），
   整句话里、小钮里只写名字（model/conv-kind.ts 的 convNameOf）。样式在 styles/conv-name.css */

const HUE: Record<ConvKind, string> = {
  group: 'var(--ll-kind-group)',
  private: 'var(--ll-kind-private)',
  web: 'var(--ll-kind-web)',
  cli: 'var(--ll-kind-cli)',
  other: 'var(--ll-kind-cli)',
};

/** 只有标识，给名字另外画的地方（标题行）：<KindTag kind={conv.kind} title={conv.title} />。
    title 是存下来的会话名，名字和标识同一个词时不出；kind 不知道时什么都不画。
    text 换掉标识上的字（颜色仍按种类），hint 是悬停的说明 */
export function KindTag({
  kind,
  title = '',
  text,
  hint,
}: {
  kind: ConvKind | undefined;
  title?: string;
  text?: string;
  hint?: string;
}) {
  const tag = tagKindOf(title, kind);
  if (!tag) return null;
  return (
    <Tag className="conv-tag" hue={HUE[tag]} title={hint}>
      {text ?? KIND_TEXT[tag]}
    </Tag>
  );
}

/** 名字加标识：<ConvName title={conv.title} kind={conv.kind} />。title 传存下来的会话名，去「与 … 的私聊」在里面做。
    占满所在的一行，放不下时截断名字、标识不缩。hover：悬停名字给完整的名字。
    children：名字要画成别的东西时（比如链接）传进来顶替那几个字 */
export function ConvName({
  title,
  kind,
  hover,
  children,
}: {
  title: string;
  kind: ConvKind | undefined;
  hover?: boolean;
  children?: ReactNode;
}) {
  const name = convNameOf(title, kind);
  return (
    <span className="conv-name">
      <span className="conv-name-t" title={hover ? name : undefined}>
        {children ?? name}
      </span>
      <KindTag kind={kind} title={title} />
    </span>
  );
}
