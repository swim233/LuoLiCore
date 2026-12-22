import { PART_HUES } from './part-hues';

/* 「面」页光面那一块里摆的几张：六种颜色（面板六个部件的颜色和圆心、挪动的时长，延迟错开）和能换的几个预设色。
   颜色取自 part-hues.ts；圆心和时长是面板里各部件定义的 lit 的一份拷贝（展示页不引面板的代码），面板改了要跟着改 */
export interface LitSample {
  id: string;
  /** 颜色的名字（页上显示） */
  name: string;
  hue: string;
  /** 两团光的圆心（百分比，相对卡片） */
  x: string;
  y: string;
  /** 大的一团挪一个来回的时长；延迟为负是从中途开始，各张错开 */
  period: string;
  delay: string;
}

const { now, sessions, conversation, stats, tasks, settings } = PART_HUES;

export const LIT_SAMPLES: readonly LitSample[] = [
  { id: 'blue-pale', name: '淡蓝', hue: now, x: '4%', y: '104%', period: '11s', delay: '0s' },
  { id: 'blue', name: '蓝', hue: sessions, x: '0%', y: '0%', period: '14s', delay: '-3s' },
  { id: 'violet', name: '紫', hue: conversation, x: '0%', y: '100%', period: '12s', delay: '-5s' },
  { id: 'mint', name: '薄荷绿', hue: stats, x: '98%', y: '-6%', period: '13s', delay: '-7s' },
  { id: 'pink', name: '粉', hue: tasks, x: '100%', y: '0%', period: '12.5s', delay: '-9s' },
  { id: 'silver', name: '银灰', hue: settings, x: '50%', y: '118%', period: '15s', delay: '-4s' },
];

/** 能操作的那一张换颜色用的预设：上面六种加金（回复中）、红（出错） */
export const LIT_PRESETS: readonly { name: string; hue: string }[] = [
  ...LIT_SAMPLES.map(({ name, hue }) => ({ name, hue })),
  { name: '金', hue: '#e9c987' },
  { name: '红', hue: '#e58a8a' },
];
