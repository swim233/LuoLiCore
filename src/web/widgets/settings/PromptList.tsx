import type { ReactNode } from 'react';
import type { PromptItem } from '../../../server/types';
import { Moon } from '../../components/Moon';
import { usePrompts } from '../../model/prompts';
import { PERSONA, isPromptDraft } from '../../model/prompts-rules';
import { Mark, Row, SecBlock } from './parts';
import { pickOf } from './pick';
import { PROMPT_COPY, PROMPT_GROUPS } from './schema';

/* 「提示词」的列表：人设单独一张大的，下面内置提示词按用处分几组、一组一张卡片，两列排，说明只留一行。点进去是编辑器（PromptEditor.tsx） */

export const promptCopy = (item: PromptItem) => PROMPT_COPY[item.id] ?? { name: item.id, use: '' };

/** 这份提示词有没有改了没存的草稿 */
export const isDirty = (p: { drafts: Record<string, string> }, item: PromptItem) =>
  item.id in p.drafts && isPromptDraft(item, p.drafts[item.id]!);

/** 名称。带「 · 」的，前半截说的是属于谁，淡一档：几条排在一起时先看见不同的后半截。两截各自飞到标题 */
export function PromptName({ name }: { name: string }) {
  const at = name.indexOf(' · ') + 3;
  if (at < 3) return <span data-fly="name">{name}</span>;
  return (
    <>
      <span className="set-pfx" data-fly="prefix">
        {name.slice(0, at)}
      </span>
      <span data-fly="name">{name.slice(at)}</span>
    </>
  );
}

function PromptRow({ item, lead, wide }: { item: PromptItem; lead?: ReactNode; wide?: boolean }) {
  const p = usePrompts();
  const { name, use } = promptCopy(item);
  return (
    <Row
      className="set-prompt"
      data-wide={wide ? '' : undefined}
      name={<PromptName name={name} />}
      pick={pickOf({ t: 'prompt', id: item.id })}
      lead={lead}
      tags={isDirty(p, item) && <Mark tone="accent">未保存</Mark>}
      desc={
        /* 放不下一行的，悬停时给全文 */
        <span
          onPointerEnter={(e) => {
            const el = e.currentTarget.parentElement!;
            el.title = el.scrollWidth > el.clientWidth ? use : '';
          }}
        >
          {use}
        </span>
      }
    />
  );
}

export function PromptList({ items }: { items: PromptItem[] }) {
  const persona = items.find((x) => x.id === PERSONA);
  const known = new Set(PROMPT_GROUPS.flatMap((g) => g.ids));
  /* 核心服务新加的、这里还没分组的，归在最后一组 */
  const rest = items.filter((x) => x.id !== PERSONA && !known.has(x.id));
  const groups = PROMPT_GROUPS.map((g, i) => ({
    title: g.title,
    items: [
      ...g.ids.flatMap((id) => items.find((x) => x.id === id) ?? []),
      ...(i === PROMPT_GROUPS.length - 1 ? rest : []),
    ],
  })).filter((g) => g.items.length);
  return (
    <>
      {persona && (
        <SecBlock className="set-persona">
          <PromptRow item={persona} lead={<Moon size={24} />} />
        </SecBlock>
      )}
      {groups.length > 0 && (
        <header className="set-sec-h set-prompts-h">
          <h3>内置提示词</h3>
          <p>保存时检查变量，缺少必需的、存在未知的，均不能保存。</p>
        </header>
      )}
      {groups.map((g) => (
        <section key={g.title} className="set-sec set-prompts" aria-label={g.title}>
          <h4>{g.title}</h4>
          <div className="set-card ll-face">
            {/* 单数的一组，头一条是这组的主指令，占满一行，后面的正好成对 */}
            {g.items.map((item, i) => (
              <PromptRow key={item.id} item={item} wide={i === 0 && g.items.length % 2 === 1} />
            ))}
          </div>
        </section>
      ))}
    </>
  );
}
