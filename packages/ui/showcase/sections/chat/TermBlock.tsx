import { Term, TermDay, TermResult, TermRow, TermSum, TermTool } from '../../../src/chat';
import { Stage } from '../../components/Stage';
import { Group } from '../controls/shared';
import { useStageKind } from '../controls/shared';

/* 「终端」一块：所有种类的行、出字时的光标、出错的状态行、换日的分隔（更早的日期、今天） */
const DAY_MS = 864e5;
export function TermBlock() {
  const kind = useStageKind();
  return (
    <Group id="chat-term">
      <Stage kind={kind}>
        <div className="sp-term-box" data-demo="term">
          <Term>
            <TermDay value={Date.now() - 3 * DAY_MS} />
            <TermRow kind="user" time="14:00" who="小明" whoColor="var(--ll-who-0)">
              第 5 章看哭了
            </TermRow>
            <TermRow kind="user" time="14:20" who="小雨" whoColor="var(--ll-who-3)">
              “我想变聪明”这句太难受了
            </TermRow>
            <TermRow kind="luoli" time="14:21" who="洛璃">
              一周读到第 5 章就好，大概 60 页～ 周日晚上大家一起聊
            </TermRow>
            <TermDay value={Date.now()} />
            <TermRow kind="tool" time="16:02" who="洛璃">
              调用了 <TermTool>抓取网页</TermTool>{' '}
              <TermSum>cafe.example.com/hours · 咖啡馆营业时间：周六 10:00-22:00</TermSum>{' '}
              <TermResult>✓ 0.6s</TermResult>
            </TermRow>
            <TermRow kind="tool" time="16:02" who="洛璃">
              调用出错 <TermTool>新增记忆</TermTool> <TermSum>读书会下次聚会</TermSum>{' '}
              <TermResult bad>× 出错</TermResult>
            </TermRow>
            <TermRow kind="dim" time="16:03">
              等待合并
            </TermRow>
            <TermRow kind="dim" time="16:03" tone="danger">
              出错：回复中断
            </TermRow>
            <TermRow kind="luoli" time="16:04" who="洛璃" live>
              咖啡馆周六营业到 22 点，下午 3 点开始时间很宽裕～
            </TermRow>
          </Term>
        </div>
      </Stage>
    </Group>
  );
}
