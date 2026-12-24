import type { SettingItem, SettingValue } from '../../server/types';
import { isValueItem } from './settings-rules';

/* 唤醒词在中栏上的概况、中栏一行名称后面记号的纯逻辑。
   不碰界面和网络；界面在 widgets/settings。 */

/** 唤醒词在中栏上的概况：用顿号连，放不下由样式截成一行 */
export function wakeWordsSummary(value: SettingValue | undefined): string {
  return Array.isArray(value) && value.length ? value.join('、') : '未设置';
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
