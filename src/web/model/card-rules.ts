import type {
  PromptItem,
  SettingItem,
  SettingValue,
  SettingsService,
  SettingsTool,
  SettingsToolGroup,
} from '../../server/types';
import { uptimeText } from './info-rules';
import { PERSONA } from './prompts-rules';
import { masterOn, toolOn } from './tools-rules';

/* 设置的桌面卡片和胶囊上的字：每个分组入口下面的一行摘要、最上面入口的小字、有草稿时的字、设置没读到时的字、点入口进哪个分组。
   不碰界面；界面在 widgets/settings/Card.tsx。字照 .grill/settings/copy-final.json 的 card.*，设置没读到时用面板里已有的三句。 */

export interface CardData {
  items: Readonly<Record<string, SettingItem>>;
  prompts: readonly PromptItem[];
  /** 提示词读到了（没读到时「提示词」入口只写分组名） */
  promptsReady: boolean;
  tools: readonly SettingsTool[];
  /** 工具的组（有总开关的组，总开关关着时组里的工具都算关着） */
  toolGroups: readonly SettingsToolGroup[];
  services: readonly SettingsService[];
  /** 核心服务启动的时间；还不知道是 null */
  startedAt: number | null;
  now: number;
  /** 连不上核心服务（读到过的内容照旧显示，只有「运行信息」的摘要换成「连接中断」） */
  down: boolean;
}

function valueOf(d: CardData, name: string): SettingValue | undefined {
  const item = d.items[name];
  return item && item.kind !== 'secret' ? item.value : undefined;
}
const text = (d: CardData, name: string) => {
  const v = valueOf(d, name);
  return typeof v === 'string' ? v : undefined;
};
const num = (d: CardData, name: string) => {
  const v = valueOf(d, name);
  return typeof v === 'number' ? v : undefined;
};
const count = (d: CardData, name: string) => {
  const v = valueOf(d, name);
  return Array.isArray(v) ? v.length : undefined;
};

/** 有没保存的草稿时的字 */
export const draftsText = (n: number): string => `${n} 项修改尚未保存`;
/** 白名单的数怎么写（分组入口的摘要、入口的小字、卡片主视觉的小标签共用） */
export const chatsText = (n: number): string => `${n} 个群`;
export const usersText = (n: number): string => `${n} 位用户`;
/** 唤醒词怎么写：名称「唤醒词」加当前的词，多个用顿号连起来（和「在面板中修改过的项」里列表的写法一样） */
export const wakeText = (words: readonly string[]): string => `唤醒词 ${words.join('、')}`;

/**
 * 「工具与服务」入口下面的一行：「n 个工具 · m 个服务」，数的是装上的；装着的工具里有开关关着的（或它那一组的总开关关着的，如记忆）
 * 后面接「 · k 个已关闭」；有服务没安装（含停用）时服务写成「m / 总数 个服务」
 */
export function toolsSummary(d: CardData): string {
  const installed = d.tools.filter((t) => t.installed);
  const closed = installed.filter((t) => {
    const group = d.toolGroups.find((g) => g.tools.includes(t.name));
    return !toolOn(d, t) || (group !== undefined && !masterOn(group, d));
  }).length;
  const on = d.services.filter((s) => s.installed).length;
  const services = on < d.services.length ? `${on} / ${d.services.length} 个服务` : `${on} 个服务`;
  return `${installed.length} 个工具 · ${services}${closed > 0 ? ` · ${closed} 个已关闭` : ''}`;
}

/** 一个分组入口下面的一行摘要；读不到数据的（设置没读到、提示词没读到、服务还没告诉面板启动时间）是 undefined，入口只写分组名 */
export function groupSummary(id: string, d: CardData): string | undefined {
  switch (id) {
    case 'general': {
      const name = text(d, 'LUOLI_NAME');
      const on = valueOf(d, 'LUOLI_REQUEST_LOG');
      const days = num(d, 'LUOLI_REQUEST_LOG_DAYS');
      if (name === undefined || typeof on !== 'boolean') return undefined;
      if (!on) return `${name} · 请求记录已关闭`;
      if (days === undefined) return undefined;
      return days === 0 ? `${name} · 请求记录永久保留` : `${name} · 请求记录保留 ${days} 天`;
    }
    case 'model':
      return text(d, 'LUOLI_MODEL');
    case 'prompts':
      return d.promptsReady
        ? `人设 · ${d.prompts.filter((p) => p.id !== PERSONA).length} 个内置提示词`
        : undefined;
    case 'reply': {
      const steps = num(d, 'LUOLI_MAX_STEPS');
      const secs = num(d, 'LUOLI_REPLY_TIMEOUT');
      return steps === undefined || secs === undefined
        ? undefined
        : `最多 ${steps} 步 · ${secs} 秒`;
    }
    case 'telegram': {
      const chats = count(d, 'LUOLI_TELEGRAM_CHATS');
      const users = count(d, 'LUOLI_TELEGRAM_USERS');
      return chats === undefined || users === undefined
        ? undefined
        : `${chatsText(chats)} · ${usersText(users)}`;
    }
    case 'tools':
      return toolsSummary(d);
    case 'about':
      if (d.down) return '连接中断';
      return d.startedAt === null ? undefined : `已运行 ${uptimeText(d.now - d.startedAt)}`;
    default:
      return undefined;
  }
}

/** 最上面入口的小字：有草稿时写草稿数，平时「模型 … · n 个群 · m 位用户」 */
export function entrySub(d: CardData, drafts: number): string | undefined {
  if (drafts > 0) return draftsText(drafts);
  const model = text(d, 'LUOLI_MODEL');
  const chats = count(d, 'LUOLI_TELEGRAM_CHATS');
  const users = count(d, 'LUOLI_TELEGRAM_USERS');
  if (model === undefined || chats === undefined || users === undefined) return undefined;
  return `模型 ${model} · ${chatsText(chats)} · ${usersText(users)}`;
}

/** 胶囊右边的字：有草稿时写草稿数，平时「模型 …」 */
export function thumbText(d: CardData, drafts: number): string | undefined {
  if (drafts > 0) return draftsText(drafts);
  const model = text(d, 'LUOLI_MODEL');
  return model === undefined ? undefined : `模型 ${model}`;
}

/** 设置没读到时卡片入口、胶囊上写的字：连不上写连接中断，读取失败写失败，还没读到写加载中；读到了是 null */
export function unreadText(load: 'loading' | 'ready' | 'error', down: boolean): string | null {
  if (load === 'ready') return null;
  if (down) return '与核心服务的连接中断';
  return load === 'error' ? '设置读取失败' : '加载中…';
}

/**
 * 点最上面入口进哪个分组：有草稿的第一个分组（order 是分组在左边的先后）；没有草稿时进上次看的分组，
 * 上次看的是「外观」（本地设置）或没看过时进「模型」
 */
export function entryTarget(
  order: readonly string[],
  drafts: Readonly<Record<string, number>>,
  last: string | undefined,
): string {
  const first = order.find((id) => (drafts[id] ?? 0) > 0);
  if (first) return first;
  return last && last !== 'appearance' ? last : 'model';
}

/**
 * 桌面卡片主视觉：一行小字「模型」、下面模型名的大字、再下面一排小标签。
 * - 设置没读到（unread 是 unreadText 给的三句之一）：模型名的位置写那一句（note 为真，样式里小一点），不出小标签；
 * - 小形态：小标签是「n 个群」「m 位用户」，有草稿时整排换成「n 项修改尚未保存」；大形态再加唤醒词，有草稿时照旧（入口那一行写草稿数）；
 * - 读不到的数（设置里没有这一项）对应的小标签不出。
 */
export interface Hero {
  /** 模型名，或者设置没读到时的那一句 */
  model: string;
  note: boolean;
  chips: string[];
}
export function heroOf(
  d: CardData | null,
  unread: string | null,
  drafts: number,
  small: boolean,
): Hero {
  if (unread || !d) return { model: unread ?? '', note: true, chips: [] };
  const model = text(d, 'LUOLI_MODEL') ?? '';
  if (small && drafts > 0) return { model, note: false, chips: [draftsText(drafts)] };
  const chips: string[] = [];
  const chats = count(d, 'LUOLI_TELEGRAM_CHATS');
  const users = count(d, 'LUOLI_TELEGRAM_USERS');
  if (chats !== undefined) chips.push(chatsText(chats));
  if (users !== undefined) chips.push(usersText(users));
  const wake = valueOf(d, 'LUOLI_WAKE_WORDS');
  if (!small && Array.isArray(wake) && wake.length) chips.push(wakeText(wake));
  return { model, note: false, chips };
}

/** 宽而矮的大形态左下角那一行小字：「核心服务 · 已运行 3 天 2 小时」（连不上写「核心服务 · 连接中断」）；还不知道启动时间是 undefined */
export function uptimeLine(d: CardData | null): string | undefined {
  const t = d ? groupSummary('about', d) : undefined;
  return t === undefined ? undefined : `核心服务 · ${t}`;
}
