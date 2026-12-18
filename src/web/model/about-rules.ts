import type { SettingItem, SettingSource, SettingValue } from '../../server/types';
import { restoreTo, showValue } from './changed-rules';
import { isValueItem } from './settings-rules';
import type { ValueItem } from './settings-rules';

/* Telegram 四项在中栏上的概况，和右栏里那张表的纯逻辑：哪几行有、「恢复为」写什么。
   这四项是白名单（id 的列表）、唤醒词（词的列表）、出错提示（文字），没有单位、范围，也不是密钥。
   不碰界面和网络；恢复在 restore.ts，界面在 widgets/settings/Detail.tsx。
   值的写法同「运行信息」里那张表（changed-rules.ts 的 showValue）：列表用顿号连、空的写「空」。 */

/** 表的一行：名目在左、内容在右；mono 是内容用等宽字（环境变量名） */
interface AboutRow {
  k: string;
  v: string;
  mono?: boolean;
}

export interface AboutView {
  rows: AboutRow[];
  /** 来历是「在面板中修改」时有：「恢复为 …」钮上写的字（不含「恢复为 」） */
  restoreTo?: string;
}

/** 值的来历 */
export const SOURCE_TEXT: Record<SettingSource, string> = {
  file: '在面板中修改',
  env: '来自 .env',
  default: '默认值',
};

/** 一项设置的表：默认值（有才写）、值的来历、环境变量（name 是设置的名字）。当前的值不列：右栏里的控件自己就是当前的值 */
export function aboutSetting(name: string, item: ValueItem): AboutView {
  const rows: AboutRow[] = [];
  if (item.default !== undefined) rows.push({ k: '默认值', v: showValue(item.default) });
  rows.push({ k: '值的来历', v: SOURCE_TEXT[item.source] });
  rows.push({ k: '环境变量', v: name, mono: true });
  return { rows, restoreTo: item.source === 'file' ? restoreTo(item) : undefined };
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
