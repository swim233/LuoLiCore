import { useLayoutEffect, useRef } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { Empty, RowButton, Tag } from '@luoli/ui/controls';
import { Sentence } from './Sentence';
import { originalLabels } from './rows';
import type { Row } from './rows';
import { select } from './store';

/* 中间的列表：一千多行，只画看得见的那些 */

export function List({
  rows,
  areas,
  selected,
  unsaved,
  view,
  focus,
  detail,
}: {
  rows: Row[];
  /** 范围的 id 到名字 */
  areas: Map<string, string>;
  selected: string | null;
  /** 有草稿的行 */
  unsaved: ReadonlySet<string>;
  /** 筛选条件，变了回到顶上 */
  view: string;
  /** 「查看」时要滚到的行 */
  focus: string | null;
  /** 下面那一块开着，列表变矮了 */
  detail: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  const virtual = useVirtualizer({
    count: rows.length,
    getScrollElement: () => box.current,
    getItemKey: (i) => rows[i]!.key,
    estimateSize: () => 50,
    gap: 2,
    overscan: 8,
  });
  useLayoutEffect(() => {
    const at = focus === null ? -1 : rows.findIndex((r) => r.key === focus);
    if (at >= 0) virtual.scrollToIndex(at, { align: 'center' });
    else if (box.current) box.current.scrollTop = 0;
    // 只在换了筛选条件时挪：保存后行有增减不挪
  }, [view]);
  // 下面那一块刚出来时，刚点的那一行可能被它挤出去了
  useLayoutEffect(() => {
    const list = box.current;
    const row = list?.querySelector('.cp-row[aria-current="true"]');
    if (!detail || !list || !row) return;
    const out = row.getBoundingClientRect().bottom - list.getBoundingClientRect().bottom;
    if (out > 0) list.scrollTop += out;
  }, [detail]);
  return (
    <div ref={box} className="cp-list ll-scrollbar">
      {rows.length === 0 ? (
        <Empty>没有匹配的文字</Empty>
      ) : (
        <div className="cp-list-body" role="list" style={{ height: virtual.getTotalSize() }}>
          {virtual.getVirtualItems().map((item) => {
            const row = rows[item.index]!;
            return (
              <div
                key={item.key}
                role="listitem"
                data-index={item.index}
                ref={virtual.measureElement}
                className="cp-item"
                style={{ transform: `translateY(${item.start}px)` }}
              >
                <RowButton
                  className="cp-row"
                  wrap
                  selected={row.key === selected}
                  onClick={() => select(row.key)}
                  title={
                    <span className="cp-clamp">
                      {row.parts.length > 0 ? (
                        <Sentence parts={row.parts} labels={row.labels} />
                      ) : (
                        <del className="cp-emptied">
                          <Sentence parts={row.original} labels={originalLabels(row)} />
                        </del>
                      )}
                    </span>
                  }
                  sub={
                    <span className="cp-meta">
                      <span className="cp-area">{areas.get(row.area) ?? row.area}</span>
                      {row.change && <Tag tone="accent">已修改</Tag>}
                      {unsaved.has(row.key) && <Tag tone="accent">未保存</Tag>}
                      {row.entry?.locked !== undefined && <Tag>不可修改</Tag>}
                    </span>
                  }
                />
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
