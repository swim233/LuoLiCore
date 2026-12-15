import { DESK_IDS } from '../state/desk';
import { DeskCard } from './DeskCard';

/* 桌面：4 列 × 4 行的格子，三张卡片各占固定的位置（会话占左边三列、四行；第四列上面两行是今日概况、下面两行是任务），
   不能换位置、改大小、收起。格子的大小、间隔在 styles/desk.css。
   「此刻」不是桌面上的部件：没有卡片，只有全屏，和顶栏状态钮点开的小窗（NowPopLayer） */
export function Desk() {
  return (
    <div className="desk" id="desk" aria-label="桌面">
      {DESK_IDS.map((id) => (
        <DeskCard key={id} id={id} />
      ))}
    </div>
  );
}
