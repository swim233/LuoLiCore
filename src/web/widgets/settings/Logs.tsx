import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import {
  Button,
  Chevron,
  Empty,
  formatDay,
  Notice,
  Seg,
  Switch,
  Tag,
  Title,
} from '@luoli/ui/controls';
import { Input, Select } from '@luoli/ui/forms';
import { IconX } from '@luoli/ui/icons';
import { ColHead } from '@luoli/ui/layout';
import { VirtualLog } from '@luoli/ui/scroll';
import type { LogItem, ScrollState } from '@luoli/ui/scroll';
import { JumpDown, jumpToBottom } from '../../components/JumpDown';
import { jumpShown } from '../../components/jump-rules';
import { ReadFailed } from '../../components/ReadFailed';
import { db } from '../../model/db';
import { useLinkPhase } from '../../model/link';
import {
  buildRows,
  clockText,
  dayOptions,
  isFiltered,
  levelName,
  parseLine,
  summaryOf,
} from '../../model/log-rules';
import type { LogEntry, LogFilters, LogRow } from '../../model/log-rules';
import {
  clearReplyLogs,
  loadOlderLogs,
  pollLogs,
  reloadLogs,
  setLogFilters,
  toggleLogGroup,
  useLogs,
} from '../../model/logs';
import { useBusRev } from '../../model/rev';
import { pickDetail, useSel } from '../../model/settings-nav';
import type { LogLine, LogsSearchMax } from '../../../server/types';
import { convNameOf } from '../../model/conv-kind';

/* 「日志」分组的主栏：栏头里是标题和筛选，下面是日志列表（库的长列表，从栏头下面滚过去），最新的在最下面。
   数据在 model/logs.ts，一行写成什么样、怎么合并在 model/log-rules.ts，样式在 styles/logs.css。
   开着这一页、标签页在前台时每 2 秒取一次新的；停在最底下时跟着走，往上翻着时不动，右下角写「N 条新日志」。 */

const POLL_MS = 2000;
const SEARCH_WAIT_MS = 300;
/* 搜索框最多输入几个字：和接口收的上限是同一个数（超过的接口回 400，整页读取失败） */
const SEARCH_MAX: LogsSearchMax = 200;

const parsed = new WeakMap<LogLine, LogEntry>();
const entryOf = (l: LogLine) => {
  let e = parsed.get(l);
  if (!e) parsed.set(l, (e = parseLine(l)));
  return e;
};

const convName = (id: string) => {
  const c = db.conv(id);
  return c ? convNameOf(c.title, c.kind) : id;
};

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
      className="lg-search"
      size="md"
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
        // 有字时 Esc 先清空，不往外传（右栏、全屏不动）
        if (e.key !== 'Escape' || !text) return;
        e.preventDefault();
        e.stopPropagation();
        setText('');
        send('');
      }}
    />
  );
}

function Filters({ f, replyId, first }: { f: LogFilters; replyId: string | null; first?: string }) {
  useBusRev(['conv:add', 'conv:update', 'conv:remove', 'data:reset']);
  const convs = [
    { value: 'all', label: '全部会话' },
    ...db.conversations.map((c) => ({ value: c.id, label: convNameOf(c.title, c.kind) })),
  ];
  const days = [{ value: 'latest', label: '最新' }, ...dayOptions(first, Date.now())];
  return (
    <div className="lg-filters" role="group" aria-label="筛选日志">
      {replyId !== null && (
        <Tag tone="accent" size="md" className="lg-only">
          仅此次回复
          <button type="button" aria-label="去掉「仅此次回复」" onClick={clearReplyLogs}>
            <IconX />
          </button>
        </Tag>
      )}
      <Seg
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
        className="lg-conv"
        size="md"
        aria-label="会话"
        options={convs}
        value={f.conversationId || 'all'}
        onValueChange={(v) => setLogFilters({ conversationId: !v || v === 'all' ? '' : v })}
      />
      <Select
        className="lg-date"
        size="md"
        aria-label="日期"
        options={days}
        value={f.date || 'latest'}
        onValueChange={(v) => setLogFilters({ date: !v || v === 'latest' ? '' : v })}
      />
      <SearchBox value={f.q} />
      <Switch
        checked={replyId !== null || f.routine}
        aria-disabled={replyId !== null}
        label="显示常规事件"
        title="白名单外的 Telegram 消息、面板的请求、外部服务的请求和监听的执行。失败的始终显示。"
        onChange={(routine) => setLogFilters({ routine })}
      />
    </div>
  );
}

/* ---------- 一行 ---------- */

/** 时间、级别、事件名、会话几列，后面是错误原因和关键字段 */
function Cells({
  e,
  extra,
}: {
  e: LogEntry;
  /** 合并行的次数和结束时间，排在错误原因前面 */
  extra?: ReactNode;
}) {
  if (!e.fields) return <span className="lg-raw">{e.line}</span>;
  const rest = summaryOf(e);
  const reason = e.reason && <span className="lg-reason">{e.reason}</span>;
  return (
    <>
      <span className="lg-time">{e.time === undefined ? '' : clockText(e.time)}</span>
      <span className="lg-level">{e.level >= 40 ? levelName(e.level) : ''}</span>
      <span className="lg-event">{e.event}</span>
      <span className="lg-convname">{e.conversationId ? convName(e.conversationId) : ''}</span>
      <span className="lg-text">
        {extra}
        {reason}
        {rest.map((x, i) => (
          <span key={i}>{x}</span>
        ))}
      </span>
    </>
  );
}

function LineRow({ e, member }: { e: LogEntry; member: boolean }) {
  const sel = useSel();
  const picked = sel?.t === 'log' && sel.at === e.at;
  return (
    <button
      type="button"
      className="lg-row"
      data-level={e.level}
      data-member={member ? '' : undefined}
      data-picked={picked ? '' : undefined}
      aria-pressed={picked}
      data-pick={`log:${e.at}`}
      onClick={() => pickDetail({ t: 'log', at: e.at, line: e.line })}
    >
      <Cells e={e} />
    </button>
  );
}

function GroupRow({ row, onToggle }: { row: LogRow & { kind: 'group' }; onToggle: () => void }) {
  const first = row.entries[0]!;
  const last = row.entries[row.entries.length - 1]!;
  return (
    <button
      type="button"
      className="lg-row"
      data-level={first.level}
      data-group=""
      aria-expanded={row.open}
      onClick={() => {
        onToggle();
        toggleLogGroup(row.entries, row.open);
      }}
    >
      <Chevron />
      <Cells
        e={first}
        extra={
          <span className="lg-count">
            ×{row.entries.length}
            {last.time === undefined ? '' : ` 至 ${clockText(last.time)}`}
          </span>
        }
      />
    </button>
  );
}

/* ---------- 列表 ---------- */

/** 长列表外面的滚动区，给「到底部」的钮用 */
const scrollerOf = (wrap: HTMLElement | null) => wrap?.querySelector<HTMLElement>('.ll-vlog');

function LogList() {
  const s = useLogs();
  useBusRev(['conv:add', 'conv:update', 'data:reset']);
  const wrap = useRef<HTMLDivElement>(null);
  const anchors = useRef(new Set<number>());
  const built = useMemo(() => {
    const out = buildRows(s.lines.map(entryOf), {
      complete: s.before === null,
      replyOnly: s.replyId !== null,
      anchors: anchors.current,
      expanded: s.expanded,
    });
    anchors.current = out.anchors;
    return out.rows;
  }, [s.lines, s.before, s.replyId, s.expanded]);

  /* 新来的条数：停在最底下时来的算看过；seen 是看过的最后一行的位置 */
  const lastAt = s.lines[s.lines.length - 1]?.at ?? -1;
  const follow = useRef(true);
  const seen = useRef({ shown: s.shown, last: lastAt, at: lastAt });
  if (seen.current.shown !== s.shown) {
    seen.current = { shown: s.shown, last: lastAt, at: lastAt };
    follow.current = true;
  } else if (seen.current.last !== lastAt) {
    if (follow.current) seen.current.at = lastAt;
    seen.current.last = lastAt;
  }
  const fresh = s.lines.filter((l) => l.at > seen.current.at).length;
  const [far, setFar] = useState(false);
  const [, setSeenRev] = useState(0);
  const onScrollState = (st: ScrollState) => {
    follow.current = st.atBottom;
    if (st.atBottom && seen.current.at !== lastAt) {
      seen.current.at = lastAt;
      setSeenRev((n) => n + 1);
    }
    const f = jumpShown(st.fromBottom, st.viewH);
    if (f !== far) setFar(f);
    // 不满一屏时也算快到顶：接着取，直到满一屏或到头
    if (st.nearTop) void loadOlderLogs();
  };
  /* 展开、收起合并行时长列表不再贴底：停在底部时展开，点的那一行不该被推上去 */
  const [unstick, setUnstick] = useState(0);
  const onToggle = () => {
    follow.current = false;
    setUnstick((n) => n + 1);
  };
  const toLatest = () => {
    const el = scrollerOf(wrap.current);
    if (el) jumpToBottom(el);
  };

  const note = (title: string, action?: ReactNode) => (
    <div className="lg-note">
      <Empty title={title} action={action} />
    </div>
  );
  const backToLatest = (
    <Button size="sm" onClick={() => setLogFilters({ date: '' })}>
      回到最新
    </Button>
  );
  const phase = useLinkPhase();
  if (s.load === 'loading') return note('加载中…');
  if (s.load === 'error') {
    if (phase === 'down') return <ReadFailed title="日志读取失败" />;
    return note(
      '日志读取失败',
      <Button size="sm" onClick={() => void reloadLogs()}>
        重试
      </Button>,
    );
  }
  if (!s.lines.length && s.before === null) {
    return note(
      isFiltered(s.filters, s.replyId) ? '无符合条件的日志' : '尚无日志',
      s.filters.date ? backToLatest : undefined,
    );
  }

  // 最前面一条高 0、键跟着「最早取到哪」换：往前取了更早的，长列表靠它知道顶上变了、把画面留在原处
  const items: LogItem[] = [{ key: `top:${s.before}`, est: 0, node: null }];
  for (const row of built) {
    if (row.kind === 'end') {
      items.push({ key: row.key, est: 28, node: <p className="lg-mark">已到最早的日志</p> });
    } else if (row.kind === 'day') {
      items.push({
        key: row.key,
        est: 28,
        node: (
          <p className="lg-mark" data-day="">
            {formatDay(row.time)}
          </p>
        ),
      });
    } else if (row.kind === 'line') {
      items.push({
        key: row.key,
        est: 28,
        node: <LineRow e={row.entry} member={row.member} />,
      });
    } else {
      items.push({
        key: row.key,
        est: 28,
        node: <GroupRow row={row} onToggle={onToggle} />,
      });
    }
  }
  if (s.filters.date) {
    items.push({
      key: 'after',
      est: 40,
      node: (
        <p className="lg-mark">
          之后的日志未显示
          {backToLatest}
        </p>
      ),
    });
  }
  return (
    <div className="lg-wrap" ref={wrap}>
      <VirtualLog
        className="lg-sc"
        underHead
        label="日志"
        items={items}
        resetKey={String(s.shown)}
        gap={0}
        unstickKey={unstick}
        onScrollState={onScrollState}
        topNotice={
          s.older === 'loading' ? (
            <Notice role="status" className="lg-pill">
              加载中…
            </Notice>
          ) : s.older === 'error' ? (
            <Notice tone="danger" className="lg-pill">
              更早的日志读取失败
              <Button size="xs" onClick={() => void loadOlderLogs(true)}>
                重试
              </Button>
            </Notice>
          ) : null
        }
      />
      {fresh > 0 ? (
        <Button variant="glass" size="md" className="lg-new" onClick={toLatest}>
          {fresh} 条新日志
        </Button>
      ) : (
        <JumpDown shown={far} onClick={toLatest} />
      )}
    </div>
  );
}

/* 筛选行也在栏头里，列表从整个栏头下面滚过去。栏头多高跟着筛选行折几行走，量出来给样式用（logs.css） */
function measureHead(title: HTMLDivElement | null) {
  const head = title?.parentElement;
  const col = head?.parentElement;
  if (!head || !col) return;
  const set = () => col.style.setProperty('--lg-head-h', `${head.offsetHeight}px`);
  set();
  const ro = new ResizeObserver(set);
  ro.observe(head);
  return () => ro.disconnect();
}

export function LogsMain() {
  const s = useLogs();
  const phase = useLinkPhase();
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
    <>
      <ColHead className="lg-head">
        <div className="lg-title" ref={measureHead}>
          <Title level="page">日志</Title>
        </div>
        <Filters f={s.filters} replyId={s.replyId} first={s.first} />
      </ColHead>
      <LogList />
    </>
  );
}
