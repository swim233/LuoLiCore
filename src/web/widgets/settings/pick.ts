import { pickDetail, useSel } from '../../model/settings-nav';
import { sameSel, selKey } from '../../model/settings-nav-rules';
import type { Sel } from '../../model/settings-nav-rules';

/** 名称点了能选中这一行（右栏显示这一项的详情）：mark 是选中项的标记（让关掉右栏以后能把焦点还给这一行的名称），picked 是正选着 */
export interface PickProps {
  mark: string;
  picked: boolean;
  onPick: () => void;
  /** 这一项的名称：名称按钮的读屏名是「关于此项：名称」（旁边的控件读屏名就是名称，不和它重名）；整行能点的行不用 */
  label?: string;
}

/* 一行的名称点了选中这一行（右栏显示它的详情）：这一行此刻是不是选中的，点了做什么。选中的状态在 model/settings-nav.ts */
export function usePick(sel: Sel, label?: string): PickProps {
  const cur = useSel();
  return { mark: selKey(sel), picked: sameSel(cur, sel), onPick: () => pickDetail(sel), label };
}
