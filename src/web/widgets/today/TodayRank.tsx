import type { CSSProperties } from 'react';
import { Avatar, Chevron, Empty, Meter, Roll, RowButton, RowList, Title } from '@luoli/ui/controls';
import { colorOf } from '@luoli/ui/chat';
import { Col, ColHead, ColScroll } from '@luoli/ui/layout';
import { db } from '../../model/db';
import type { TodaySummary } from '../../model/types';
import type { WidgetHandle } from '../types';

/* 全屏「今日概况」的右栏：各会话今天的回复（多的在前）。每行：头像（22，标题的第一个字；命令行会话是 >_）、会话的标题、回复数、行尾一个箭头，
   下面一道按比例的细条（最多的是满的）；整行能点，点了去「会话」的全屏并选中那个会话（和卡片的前三名同一种行）。
   info 是服务给的真数据（名字、有几行）；数和细条用 landed 之前是 0，放进去以后滚上来、涨上去。没有回复时在栏里居中写「今天还没有回复」（同右栏「尚无记忆」）。 */
export function TodayRank({
  info,
  landed,
  handle,
  empty,
}: {
  info: TodaySummary;
  landed: boolean;
  handle: WidgetHandle;
  /** 还没有数据（加载中、读取失败）：栏里什么都不写 */
  empty?: boolean;
}) {
  const rows = empty
    ? []
    : info.conversations.filter((c) => c.replies > 0).sort((a, b) => b.replies - a.replies);
  const max = rows[0]?.replies ?? 1;
  return (
    <Col side="right" aria-label="各会话今天的回复">
      <ColHead>
        <Title level="sec" count={rows.length ? `${rows.length} 个` : undefined}>
          各会话今天的回复
        </Title>
      </ColHead>
      <ColScroll className="tf-rank-scroll" style={{ '--ll-scroll-pt': '0px' } as CSSProperties}>
        {rows.length ? (
          <RowList className="tf-rank-list">
            {rows.map((c) => {
              const name = c.title || db.conv(c.id)?.title || '会话';
              const n = landed ? c.replies : 0;
              return (
                <RowButton
                  key={c.id}
                  lines={1}
                  className="tf-rank"
                  aria-label={`${name}，今天 ${c.replies} 次回复，打开会话`}
                  onClick={() => handle.openFull('sessions', { convId: c.id })}
                  lead={
                    <Avatar
                      size={22}
                      name={name}
                      mark={db.conv(c.id)?.kind === 'cli' ? '>_' : undefined}
                      color={colorOf(c.id)}
                      aria-hidden="true"
                    />
                  }
                  title={name}
                  side={
                    <>
                      <span className="tf-rank-n">
                        <Roll value={n} />
                      </span>
                      <Chevron className="tf-go" edge="end" />
                    </>
                  }
                >
                  <Meter size="xs" className="ll-row-bar" value={n / max} label={name} />
                </RowButton>
              );
            })}
          </RowList>
        ) : (
          !empty && <Empty title="今天还没有回复" />
        )}
      </ColScroll>
    </Col>
  );
}
