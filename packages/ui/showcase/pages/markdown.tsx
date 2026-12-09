import type { ComponentProps } from 'react';
import { ChatMentions, Hl, Markdown } from '../../src/chat';
import { definePage, named, propsTable } from './types';
import type { Control, ValuesOf } from './types';

/* Markdown 和高亮的页面定义：舞台里是一段排好的 Markdown（Markdown，洛璃的回复就是这样画的），下面一行是 Hl（别人、自己发的消息只做高亮，不按 Markdown）。
   能调：内容（多行文字，下沿一排预设：列表、代码块、表格、引用与链接）、高亮「提到她」（hits：提到名字、唤醒词、@bot 的加亮；名字、唤醒词由根上的 ChatMentions 给）。
   只摆着看，没有指针，隔一会儿换一段预设；「引用与链接」那一段里有「nori」，换到它时开着、关着各看一遍高亮；一轮走完回到初始值。
   文字取自「全部状态」里 Markdown 那一块现成的示例。 */

const LIST = `## 周末聚会安排

**时间**：周六下午 3 点，*老地方*咖啡馆（~~原定周日~~ 已改）。

1. 先确认人数
2. 再订位置
   - 带上《献给阿尔吉侬的花束》
   - 记得带围巾

- [x] 已完成的事
- [ ] 没完成的事`;
const CODE = `行内代码 \`npm run build\` 和 \`a < b && c\`。

\`\`\`ts
const sum = (a: number, b: number) => a + b;
console.log(sum(1, 2));
\`\`\``;
const TABLE = `| 项目 | 时间 | 备注 |
| --- | --- | --- |
| 聚餐 | 18:00 | 订 6 人位 |
| 散步 | 20:00 | 看天气，下雨就改成室内 |`;
const QUOTE = `> 引用：一个回车就换行，
> 不用空两行。

网址 https://example.com/m42 能点，[Markdown 写的链接](https://example.com/doc) 悬停显示网址。nori 你觉得呢`;
/** Hl 那一行：别人发的消息，原样文字，高亮数字、网址、@ 某人的小标签和提到助手 */
const LINE =
  '@小明 @洛璃 帮我看看 https://example.com/m42 周六 3 点 2000 元 **不加粗**，nori 你觉得呢 @luoli_bot';

const controls = [
  { key: 'text', label: '内容', kind: 'multiline', init: LIST },
  { key: 'hits', label: '提及高亮', kind: 'switch', init: true },
] as const satisfies readonly Control[];
export type MarkdownValues = ValuesOf<typeof controls>;

/** 用法的几行：Markdown 的 hits 默认关，开着才传；Hl 的 hits 必传；名字、唤醒词由根上的 ChatMentions 给 */
export function markdownUsage(v: MarkdownValues): string {
  return [
    '// 根上须放 ChatMentions',
    `<Markdown text={text}${v.hits ? ' hits' : ''} />`,
    `<Hl text={line} ${v.hits ? 'hits' : 'hits={false}'} />`,
  ].join('\n');
}

export const markdownPage = definePage({
  zoom: 1.2,
  controls,
  stageHeight: 540,
  presetTexts: {
    key: 'text',
    items: [
      ['列表', LIST],
      ['代码块', CODE],
      ['表格', TABLE],
      ['引用与链接', QUOTE],
    ],
  },
  related: ['bubble', 'typed', 'bubble-parts'],
  script: [
    { wait: 1800, set: { text: CODE } },
    { wait: 2600, set: { text: TABLE } },
    { wait: 2600, set: { text: QUOTE } },
    { wait: 2000, set: { hits: false } },
    { wait: 1800, set: { hits: true } },
    { wait: 1000, set: { text: LIST } },
    { wait: 1200 },
  ],
  Stage: ({ v }) => (
    <ChatMentions value={{ name: '洛璃', wakeWords: ['nori'], username: 'luoli_bot' }}>
      <div className="sp-md ll-inset" data-demo="markdown-stage">
        <Markdown text={v.text} hits={v.hits} />
        <div className="sp-md-line">
          <Hl text={LINE} hits={v.hits} />
        </div>
      </div>
    </ChatMentions>
  ),
  imports: () => `import { Hl, Markdown } from '@luoli/ui/chat';`,
  usage: markdownUsage,
  styles: ['@luoli/ui/styles.css', '@luoli/ui/chat.css'],
  tables: [
    named(
      'Markdown',
      propsTable<ComponentProps<typeof Markdown>>([
        { name: 'text', type: 'string' },
        { name: 'hits', type: 'boolean', def: 'false' },
        { name: 'tail', type: 'ReactNode' },
        { name: 'fresh', type: 'readonly Batch[]' },
        { name: 'tokens', type: 'Token[]' },
        { name: 'labels', type: 'Partial<ChatLabels>' },
      ]),
    ),
    named(
      'Hl',
      propsTable<ComponentProps<typeof Hl>>([
        { name: 'text', type: 'string' },
        { name: 'hits', type: 'boolean' },
        { name: 'links', type: 'boolean', def: 'true' },
        { name: 'fresh', type: 'readonly Batch[]' },
      ]),
    ),
  ],
});
