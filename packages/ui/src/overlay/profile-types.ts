import type { ReactElement, ReactNode } from 'react';

/* 资料卡（ProfileCard）的数据形状。库不认识人、群、会话：头像、名字、几行、统计的字都由用的地方算好交进来。 */

/** 卡片里的一行：「名称 值 [复制钮]」，如「ID 5210819003 [复制]」；不给 name 就只有值（如「@xiaoming [复制]」） */
export interface ProfileRow {
  name?: string;
  value: string;
  /** 值用等宽字体（编号、用户名） */
  mono?: boolean;
  /** 值后面的复制钮：text 是复制的文字，label 是悬停说明和读屏的名字（「复制 ID」）；复制成功出提示条 labels.copied */
  copy?: { text: string; label: string };
}

/**
 * 卡片现在是什么状态（由用的地方说）：
 * - ready：统计那一块（stats）是取回来的；
 * - loading：头部和几行已经有，统计那一块在加载（画骨架）；
 * - error：统计那一块读取失败，写一句 labels.error 加一个「重试」（onRetry）；
 * - missing：整张卡片没有头像、几行和统计，只有 name 作标题，下面一句 labels.missing（「未找到此用户」）
 */
export type ProfileStatus = 'ready' | 'loading' | 'error' | 'missing';

/** 资料卡里写死的字：中文默认值，用的地方按需换 */
export interface ProfileLabels {
  /** 复制成功、失败的提示条 */
  copied: string;
  copyFailed: string;
  /** 读取失败的一句、「重试」钮的字、找不到的一句、加载中的读屏名字 */
  error: string;
  retry: string;
  missing: string;
  loading: string;
}

export interface ProfileCardProps {
  open: boolean;
  /** 想开、想关（点触发的东西、点外面、Esc）时调；同一时刻只开一张由用的地方管 */
  onOpenChange: (open: boolean) => void;
  /** 点的那个东西（一个元素，如头像按钮、@ 的 span）：卡片盖在它上面，它里面有库的 Avatar 时卡片里的头像从那里长出来；关了焦点回到它。
      库把它当作弹出框的触发元素 */
  trigger: ReactElement;
  /** 头部：头像（用的地方画好，用库的 Avatar size={64}）；missing 时不画 */
  avatar?: ReactNode;
  /** 名字；missing 时是标题（如「@xiaoming」） */
  name: string;
  /** 名字旁边的种类的标签（如「群」）；可选 */
  tag?: string;
  /** 头部下面的几行 */
  rows?: readonly ProfileRow[];
  /** 统计的几行字（一行一项，如「此会话中 1,284 条消息」） */
  stats?: readonly ReactNode[];
  status?: ProfileStatus;
  /** error 状态下「重试」点了调 */
  onRetry?: () => void;
  /** 卡片整体的读屏名字；不给用 name */
  label?: string;
  /** 卡片画在哪个元素里（Portal 的挂载点）；不给是 <body> */
  container?: HTMLElement | null;
  /** 选择器：点的东西在它里面时，卡片的右边不出它的右边；不给只管不出窗口 */
  within?: string;
  /** 打开时焦点进卡片、关了回到触发的东西，默认 true；写 false 时焦点哪也不去（展示页同时摆几张卡片、自动演示用，免得抢焦点） */
  autoFocus?: boolean;
  labels?: Partial<ProfileLabels>;
}
