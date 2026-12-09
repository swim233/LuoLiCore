import { useEffect, useLayoutEffect, useRef } from 'react';
import type { CSSProperties } from 'react';
import { Empty, Meter, Roll, Row, Tag, Title } from '@luoli/ui/controls';
import { nf } from '@luoli/ui/util';
import { ReadFailed } from '../../components/ReadFailed';
import { db } from '../../model/db';
import { loadViewOf } from '../../model/link';
import type { CardProps } from '../types';
import { clampHour, normalizeHours, nowTag } from './chart';
import { abbrCount, cacheRatio, heroScale } from './format';
import { HourChart } from './HourChart';
import { useToday } from './useToday';

/* 「今日概况」在桌面上的卡片（第三列、下面两行）：从上到下是
   - 很大的渐变数字（今天的回复数，从 0 滚上来；5 位起按位数缩小）加「次回复」；
   - 每小时的回复画成面积曲线（抹平、只画到现在），右上角一个小标签「现在 19 点 · 1」（今天没有回复时没有）；
   - 四个读数：输入、输出、缓存命中、失败（token 数缩写，悬停看全；失败不是 0 时用出错色），第一个的左边和最后一个的右边在 20 的线上，中间等距；
   - 各会话今天的回复前三名：名字、数、下面一道按比例的细条（最多的是满的）；没有回复时这一块不出。
   数据见 useToday.ts，样式在 styles/card-today.css。 */
/* 放不下时从最后一名起整行藏掉（至少留一行），不出滚动条、不留半截 */
function fitRank(card: HTMLElement) {
  const rows = [...(card.querySelector('.dk-td-rows')?.children ?? [])] as HTMLElement[];
  for (const r of rows) r.removeAttribute('data-clip');
  let n = rows.length;
  while (n > 1 && card.scrollHeight > card.clientHeight + 0.5)
    rows[--n].setAttribute('data-clip', '');
}

export function TodayCard({ handle }: CardProps) {
  const { phase, t, nowHour } = useToday(handle);
  const card = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (card.current) fitRank(card.current);
  });
  useEffect(() => {
    const el = card.current;
    if (!el) return;
    const ro = new ResizeObserver(() => fitRank(el));
    ro.observe(el);
    return () => ro.disconnect();
  });
  /* 取到过以后连不上：内容留着、不写连接中断（顶栏说过了）；从来没取到过：读取失败加「重试」 */
  const view = loadViewOf(phase, !!db.today);
  if (view !== 'data')
    return (
      <div className="dk-note">
        {view === 'failed' ? (
          <ReadFailed flat title="今日概况读取失败" />
        ) : (
          <Empty flat title="加载中…" />
        )}
      </div>
    );
  const hours = normalizeHours(t.hours ?? []);
  const now = clampHour(nowHour);
  const hit = cacheRatio(t.cacheReadTokens, t.inputTokens);
  const rank = t.conversations
    .filter((c) => c.replies > 0)
    .sort((a, b) => b.replies - a.replies)
    .slice(0, 3);
  const max = rank[0]?.replies ?? 1;
  const tag = nowTag(hours, now);
  return (
    <div className="dk-td" ref={card}>
      <div className="dk-big" style={{ '--dk-big-k': heroScale(t.replies) } as CSSProperties}>
        <Roll className="dk-big-n" value={t.replies} />
        <span className="dk-big-unit">次回复</span>
      </div>
      <div className="dk-td-curve">
        <HourChart hours={hours} now={now} />
        {tag && (
          <Tag className="dk-td-tag" hue="var(--ll-lit-hue)">
            {tag}
          </Tag>
        )}
      </div>
      <dl className="dk-td-read">
        <div title={nf(t.inputTokens)}>
          <dt>输入</dt>
          <dd>
            <Roll value={t.inputTokens} fmt={abbrCount} />
          </dd>
        </div>
        <div title={nf(t.outputTokens)}>
          <dt>输出</dt>
          <dd>
            <Roll value={t.outputTokens} fmt={abbrCount} />
          </dd>
        </div>
        <div>
          <dt>缓存命中</dt>
          <dd>
            <Roll value={hit * 100} fmt={(v) => v.toFixed(1) + '%'} />
          </dd>
        </div>
        <div>
          <dt>失败</dt>
          <dd data-bad={t.failedReplies > 0 ? '' : undefined}>
            <Roll value={t.failedReplies} />
          </dd>
        </div>
      </dl>
      {rank.length > 0 && (
        <div className="dk-td-rank">
          <Title level="sec">各会话今天的回复</Title>
          <div className="dk-td-rows">
            {rank.map((c) => {
              const name = c.title || db.conv(c.id)?.title || '会话';
              return (
                <Row key={c.id} lines={1} title={name} side={<span>{c.replies}</span>}>
                  <Meter size="xs" className="ll-row-bar" value={c.replies / max} label={name} />
                </Row>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
