import { Avatar, Count, RowButton, RowList, Title } from '@luoli/ui/controls';
import { colorOf } from '@luoli/ui/chat';
import { Col, ColHead, ColScroll } from '@luoli/ui/layout';
import type { CSSProperties } from 'react';
import { db } from '../../model/db';
import type { TaskRow } from '../../model/types';
import { convTitleOf } from './where';
import type { ConvCount } from './tasks-rules';

/* 「任务」全屏的左栏：按会话筛。第一行「全部」和进行中的任务总数，下面是有进行中任务的会话：头像（22，标题的第一个字，命令行会话是 >_）、标题、个数，
   顺序照会话列表。选中的一行是强调色 15% 的实底；点一行就筛（再点「全部」回来）。 */
export function TaskLeft({
  rows,
  total,
  titles,
  selected,
  onPick,
  idle,
}: {
  rows: ConvCount[];
  total: number;
  /** 会话的名字来自任务带的会话（会话列表里找不到时用） */
  titles: Map<string, TaskRow['conversation']>;
  selected: string | null;
  onPick: (conv: string | null) => void;
  /** 任务还没取到：栏头以外什么也不写 */
  idle?: boolean;
}) {
  return (
    <Col side="left" aria-label="会话">
      <ColHead>
        <Title level="sec">会话</Title>
      </ColHead>
      <ColScroll style={{ '--ll-scroll-pt': '0px' } as CSSProperties}>
        {!idle && (
          <RowList role="group" aria-label="按会话筛">
            <RowButton
              lines={1}
              selected={selected === null}
              onClick={() => onPick(null)}
              title="全部"
              side={<Count>{total}</Count>}
            />
            {rows.map((r) => {
              const c = titles.get(r.id);
              const title = c ? convTitleOf(c) : '会话';
              return (
                <RowButton
                  key={r.id}
                  lines={1}
                  selected={selected === r.id}
                  onClick={() => onPick(r.id)}
                  lead={
                    <Avatar
                      size={22}
                      name={title}
                      mark={db.conv(r.id)?.kind === 'cli' ? '>_' : undefined}
                      color={colorOf(r.id)}
                      aria-hidden="true"
                    />
                  }
                  title={title}
                  side={<Count>{r.count}</Count>}
                />
              );
            })}
          </RowList>
        )}
      </ColScroll>
    </Col>
  );
}
