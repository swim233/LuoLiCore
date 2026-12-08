import { Empty, Meter, Roll, Stat } from '@luoli/ui/controls';
import { db } from '../../model/db';
import { IconToday } from '../../components/icons';
import { Pane } from '@luoli/ui/scroll';
import { TodayCard } from './TodayCard';
import { useToday } from './useToday';
import type { ViewProps, WidgetDef } from '../types';

function Notice({ phase }: { phase: 'loading' | 'down' }) {
  return (
    <Pane>
      <div className="today ll-pane-sc">
        {phase === 'down' ? (
          <Empty title="与核心服务的连接中断">自动重连中</Empty>
        ) : (
          <Empty title="加载中…" />
        )}
      </div>
    </Pane>
  );
}

/* 全屏：五项数字加各会话今天的回复；数据见 useToday.ts */
function TodayView({ handle }: ViewProps) {
  const { phase, t } = useToday(handle);
  if (phase === 'down') return <Notice phase="down" />;
  if (!db.today && phase === 'loading') return <Notice phase="loading" />;
  const s = {
    replies: t.replies,
    failed: t.failedReplies,
    input: t.inputTokens,
    cache: t.cacheReadTokens,
    output: t.outputTokens,
  };
  const hit = s.input ? s.cache / s.input : 0;
  const failRate = s.replies + s.failed ? s.failed / (s.replies + s.failed) : 0;
  const rows = [...t.conversations].sort((a, b) => b.replies - a.replies).slice(0, 12);
  const max = rows.length ? rows[0].replies : 1;
  return (
    <Pane>
      <div className="today is-full ll-pane-sc">
        <div className="today-grid">
          <Stat label="今天的回复" value={<Roll value={s.replies} />} />
          <Stat label="输入 token" value={<Roll value={s.input} />} />
          <Stat label="输出 token" value={<Roll value={s.output} />} />
          <Stat
            label="缓存命中率"
            value={<Roll value={hit * 100} fmt={(v) => v.toFixed(1) + '%'} />}
          >
            <Meter value={hit} label="缓存命中率" />
          </Stat>
          <Stat label="失败" value={<Roll value={s.failed} />}>
            <Meter value={failRate} tone="danger" label="失败率" />
          </Stat>
        </div>
        <div className="stat">
          <div className="ll-stat-line">
            <b>各会话今天的回复</b>
          </div>
          <div className="per-conv">
            {!rows.length && <Empty flat>今天还没有回复</Empty>}
            {rows.map((c) => {
              const title = c.title || db.conv(c.id)?.title || '会话';
              return (
                <div className="per-row" key={c.id}>
                  <span>{title}</span>
                  <Meter value={c.replies / max} label={title} />
                  <span>
                    <Roll value={c.replies} />
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </Pane>
  );
}
export const TODAY_DEF: WidgetDef = {
  id: 'today',
  name: '今日概况',
  icon: IconToday,
  lit: { hue: '#5eead4', x: '98%', y: '-6%', period: '13s', delay: '-7s' },
  refreshOn: ['today:update', 'data:reset', 'link'],
  Card: TodayCard,
  View: TodayView,
};
