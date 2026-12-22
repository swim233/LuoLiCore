import type { SettingItem, SettingValue } from '../../server/types';
import { isValueItem } from './settings-rules';

/* Telegram 四项在中栏上的概况、中栏一行名称后面记号的纯逻辑。
   这四项是白名单（id 的列表）、唤醒词（词的列表）、出错提示（文字），没有单位、范围，也不是密钥。
   不碰界面和网络；界面在 widgets/settings。 */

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
