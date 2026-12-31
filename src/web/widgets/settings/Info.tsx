import { useEffect } from 'react';
import type { ReactNode } from 'react';
import { useNow } from '../../lib/now';
import { dateTimeText, stateText, telegramLine } from '../../model/info-rules';
import { useLinkPhase } from '../../model/link';
import { useStartedAt } from '../../model/service';
import { refreshInfo } from '../../model/settings';
import { status, useStatus } from '../../model/status';
import { useAssistant } from '../../model/who';
import { Mark, Row, SecBlock } from './parts';

/* 只读的「运行信息」：核心服务在不在运行、什么时候启动的、Telegram 连没连上 */

const Fact = ({ name, children }: { name: string; children: ReactNode }) => (
  <Row name={name}>
    <span className="set-val">{children}</span>
  </Row>
);

export function AboutBody() {
  const startedAt = useStartedAt();
  const now = useNow(60_000); // 运行了多久，每分钟更新一次
  const snap = useStatus();
  const down = useLinkPhase() === 'down';
  const { username } = useAssistant();
  useEffect(() => void refreshInfo(), []);
  const tg = telegramLine({
    enabled: snap.tgEnabled,
    online: status.online,
    username,
    lastOnlineAt: status.lastOnlineAt,
  });
  return (
    <SecBlock title="核心服务">
      <Fact name="状态">
        <Mark tone={down ? 'danger' : undefined}>{stateText(startedAt, now, down)}</Mark>
      </Fact>
      {startedAt !== null && <Fact name="启动时间">{dateTimeText(startedAt)}</Fact>}
      <Fact name="Telegram">
        <Mark tone={tg.tone === 'ok' ? undefined : 'dim'}>{tg.text}</Mark>
      </Fact>
    </SecBlock>
  );
}
