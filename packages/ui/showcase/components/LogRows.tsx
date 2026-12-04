import type { LogItem } from '../../src/scroll';

/* 长列表演示用的行：「长列表」页的舞台和「全部状态」里的块共用。第 n 条是一句话，每三条里有一条长一点、其中一半再长一倍
   （折成几行：行高是估的，量到真实高度以后位置照样对，要有高矮不一的行才看得出来） */
const LONG = '周六上午九点在植物园北门集合，带上相机和水，拍到中午一起吃饭。';
const LONGER = '下午去河边拍日落，天气不好就改到周日，具体时间周五晚上再定。';
const rowText = (n: number) =>
  `这是第 ${n} 条消息。${n % 3 === 0 ? LONG + (n % 2 === 1 ? LONGER : '') : ''}`;

export function logRow(key: string, n: number): LogItem {
  return {
    key,
    est: 56,
    node: (
      <div className="sc-scr-msg" data-msg={key}>
        {rowText(n)}
      </div>
    ),
  };
}
