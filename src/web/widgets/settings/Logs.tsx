import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Button, Empty, Seg, Switch, Tag } from '@luoli/ui/controls';
import { Input, Select } from '@luoli/ui/forms';
import { IconX } from '@luoli/ui/icons';
import type { LogsSearchMax } from '../../../server/types';
import { ReadFailed } from '../../components/ReadFailed';
import { convNameOf } from '../../model/conv-kind';
import { db } from '../../model/db';
import { useLinkPhase } from '../../model/link';
import { dayOptions, isFiltered } from '../../model/log-rules';
import type { LogFilters } from '../../model/log-rules';
import { clearReplyLogs, pollLogs, reloadLogs, setLogFilters, useLogs } from '../../model/logs';
import { useBusRev } from '../../model/rev';
import { passFocus } from './focus';
import { LogList } from './LogList';
import type { LogView } from './LogList';

/* 「日志」这一页：标题、筛选、列名浮在上面，下面的列表从它们后面滚过去（LogList.tsx）。
   数据在 model/logs.ts，一行写成什么样、怎么合并在 model/log-rules.ts，样式在 styles/logs.css。
   开着这一页、标签页在前台时每 2 秒取一次新的 */

const POLL_MS = 2000;
const SEARCH_WAIT_MS = 300;
/* 搜索框最多输入几个字：和接口收的上限是同一个数（超过的接口回 400，整页读取失败） */
const SEARCH_MAX: LogsSearchMax = 200;

/* ---------- 筛选 ---------- */

function SearchBox({ value }: { value: string }) {
  const [text, setText] = useState(value);
  const [composing, setComposing] = useState(false);
  // 筛选被别处改了（只看这次回复清掉、恢复）时跟着换
  const sent = useRef(value);
  if (sent.current !== value) {
    sent.current = value;
    setText(value);
  }
  const send = (q: string) => {
    sent.current = q;
    setLogFilters({ q });
  };
  useEffect(() => {
    if (composing || text === sent.current) return;
    const t = setTimeout(() => send(text), SEARCH_WAIT_MS);
    return () => clearTimeout(t);
  }, [text, composing]);
  return (
    <Input
      className="log-search"
      aria-label="搜索日志"
      placeholder="搜索事件、错误原因或 id"
      spellCheck={false}
      autoComplete="off"
      clearable
      maxLength={SEARCH_MAX}
      value={text}
      onValueChange={setText}
      onCompositionStart={() => setComposing(true)}
      onCompositionEnd={() => setComposing(false)}
      onKeyDown={(e) => {
        // 有字时 Esc 先清空，不往外传
        if (e.key !== 'Escape' || !text) return;
        e.preventDefault();
        e.stopPropagation();
        setText('');
        send('');
      }}
    />
  );
}

/** 点了就没了的几颗钮，焦点交给筛选里对应的那一样 */
function passToFilter(from: Element, which: string) {
  const page = from.closest('.log');
  passFocus(from, () => page?.querySelector<HTMLElement>(`.log-filters ${which}`));
}

function Filters({ f, replyId, first }: { f: LogFilters; replyId: string | null; first?: string }) {
  useBusRev(['conv:add', 'conv:update', 'conv:remove', 'data:reset']);
  const convs = [
    { value: 'all', label: '全部会话' },
    ...db.conversations.map((c) => ({ value: c.id, label: convNameOf(c.title, c.kind) })),
  ];
  const days = [{ value: 'latest', label: '最新' }, ...dayOptions(first, Date.now())];
  return (
    <div className="log-filters" role="group" aria-label="筛选日志">
      <Seg
        className="set-seg ll-face"
        label="级别"
        value={f.level}
        items={[
          ['all', '全部'],
          ['warn', '警告和错误'],
          ['error', '仅错误'],
        ]}
        onPick={(level) => setLogFilters({ level })}
      />
      <Select
        className="log-pick-conv"
        aria-label="会话"
        options={convs}
        value={f.conversationId || 'all'}
        onValueChange={(v) => setLogFilters({ conversationId: !v || v === 'all' ? '' : v })}
      />
      <Select
        className="log-pick-day"
        aria-label="日期"
        options={days}
        value={f.date || 'latest'}
        onValueChange={(v) => setLogFilters({ date: !v || v === 'latest' ? '' : v })}
      />
      <SearchBox value={f.q} />
      <Switch
        className="log-routine"
        checked={replyId !== null || f.routine}
        aria-disabled={replyId !== null}
        label="显示常规事件"
        title="白名单外的 Telegram 消息、面板的请求、外部服务的请求和监听的执行。失败的始终显示。"
        onChange={(routine) => setLogFilters({ routine })}
      />
    </div>
  );
}

const OnlyReply = () => (
  <Tag tone="accent" size="md" className="log-only">
    仅此次回复
    <button
      type="button"
      aria-label="去掉「仅此次回复」"
      onClick={(e) => {
        passToFilter(e.currentTarget, '[aria-pressed="true"]');
        clearReplyLogs();
      }}
    >
      <IconX />
    </button>
  </Tag>
);

const backToLatest = (from: Element) => {
  passToFilter(from, '.log-pick-day');
  setLogFilters({ date: '' });
};

/* ---------- 这一页 ---------- */

/** 没有列表可看时写的一句 */
function useNote(): ReactNode {
  const s = useLogs();
  const phase = useLinkPhase();
  if (s.load === 'loading') return <Empty flat title="加载中…" />;
  if (s.load === 'error') {
    return phase === 'down' ? (
      <ReadFailed flat title="日志读取失败" />
    ) : (
      <Empty
        flat
        title="日志读取失败"
        action={
          <Button
            size="sm"
            onClick={(e) => {
              passFocus(e.currentTarget, () => null);
              void reloadLogs();
            }}
          >
            重试
          </Button>
        }
      />
    );
  }
  if (s.lines.length || s.before !== null) return null;
  return (
    <Empty
      flat
      title={isFiltered(s.filters, s.replyId) ? '无符合条件的日志' : '尚无日志'}
      action={
        s.filters.date ? (
          <Button size="sm" onClick={(e) => backToLatest(e.currentTarget)}>
            回到最新
          </Button>
        ) : undefined
      }
    />
  );
}

/* 上面浮着的有多高量出来给样式和长列表用。量在它的 ref 里：提交时先于长列表第一次定位 */
function measureTop(top: HTMLDivElement | null) {
  const page = top?.parentElement;
  if (!top || !page) return;
  const set = () => page.style.setProperty('--log-top-h', `${top.offsetHeight}px`);
  set();
  const ro = new ResizeObserver(set);
  ro.observe(top);
  return () => ro.disconnect();
}

export function LogsMain() {
  const s = useLogs();
  const phase = useLinkPhase();
  const note = useNote();
  const [view, setView] = useState<LogView>({ scrolled: false, day: '' });
  /** 日期淡掉时字还在 */
  const day = useRef('');
  if (view.day) day.current = view.day;
  useEffect(() => {
    void reloadLogs();
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') void pollLogs();
    }, POLL_MS);
    return () => clearInterval(t);
  }, []);
  // 读取失败停着的页面，连上以后自己再取
  useEffect(() => {
    if (phase === 'ready' && s.load === 'error') void reloadLogs();
  }, [phase]);
  return (
    <div
      className="log"
      data-scrolled={view.scrolled && !note ? '' : undefined}
      data-none={note ? '' : undefined}
    >
      <div className="log-top" ref={measureTop}>
        <Filters f={s.filters} replyId={s.replyId} first={s.first} />
        {s.replyId !== null && <OnlyReply />}
        <div className="log-cols">
          <span className="log-time">时间</span>
          <span className="log-level">级别</span>
          <span className="log-event">事件</span>
          <span className="log-conv">会话</span>
          <span className="log-text">内容</span>
          <span className="log-now" data-on={view.day ? '' : undefined}>
            {day.current}
          </span>
        </div>
      </div>
      {note ? (
        <div className="set-in">
          <div className="set-none">{note}</div>
        </div>
      ) : (
        <LogList
          onView={setView}
          after={
            s.filters.date ? (
              <p className="log-mark log-after">
                之后的日志未显示
                <button
                  type="button"
                  className="log-link"
                  onClick={(e) => backToLatest(e.currentTarget)}
                >
                  回到最新
                </button>
              </p>
            ) : undefined
          }
        />
      )}
    </div>
  );
}
