import type { CSSProperties, ReactNode } from 'react';
import {
  Avatar,
  Count,
  IconButton,
  RowButton,
  RowList,
  Tab,
  TabList,
  Tabs,
  Tag,
  Time,
  Title,
} from '../../src/controls';
import { IconRestore } from '../../src/icons';
import { LitLayers } from '../../src/lit';
import { Col, ColHead, ColScroll, HeadLine, Kv, KvItem, Window } from '../../src/layout';
import type { ColProps, ColScrollProps, WindowProps } from '../../src/layout';
import { CATEGORY_HUE } from '../lib/stage-lit';
import { definePage, named, propsTable } from './types';
import type { Control, ValuesOf } from './types';

/* 窗口骨架的页面定义：六个全屏共用的那一套。舞台里是一扇带三栏的窗口（内容是假数据）：左栏是会话列表，主栏是消息，右栏是标签页加名称和值。
   能切换：没有左栏、没有右栏（今日概况就没有左栏）、内容很长（三栏都出滚动条，看内容的右边缘不动、主栏栏头盖在内容上面）。
   舞台里窗口按 0.66 倍放，窗口自己按设计的大小排（左栏 300、右栏 400）。
   自动演示：内容变长、去掉左栏、去掉右栏，再回来。 */

const controls = [
  { key: 'left', label: '左栏', kind: 'switch', init: true },
  { key: 'right', label: '右栏', kind: 'switch', init: true },
  { key: 'long', label: '内容很长', kind: 'switch', init: false },
  { key: 'bare', label: '外框由外面画', kind: 'switch', init: false },
] as const satisfies readonly Control[];
export type WindowValues = ValuesOf<typeof controls>;

/** [名字, 群名, 预览, 时间（几小时前）, 头像的颜色] */
const SESSIONS = [
  ['读', '读书会', '洛璃：周六下午 3 点老地方咖啡馆', 1, 'var(--ll-who-1)'],
  ['星', '星空观测站', '小雨：我可以！', 2, 'var(--ll-who-0)'],
  ['周', '周末打球', '胖虎：那就先按不下雨准备', 3, 'var(--ll-who-2)'],
  ['与', '与小雨的私聊', '洛璃：早呀！今天最高只有 9 度', 5, 'var(--ll-who-3)'],
  ['推', '推荐几部科幻小说', '监听触发 · 记下杭州发布的天气预警', 26, 'var(--ll-who-4)'],
  ['帮', '帮我起个群名', '洛璃：到点啦～ 该喝水了', 27, 'var(--ll-who-5)'],
  ['写', '写法测试', '洛璃：只有一个网址的回复', 50, 'var(--ll-who-6)'],
  ['转', '转发与回复', '洛璃：上面是几条转发和回复', 51, 'var(--ll-who-7)'],
  ['预', '预览测试', '洛璃：python', 74, 'var(--ll-who-8)'],
  ['发', '发送文件（群）', '洛璃：这两首都很适合午后', 75, 'var(--ll-who-9)'],
  ['月', '月亮观测', '观星人老周：英仙座流星雨还有吗', 98, 'var(--ll-who-0)'],
  ['天', '天气提醒', '洛璃：大风黄色预警', 99, 'var(--ll-who-1)'],
  ['任', '任务测试', '洛璃：已记下', 120, 'var(--ll-who-2)'],
  ['CLI', 'CLI 会话', '洛璃：星星落进口袋里', 121, 'var(--ll-who-3)'],
] as const;

const MESSAGES = [
  ['小明', '第 5 章看哭了'],
  ['小雨', '“我想变聪明”这句太难受了'],
  ['洛璃', '一周读到第 5 章就好，大概 60 页～ 周日晚上大家一起聊，别熬夜哦！'],
  ['书虫', '下次聚会定在周六下午 3 点？老地方咖啡馆'],
  ['书虫', '@洛璃 帮忙看下咖啡馆周六开到几点'],
  ['洛璃', '咖啡馆周六营业到 22 点，下午 3 点开始时间很宽裕～ 我先帮大家记下啦！'],
  ['阿澈', '好，周六见'],
  ['小雨', '@洛璃 之前说的线上讨论和共享书单都不搞了，那两条不用记了'],
  ['洛璃', '好的，那两条已经删掉啦～ 周六线下见！'],
] as const;

const NOW = new Date(2026, 11, 9, 15, 30);
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000);

/** 用法的几行：栏放不放看有没有；栏里的东西用 … 代替 */
export function windowUsage(v: WindowValues): string {
  return [
    v.bare ? '<div className="ll-lit">' : null,
    v.bare ? '  <LitLayers />' : null,
    '<Window',
    '  title="会话"',
    '  count="14 个"',
    '  actions={restore}',
    v.bare ? '  bare' : null,
    '>',
    v.left ? '  <Col side="left">…</Col>' : null,
    '  <Col side="main">',
    '    <ColHead>…</ColHead>',
    '    <ColScroll underHead>',
    '      …',
    '    </ColScroll>',
    '  </Col>',
    v.right ? '  <Col side="right">…</Col>' : null,
    '</Window>',
    v.bare ? '  <i className="ll-lit-line" />' : null,
    v.bare ? '</div>' : null,
  ]
    .filter((line) => line !== null)
    .join('\n');
}

export function WindowDemo({ v }: { v: WindowValues }) {
  const sessions = v.long ? SESSIONS : SESSIONS.slice(0, 5);
  const messages = v.long ? [...MESSAGES, ...MESSAGES, ...MESSAGES] : MESSAGES.slice(0, 5);
  const frame = (win: ReactNode) =>
    v.bare ? (
      <div
        className="ll-lit sp-win-frame"
        style={{ '--ll-lit-hue': CATEGORY_HUE.layout } as CSSProperties}
      >
        <LitLayers />
        {win}
        <i className="ll-lit-line" aria-hidden="true" />
      </div>
    ) : (
      win
    );
  return (
    <div className="sp-win-box">
      {frame(
        <Window
          title="会话"
          count="14 个"
          hue={CATEGORY_HUE.layout}
          bare={v.bare}
          actions={
            <IconButton aria-label="还原" edge="end">
              <IconRestore />
            </IconButton>
          }
        >
          {v.left && (
            <Col side="left" aria-label="会话列表">
              <ColHead>
                <Title level="sec" count="14 个">
                  全部会话
                </Title>
              </ColHead>
              <ColScroll style={{ '--ll-scroll-pt': '0px' } as CSSProperties}>
                <RowList>
                  {sessions.map(([mark, name, last, ago, hue], i) => (
                    <RowButton
                      key={name}
                      selected={i === 0}
                      lead={<Avatar name={mark} size={34} color={hue} />}
                      title={name}
                      sub={last}
                      side={<Time value={hoursAgo(ago)} now={NOW} />}
                    />
                  ))}
                </RowList>
              </ColScroll>
            </Col>
          )}
          <Col side="main" aria-label="消息">
            <ColHead>
              <HeadLine>
                <Title level="page">读书会</Title>
                <Tag>Telegram 群</Tag>
                <Count>18 条消息 · 5 段</Count>
              </HeadLine>
            </ColHead>
            <ColScroll underHead>
              <div className="sp-win-msgs">
                {messages.map(([who, text], i) => (
                  <p key={i} className="sp-win-msg" data-self={who === '洛璃' ? '' : undefined}>
                    <b>{who}</b>
                    {text}
                  </p>
                ))}
              </div>
            </ColScroll>
          </Col>
          {v.right && (
            <Col side="right" aria-label="这个会话相关">
              <Tabs defaultValue="info">
                <TabList variant="row" aria-label="右栏">
                  <Tab value="mem">
                    记忆<Count>12</Count>
                  </Tab>
                  <Tab value="tasks">
                    任务<Count>3</Count>
                  </Tab>
                  <Tab value="info">信息</Tab>
                </TabList>
              </Tabs>
              <ColScroll>
                <Kv>
                  <KvItem label="类型">Telegram 群</KvItem>
                  <KvItem label="成员">5 人</KvItem>
                  <KvItem label="最近发言">今天 02:58</KvItem>
                  <KvItem label="会话编号" mono>
                    -1001288362002
                  </KvItem>
                  {v.long &&
                    Array.from({ length: 24 }, (_, i) => (
                      <KvItem key={i} label={`第 ${i + 1} 项`}>
                        一段稍长的值，窄的时候会换行显示
                      </KvItem>
                    ))}
                </Kv>
              </ColScroll>
            </Col>
          )}
        </Window>,
      )}
    </div>
  );
}

export const windowPage = definePage({
  zoom: 0.66,
  blurb: '六个全屏共用的窗口：标题栏加三栏',
  controls,
  stageHeight: 520,
  plain: true,
  related: ['setrow', 'kv', 'tabs'],
  script: [
    { wait: 2000, set: { long: true } },
    { wait: 3000, set: { left: false } },
    { wait: 2500, set: { left: true, right: false } },
    { wait: 2500, set: { right: true, long: false } },
    { wait: 1500 },
  ],
  Stage: ({ v }) => <WindowDemo v={v} />,
  imports: () => `import { Col, ColHead, ColScroll, Window } from '@luoli/ui/layout';`,
  usage: windowUsage,
  tables: [
    named(
      'Window',
      propsTable<WindowProps>(
        [
          { name: 'title', type: 'ReactNode' },
          { name: 'count', type: 'ReactNode' },
          { name: 'hue', type: 'string' },
          { name: 'actions', type: 'ReactNode' },
          { name: 'bare', type: 'boolean' },
          { name: 'children', type: 'ReactNode' },
        ],
        `Omit<HTMLAttributes<HTMLElement>, 'title'>`,
      ),
    ),
    named(
      'Col',
      propsTable<ColProps>(
        [{ name: 'side', type: `'left' | 'main' | 'right'` }],
        'HTMLAttributes<HTMLElement>',
      ),
    ),
    named(
      'ColScroll',
      propsTable<ColScrollProps>(
        [{ name: 'underHead', type: 'boolean' }],
        'HTMLAttributes<HTMLDivElement>',
      ),
    ),
  ],
});
