import type { SettingItem, SettingSource, SettingValue } from '../../server/types';
import { restoreTo, showValue } from './changed-rules';
import { isValueItem } from './settings-rules';

/* 右栏里「关于此项」那张表的纯逻辑：名目和内容怎么写、哪几行有、「恢复为」写什么，和 Telegram 四行在中栏上的概况。
   不碰界面和网络；恢复在 restore.ts，界面在 widgets/settings/Detail.tsx。
   值的写法同「运行信息」里那张表（changed-rules.ts 的 showValue）：数字带单位、开关写开关、列表用顿号连、空的写「空」；
   密钥任何时候不显示值，只写「已设置」「未设置」。 */

/** 一项设置在面板里的名称、说明、单位（照 schema.ts 的 FieldDef） */
interface AboutField {
  name: string;
  label: string;
  desc?: string;
  unit?: string;
}

/** 表的一行：名目在左、内容在右；mono 是内容用等宽字（环境变量名） */
interface AboutRow {
  k: string;
  v: string;
  mono?: boolean;
}

export interface AboutView {
  title: string;
  /** 标题后面的小标签「只读」（Bot token） */
  readonly?: boolean;
  /** 较长的说明；没有就不写 */
  desc?: string;
  rows: AboutRow[];
  /** 表下面的一句 */
  foot?: string;
  /** 来历是「在面板中修改」时有：「恢复为 …」钮上写的字（不含「恢复为 」） */
  restoreTo?: string;
  secret: boolean;
}

/** 值的来历 */
export const SOURCE_TEXT: Record<SettingSource, string> = {
  file: '在面板中修改',
  env: '来自 .env',
  default: '默认值',
};

/**
 * 整数项的上限大到没有意义的界线：接口给的 max 不小于它时当作没有上限。核心服务里几个超时项的上限是毫秒换算后的安全整数
 * （2147483 秒），写出来只是技术上的数
 */
export const UNBOUNDED_MAX = 2147483;

/** 整数项的取值范围：「2 至 60」「不小于 0」；两头都没有时不写（上限大到 UNBOUNDED_MAX 以上的当作没有） */
export function rangeText(min?: number, max?: number): string | null {
  const top = max !== undefined && max >= UNBOUNDED_MAX ? undefined : max;
  if (min === undefined && top === undefined) return null;
  if (top === undefined) return `不小于 ${min}`;
  return `${min ?? 0} 至 ${top}`;
}

/** 只许几个值的整数项的选项：「1、7、30 天」 */
export const optionsText = (options: readonly number[], unit?: string): string =>
  options.join('、') + (unit ? ` ${unit}` : '');

/**
 * 普通项（含接口三项、密钥）：当前的值（存着的，不是草稿）、默认值（有才写）、取值范围（整数项；只许几个值的写选项）、值的来历、环境变量。
 * value 写 false 时不列「当前的值」（Telegram 四项的右栏里，控件自己就是当前的值）
 */
export function aboutSetting(
  f: AboutField,
  item: SettingItem,
  desc: string | undefined,
  opts: { value?: boolean } = {},
): AboutView {
  const secret = item.kind === 'secret';
  const rows: AboutRow[] = [];
  if (opts.value !== false) {
    rows.push({
      k: '当前的值',
      v: item.kind === 'secret' ? (item.set ? '已设置' : '未设置') : showValue(item.value, f.unit),
    });
  }
  if (item.kind !== 'secret' && item.default !== undefined) {
    rows.push({ k: '默认值', v: showValue(item.default, f.unit) });
  }
  // 只许几个值的整数项（Files API 文件保留时间）写选项，不写范围：范围里的值不都能选
  const options = item.kind === 'int' ? item.options : undefined;
  const range = item.kind === 'int' && !options ? rangeText(item.min, item.max) : null;
  if (options) rows.push({ k: '选项', v: optionsText(options, f.unit) });
  if (range) rows.push({ k: '取值范围', v: range });
  rows.push({ k: '值的来历', v: SOURCE_TEXT[item.source] });
  rows.push({ k: '环境变量', v: f.name, mono: true });
  return {
    title: f.label,
    desc,
    rows,
    restoreTo: item.source === 'file' ? restoreTo(item, f.unit) : undefined,
    secret,
  };
}

/** Bot token：不是设置，只在启动时从环境变量读；没有恢复 */
export function aboutToken(f: AboutField, set: boolean, desc: string | undefined): AboutView {
  return {
    title: f.label,
    readonly: true,
    desc,
    rows: [
      { k: '当前的值', v: set ? '已设置' : '未设置' },
      { k: '值的来历', v: SOURCE_TEXT.env },
      { k: '环境变量', v: f.name, mono: true },
    ],
    foot: '仅在启动时读取。',
    secret: true,
  };
}

/** 「外观」里的项：存在浏览器里，没有来历、环境变量、恢复 */
export function aboutAppearance(a: { label: string; desc?: string; default?: string }): AboutView {
  const rows: AboutRow[] = [];
  if (a.default) rows.push({ k: '默认值', v: a.default });
  rows.push({ k: '保存位置', v: '仅保存在此浏览器' });
  return { title: a.label, desc: a.desc, rows, secret: false };
}

/** Telegram 四项在中栏上的概况：群、用户写个数；唤醒词用顿号连；出错提示写当前的文字（放不下由样式截成一行）；没有的写「未设置」 */
export function tgSummary(name: string, value: SettingValue | undefined): string {
  if (name === 'LUOLI_TELEGRAM_CHATS' || name === 'LUOLI_TELEGRAM_USERS') {
    return `${Array.isArray(value) ? value.length : 0} 个`;
  }
  if (name === 'LUOLI_WAKE_WORDS') {
    return Array.isArray(value) && value.length ? value.join('、') : '未设置';
  }
  return typeof value === 'string' && value ? value : '未设置';
}

/** 存着的值（不看没存进去的）；核心服务没给这一项、是密钥时没有 */
export function storedValue(
  items: Readonly<Record<string, SettingItem>>,
  name: string,
): SettingValue | undefined {
  const item = items[name];
  return isValueItem(item) ? item.value : undefined;
}

/** 中栏一行名称后面的记号：这一项正在存（保存中），没存进去（未保存：核心服务没收、没响应、面板自己先查没过，控件里留着没存的值）；平时没有 */
export type RowMark = 'saving' | 'unsaved' | null;

export function rowMark(
  s: { busy: Readonly<Record<string, true>>; errors: Readonly<Record<string, unknown>> },
  name: string,
): RowMark {
  if (s.busy[name]) return 'saving';
  return name in s.errors ? 'unsaved' : null;
}
