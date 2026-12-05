/* 对话框窗体的光的颜色（展示页用）：面板里打开对话框的窗口是什么部件色，这里就给什么颜色；默认是库的 --ll-dialog-hue（hue 不传）。
   对话框页的调节项、「全部状态」里的「光的颜色」一行和用法代码共用 */
export const DIALOG_HUES = [
  { key: 'default', label: '默认', hue: undefined },
  { key: 'sessions', label: '会话蓝', hue: '#6fb6ff' },
  { key: 'settings', label: '设置银灰', hue: '#b4bfe6' },
  { key: 'tasks', label: '任务粉', hue: '#f29fd0' },
] as const;

export type DialogHueKey = (typeof DIALOG_HUES)[number]['key'];

export function dialogHueOf(key: string): string | undefined {
  return DIALOG_HUES.find((h) => h.key === key)?.hue;
}
