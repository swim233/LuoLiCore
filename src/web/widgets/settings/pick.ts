import { openDetail } from '../../model/settings-nav';
import { selKey } from '../../model/settings-nav-rules';
import type { Sel } from '../../model/settings-nav-rules';

/** 点得进去的一行：mark 是这一项的标记，退回来时靠它找到这一行（还焦点、名称飞回来） */
export interface PickProps {
  mark: string;
  onPick: () => void;
}

export const pickOf = (sel: Sel): PickProps => ({
  mark: selKey(sel),
  onPick: () => openDetail(sel),
});
