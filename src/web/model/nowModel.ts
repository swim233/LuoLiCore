import type { ToolSkipped } from '../../server/types';
import { uid } from '@luoli/ui/util';
import { bus } from './bus';
import { db } from './db';
import { eventOf, liveTaskLine } from './events';
import {
  argsLine,
  authorOf,
  isFile,
  isReasoning,
  isTool,
  textOf,
  toolFields,
  toolName,
  nowOutput,
  toolOutput,
} from './parts';
import { quoteMetaOf } from './quote';
import type { QuoteMeta } from './quote';
import { cachedRecentMessages, fetchRecentMessages, recentMessages } from './sync';
import { status } from './status';
import type { EndKind } from './status';
import type { ImageInfo, MsgRow } from './types';

/* 「此刻」的数据：每个进行中的回复一份终端日志。只列正在回复的会话加上最近结束的一个。
   行由总线事件拼出来：服务推来的实时事件经 live-feed.ts 变成 reply:*、tool:* 事件（开发模式的模拟服务也一样），
   所以这里只认一种事件，时间（思考了几秒、工具用了多久）都来自事件的时间，没有兜底值。
   一个会话开头的几行是它最近的几条消息，向服务取（sync.ts 的 recentMessages），取到了排在最前面。
   「此刻」只列进行中的会话加最近结束的一个，别的被拿掉的会话（finish）的行不丢，收进 retained：同一个会话再回复时接着原来的行往下写 */
type LineKind = 'user' | 'luoli' | 'tool' | 'status' | 'think' | 'stats';
export interface Line {
  id: string;
  kind: LineKind;
  at: number;
  name?: string;
  uid?: string | null;
  text?: string;
  /** user：消息里的图；tool：工具结果里的图（服务给的地址与宽高） */
  images?: ImageInfo[];
  /** user：转发自哪里、回复了哪一条（显示时才算成名字后面的标记，助手改名后跟着变） */
  quote?: QuoteMeta;
  streaming?: boolean;
  lingerUntil?: number;
  /** luoli：回复正常完成时这是它的最后一行（reply:end）。中止、出错没有。逐字放完最后一个字时据此放星尘 */
  completed?: boolean;
  /** luoli、think、tool：这一行是哪一次回复的 */
  replyId?: string;
  /** luoli、think、tool：这一行是回复里的第几段（服务事件里的 part，每次回复从 0 数起）。重新生成时按它去掉作废的行 */
  part?: number;
  /** tool：显示的名字（服务给的显示名，没有时是工具名，ADR-0019），和参数的前一截 */
  toolName?: string;
  /** tool：工具名（代码里的名字，如 fetch）：「此刻」右栏的工具调用写它 */
  rawName?: string;
  label?: string;
  /** tool：参数。实时的是服务给的 JSON 字符串（可能被截断），历史消息里的是原值 */
  input?: unknown;
  /** tool 成功结束后：结果的文字，原来的总长度，是不是只有开头 */
  output?: { text: string; chars: number; truncated: boolean };
  /** think、tool：这次页面开着期间由事件来的行（含刷新、重连时按现场补发的）。默认展开；历史消息变成的行没有，默认收起 */
  live?: boolean;
  done?: boolean;
  ok?: boolean;
  /** tool：耗时；think 的秒数在 sec */
  ms?: number;
  /** tool：没有执行、也不算出错（显示时在 label 后面接上原因，见 parts.ts） */
  skipped?: ToolSkipped;
  /** tool 出错时：错误的一句话 */
  error?: string;
  sec?: number;
  aborted?: boolean;
  err?: boolean;
  /** status：重试、换模型来源，橙色的提示 */
  retry?: boolean;
  /** status：任务触发了这次回复（「任务触发 · 做什么」，监听任务是「监听触发 · …」「监听失败 · …」） */
  task?: boolean;
  /** 悬停时的说明（stats：这次回复没有发出时的原因） */
  title?: string;
  /** think、tool：用户点过以后是不是展开着；没点过是 undefined（按 live） */
  open?: boolean;
  /** think、tool：点了「显示全部」，不限高 */
  all?: boolean;
  /** user：这一行对应哪条消息（防止同一条显示两次） */
  rowId?: string;
}
/** 一次回复的用量（结束的事件、历史消息里的 usage） */
export interface ReplyUsage {
  input?: number;
  cache?: number;
  output?: number;
}
/** 这次回复是怎么结束的、用了多久、用量：结束的事件里记下，下一次回复开始时清掉（「此刻」右栏、左栏的状态用）。用时是从触发起算的 */
interface ReplyResult {
  kind: EndKind;
  ms: number;
  usage?: ReplyUsage;
}
export interface Session {
  convId: string;
  /** 会话的标题：读列表里的，改名后跟着变 */
  readonly title: string;
  web: boolean;
  lines: Line[];
  started: number;
  /** 这次回复的触发时间（服务给的：等待合并或开始的事件的时间）；左栏的排序、右栏的「开始」用它 */
  replyAt?: number;
  /** 这次回复发出请求的时间（服务给的：开始的事件的时间，等待合并之后）；进行中的「用时」从它算，和结束时服务给的用时同一个起点；等待合并期间没有 */
  requestAt?: number;
  active: boolean;
  endedAt?: number;
  replyId?: string;
  cur: Line | null;
  think: Line | null;
  tools: Map<string, Line>;
  /** 已经显示成行的消息 id */
  rows: Set<string>;
  /** 这次回复里见到的最大的步数（服务事件里的 step）；没有事件带过时是 0（开发模式里网页会话自己发的事件不带） */
  steps: number;
  /** 这次回复是怎么结束的；进行中、还没有回复过（只有历史消息）时没有 */
  result?: ReplyResult;
  /** 只有历史消息时（没有回复过）：最后一条助手消息里的用量和步数（消息的 usage、step-start 段的个数），「此刻」右栏用 */
  seedReply?: { usage?: ReplyUsage; steps?: number };
}
type Sub = (type: string, convId?: string, line?: Line, extra?: string) => void;

const sessions = new Map<string, Session>();
/* 左栏最多列这么多个会话（进行中的、最近结束的、被拿掉的合起来）；超出的去掉最久没有动静的 */
const LIST_MAX = 20;
/* 被拿掉（不在「此刻」里列了）的会话，它已有的行留在这里，合起来最多 LIST_MAX 个；刷新页面后没有，只剩从服务取的那些 */
const retained = new Map<string, Session>();
/* 每个会话最多留多少行（超出的从最前面丢） */
const MAX_LINES = 140;
const subs = new Set<Sub>();
let last: Session | null = null;
/** 正在按现场重建（页面刚连上、重连）：文字行不放光标停留的动画 */
let replaying = false;
const emit: Sub = (type, convId, line, extra) =>
  subs.forEach((fn) => {
    try {
      fn(type, convId, line, extra);
    } catch (e) {
      console.error(e);
    }
  });

/** 一条消息变成终端里的几行。时间、秒数、耗时历史消息里都没有，不显示。
    事件（任务到点）不是人说的话，不显示成一行用户消息：任务到点触发的回复开始时，「此刻」按服务给的任务标出（reply:start 的 tasks） */
function linesFromRow(row: MsgRow): Line[] {
  if (eventOf(row)) return [];
  const at = Date.parse(row.createdAt);
  const m = row.message;
  if (row.role === 'user') {
    const author = authorOf(row);
    const images = m.parts
      .filter(isFile)
      .map((f) => row.images[f.url])
      .filter((x): x is ImageInfo => !!x);
    return [
      {
        id: uid('l'),
        kind: 'user',
        at,
        name: author?.name,
        uid: author?.id ?? null,
        text: textOf(row),
        images,
        quote: quoteMetaOf(m.metadata),
        rowId: row.id,
      },
    ];
  }
  const out: Line[] = [];
  let thinkIndex = 0;
  for (const p of m.parts) {
    if (isReasoning(p)) {
      // 思考用了几秒：消息里记的毫秒（以前的消息没有，就不显示秒数）
      const ms = m.metadata?.reasoningMs?.[thinkIndex++];
      out.push({
        id: uid('l'),
        kind: 'think',
        at,
        done: true,
        text: p.text,
        sec: typeof ms === 'number' ? Math.max(1, Math.round(ms / 1000)) : undefined,
        rowId: row.id,
      });
    } else if (isTool(p)) {
      const fields = toolFields(p);
      const result = toolOutput(fields.output);
      const images = result.images.flatMap((img) => row.images[img.url] ?? []);
      const info = row.tools[p.toolCallId];
      out.push({
        id: uid('l'),
        kind: 'tool',
        at,
        rawName: toolName(p),
        toolName: row.tools[p.toolCallId]?.title ?? toolName(p),
        label: row.tools[p.toolCallId]?.summary ?? argsLine(fields.input),
        skipped: info?.skipped,
        done: true,
        ok: p.state !== 'output-error',
        ms: row.tools[p.toolCallId]?.durationMs,
        error: p.state === 'output-error' ? firstLine(fields.errorText) : undefined,
        images,
        input: fields.input,
        output:
          p.state === 'output-available'
            ? nowOutput({
                text: result.text,
                chars: info?.chars ?? result.text.length,
                truncated: !!info?.truncated,
              })
            : undefined,
        rowId: row.id,
      });
    }
  }
  const t = textOf(row);
  if (t) out.push({ id: uid('l'), kind: 'luoli', at, text: t, rowId: row.id });
  if (m.metadata?.aborted) out.push({ id: uid('l'), kind: 'status', at, text: '已中止' });
  if (m.metadata?.failed)
    out.push({ id: uid('l'), kind: 'status', at, err: true, text: '出错：回复中断' });
  return out;
}
const firstLine = (s?: string) => (s ?? '').split('\n')[0].slice(0, 200) || undefined;

function newSession(convId: string, active: boolean): Session {
  return {
    convId,
    get title() {
      return db.conv(convId)?.title ?? '会话';
    },
    web: db.conv(convId)?.platform === 'web',
    lines: [],
    started: Date.now(),
    active,
    cur: null,
    think: null,
    tools: new Map(),
    rows: new Set(),
    steps: 0,
  };
}
/** 历史消息里最后一条助手消息的用量和步数：用量是消息 metadata 里的 usage（input、cacheRead、output），步数是 step-start 段的个数；都没有时没有 */
function seedReplyOf(rows: MsgRow[]): Session['seedReply'] {
  const last = [...rows].reverse().find((r) => r.role === 'assistant');
  if (!last) return undefined;
  const u = last.message.metadata?.usage as
    { input?: number; cacheRead?: number; output?: number } | undefined;
  const usage =
    u && (u.input !== undefined || u.output !== undefined)
      ? { input: u.input, cache: u.cacheRead, output: u.output }
      : undefined;
  const n = last.message.parts.filter((p) => p.type === 'step-start').length;
  return usage || n ? { usage, steps: n || undefined } : undefined;
}
/* 一个会话开头放几行：向服务取最近 SEED_MESSAGES 条消息，变成的行都放（总数受 MAX_LINES 限制） */
const SEED_MESSAGES = 20;
/** 把取到的消息变成行，排在已有的行前面；放进了几行就返回 true */
function placeSeed(s: Session, rows: MsgRow[]): boolean {
  const lines: Line[] = [];
  for (const r of rows) if (!s.rows.has(r.id)) lines.push(...linesFromRow(r));
  if (!lines.length) return false;
  for (const r of rows) s.rows.add(r.id);
  s.seedReply = seedReplyOf(rows) ?? s.seedReply;
  s.lines.unshift(...lines);
  if (s.lines.length > MAX_LINES) s.lines.splice(0, s.lines.length - MAX_LINES);
  return true;
}
/** 取这个会话最近的几条消息，排在已有的行前面。页面里已经取到过这个会话的消息时同步放进来（调用返回时行就在了，
    不发事件：调用的人接着就会让界面重画；「此刻」打开全屏、形变拿到的是挂上那一刻的画面，不能等一个微任务）；
    没有就向服务取，取到了发 seed。fresh：一定向服务取 */
function seed(s: Session, fresh = false) {
  const cached = fresh ? null : cachedRecentMessages(s.convId, SEED_MESSAGES);
  if (cached) {
    placeSeed(s, cached);
    return;
  }
  void recentMessages(s.convId, SEED_MESSAGES, fresh).then((rows) => {
    if (sessions.get(s.convId) !== s && last !== s && retained.get(s.convId) !== s) return;
    if (placeSeed(s, rows)) emit('seed', s.convId);
  });
}
/** 重连以后缓存的消息还没补齐（补取在会话列表取回来以后）：手上有缓存的照样马上放，再向服务对一遍 */
function seedChecked(s: Session) {
  const cached = cachedRecentMessages(s.convId, SEED_MESSAGES) !== null;
  seed(s);
  if (cached) void recheck(s);
}
/** 每次按现场重建加一：之前发出去的核对回来时不用了，以后一次的为准 */
let rebuildGen = 0;
/**
 * 重连以后向服务对一遍：这个会话有没有手上没见过的内容（断开期间别人说的话、整次的回复）。有就换成和刚刷新页面一样的
 * （换一个会话对象，终端跟着重建；行按服务里最近的消息重放）；没有、取不到，什么都不动。
 * 取的途中来的话、开始的回复接在后面：它们的行和这次回复的状态带到新的对象上，历史里对应的那几条不再放
 */
async function recheck(s: Session) {
  const gen = rebuildGen;
  const { result } = s;
  const had = new Set(s.lines);
  const known = new Set(s.rows);
  const recent = await fetchRecentMessages(s.convId, SEED_MESSAGES);
  if (!recent || gen !== rebuildGen) return;
  /* 进行中的回复正逐行显示着：服务里已经写好了也不算没见过 */
  const running = s.active ? s.replyId : undefined;
  const missed = recent.filter(
    (r) => r.id !== running && !s.rows.has(r.id) && linesFromRow(r).length,
  );
  if (!missed.length) return;
  const next = newSession(s.convId, false);
  next.started = s.started;
  const repliedAt = missed
    .filter((r) => r.role === 'assistant')
    .map((r) => Date.parse(r.createdAt));
  next.endedAt = Math.max(s.endedAt ?? 0, ...repliedAt) || undefined;
  next.lines = s.lines.filter((l) => !had.has(l));
  /* 取的途中才见到的（实时来的话、结束了的回复）已经在接着的那些行里 */
  placeSeed(
    next,
    recent.filter((r) => r.id !== running && (known.has(r.id) || !s.rows.has(r.id))),
  );
  for (const id of s.rows) next.rows.add(id);
  /* 取的途中回复过、或正在回复：这次回复的状态照旧 */
  if (s.active || s.result !== result) {
    const { active, replyId, replyAt, requestAt, cur, think, tools, steps, seedReply } = s;
    Object.assign(next, {
      active,
      replyId,
      replyAt,
      requestAt,
      cur,
      think,
      tools,
      steps,
      seedReply,
      result: s.result,
    });
  }
  if (sessions.get(s.convId) === s) sessions.set(s.convId, next);
  else if (retained.get(s.convId) === s) retained.set(s.convId, next);
  else if (last !== s) return;
  if (last === s) last = next;
  emit('sessions');
}
/** 一个会话最近有动静的时间：结束的时间，没有就是最后一行的时间，再没有就是它开始被记下的时间 */
export function lastActivity(s: Pick<Session, 'endedAt' | 'lines' | 'started'>): number {
  return s.endedAt ?? s.lines[s.lines.length - 1]?.at ?? s.started;
}
/** 一个会话不再在「此刻」里列了：它已有的行收进 retained；列的总数超过 LIST_MAX 时去掉最久没有动静的 */
function retire(s: Session) {
  retained.delete(s.convId);
  retained.set(s.convId, s);
  while (retained.size > 0 && sessions.size + retained.size > LIST_MAX) {
    let oldest: Session | undefined;
    for (const x of retained.values())
      if (!oldest || lastActivity(x) < lastActivity(oldest)) oldest = x;
    retained.delete(oldest!.convId);
  }
}
/** 手动展开用的「上次回复所在的会话」换了：原来那个（页面里没有它的回复，它不在列表里别的地方）收进 retained 留着，不能因为别的会话回复完就从左栏消失 */
function setLast(next: Session | null) {
  const prev = last;
  last = next;
  if (prev && prev !== next && !sessions.has(prev.convId) && !retained.has(prev.convId))
    retire(prev);
}
function ensure(convId: string) {
  let s = sessions.get(convId);
  if (!s) {
    /* 页面刚打开、手动展开「此刻」时按服务说的上次回复列出来的（last）也是这样：它就是这个会话，接着用它的对象。
       另起一个新的会话对象，终端就跟着重建（按会话对象换的），重新取开头那几条以后窗口又错开一条，
       终端记着的「往上翻到哪一行」找不到了，刚打开时往上翻的位置就丢了 */
    const old = retained.get(convId) ?? (last?.convId === convId ? last : undefined);
    if (old) {
      /* 这个会话以前回复过、被拿掉了：接着原来的行往下写（上一轮的思考、工具、用量行都在），不重新取开头那几条 */
      retained.delete(convId);
      s = old;
      Object.assign(s, {
        web: db.conv(convId)?.platform === 'web',
        active: true,
        endedAt: undefined,
        replyAt: undefined,
        requestAt: undefined,
        replyId: undefined,
        cur: null,
        think: null,
        steps: 0,
        result: undefined,
        seedReply: undefined,
      });
      s.tools.clear();
      sessions.set(convId, s);
    } else {
      s = newSession(convId, true);
      sessions.set(convId, s);
      if (replaying) seedChecked(s);
      else seed(s);
    }
    emit('sessions');
  } else if (!s.active) {
    s.active = true;
    s.replyAt = undefined;
    s.requestAt = undefined;
    s.steps = 0;
    s.result = undefined;
    s.seedReply = undefined;
    emit('sessions');
  }
  return s;
}
function push(s: Session, line: Partial<Line> & { kind: LineKind }) {
  const l = line as Line;
  l.id = l.id || uid('l');
  l.at = l.at || Date.now();
  s.lines.push(l);
  if (s.lines.length > MAX_LINES) s.lines.splice(0, s.lines.length - MAX_LINES);
  emit('add', s.convId, l);
  return l;
}
function endCur(s: Session) {
  if (s.cur && s.cur.streaming) {
    s.cur.streaming = false;
    if (!replaying) s.cur.lingerUntil = Date.now() + 2000;
    emit('update', s.convId, s.cur);
  }
  s.cur = null;
}
/** 没有结束的思考、工具调用：补成结束（服务会先推结束事件再推回复的结束；网页会话在开发模式里自己发的事件靠这里收尾） */
function settleOpen(s: Session) {
  if (s.think) {
    Object.assign(s.think, {
      done: true,
      aborted: true,
      sec: Math.max(1, Math.round((Date.now() - s.think.at) / 1000)),
    });
    emit('update', s.convId, s.think);
    s.think = null;
  }
  s.tools.forEach((l) => {
    if (!l.done) {
      Object.assign(l, { done: true, ok: false, ms: Date.now() - l.at, error: '工具调用未完成' });
      emit('update', s.convId, l);
    }
  });
}
/** 记下这次回复的步数：事件带来的第几步，只增不减 */
function noteStep(s: Session, step?: number) {
  if (step !== undefined && step > s.steps) s.steps = step;
}
/** 记下这次回复是怎么结束的：用时是正常完成的事件给的，别的结束方式从发出请求（没有就从触发）起算到现在 */
function noteResult(s: Session, kind: EndKind, ms?: number, usage?: ReplyUsage) {
  s.result = {
    kind,
    ms: ms ?? Math.max(0, Date.now() - (s.requestAt ?? s.replyAt ?? s.started)),
    ...(usage ? { usage } : {}),
  };
}
function finish(s: Session) {
  /* 这次回复逐行显示过了：它写进历史的那条消息算见过（回复 id 就是消息 id） */
  if (s.replyId) s.rows.add(s.replyId);
  if (replying.has(s.convId)) return;
  s.active = false;
  s.endedAt = Date.now();
  setLast(s);
  sessions.forEach((x, k) => {
    if (x !== s && !x.active) {
      sessions.delete(k);
      retire(x);
    }
  });
  emit('sessions');
}
/* 页面开着还没有任何回复时手动展开「此刻」：显示服务说的上次回复所在的会话。开头的几行向服务取 */
function lastFromServer(): Session | null {
  const id = status.lastReplyConv;
  if (!id || !db.conv(id)) return null;
  const s = newSession(id, false);
  s.endedAt = status.lastReplyAt || undefined;
  seedChecked(s);
  return s;
}
/* 正在回复的会话：reply:wait、reply:start 加进来，reply:end / abort / error / cancel 先拿掉再收尾。
   回复结束后合并的下一次回复晚几百毫秒才开始，所以结束的那一刻这里没有它 */
const replying = new Set<string>();
const get = (id: string) => sessions.get(id);

bus.on('message', ({ convId, row }) => {
  /* 被拿掉的会话（retained）也要收：空闲期别人说的话、触发下一次回复的那一条，都是在会话回复之前到的，
     那时它不在 sessions 里；下一轮回复接着它的行往下写，不重新取开头，这些消息只能在这里补上 */
  const s = get(convId) ?? retained.get(convId) ?? (last?.convId === convId ? last : undefined);
  // 助手的消息写入时回复已经在这里逐行显示过了（reply:* 事件），只加别人发的
  if (s && row && row.role === 'user' && !s.rows.has(row.id)) {
    s.rows.add(row.id);
    linesFromRow(row).forEach((l) => push(s, l));
  }
});
bus.on('reply:wait', ({ convId, replyId, noWait, at }) => {
  replying.add(convId);
  const s = ensure(convId);
  s.replyId = replyId;
  s.replyAt = at ?? Date.now();
  s.cur = null;
  if (!noWait) push(s, { kind: 'status', text: '等待合并', at });
  emit('sessions');
});
bus.on('reply:start', ({ convId, replyId, at, tasks }) => {
  replying.add(convId);
  const s = ensure(convId);
  s.replyId = replyId;
  // 触发的时间：等待合并过的是等待开始的那一刻，不等待、直接开始的就是这里；用时从这里起算（发出请求），不含等待合并
  s.replyAt ??= at ?? Date.now();
  s.requestAt ??= at ?? Date.now();
  s.cur = null;
  // 任务到点触发的回复：几个任务都列出来（监听任务按服务给的 event 写「监听触发」「监听失败」）
  for (const t of tasks ?? []) push(s, { kind: 'status', task: true, text: liveTaskLine(t), at });
  emit('sessions');
});
bus.on('reply:queued', ({ convId }) => {
  const s = get(convId);
  if (s) push(s, { kind: 'status', text: '回复中又被触发，这条发出后再回复一次' });
});
bus.on('reply:dequeue', ({ convId }) => {
  const s = get(convId);
  if (s) push(s, { kind: 'status', text: '排队的回复取消了' });
});
bus.on('reply:cancel', ({ convId }) => {
  replying.delete(convId);
  const s = get(convId);
  if (!s) return;
  endCur(s);
  settleOpen(s);
  noteResult(s, 'cancel');
  push(s, { kind: 'status', text: '等待结束，未回复' });
  finish(s);
});
bus.on('reply:think', ({ convId, replyId, part, at, step }) => {
  const s = get(convId) || ensure(convId);
  noteStep(s, step);
  endCur(s);
  s.think = push(s, { kind: 'think', done: false, live: true, text: '', replyId, part, at });
});
bus.on('reply:thinkDelta', ({ convId, part, text }) => {
  const s = get(convId);
  if (!s?.think || s.think.part !== part) return;
  s.think.text = (s.think.text ?? '') + text;
  emit('think', convId, s.think);
});
bus.on('reply:thinkEnd', ({ convId, sec, text }) => {
  const s = get(convId);
  if (!s || !s.think) return;
  Object.assign(s.think, { done: true, sec, text });
  emit('update', convId, s.think);
  s.think = null;
});
bus.on('tool:start', ({ convId, replyId, name, title, label, input, part, at, callId, step }) => {
  const s = get(convId) || ensure(convId);
  noteStep(s, step);
  endCur(s);
  s.tools.set(
    callId,
    push(s, {
      kind: 'tool',
      rawName: name,
      toolName: title ?? name,
      label,
      input,
      live: true,
      replyId,
      part,
      done: false,
      at,
    }),
  );
});
bus.on('tool:end', ({ convId, callId, ok, ms, error, images, summary, output, skipped }) => {
  const s = get(convId),
    l = s && s.tools.get(callId);
  if (!l) return;
  // 结束时的摘要比开始时的完整（fetch：开始时只有网址，结束时带页面标题）
  Object.assign(l, {
    done: true,
    ok,
    ms,
    error,
    images,
    output: output && nowOutput(output),
    skipped,
    ...(summary ? { label: summary } : {}),
  });
  emit('update', convId, l);
});
bus.on('reply:delta', ({ convId, replyId, text, part, at, step }) => {
  const s = get(convId) || ensure(convId);
  noteStep(s, step);
  if (!s.cur || s.cur.replyId !== replyId || s.cur.part !== part) {
    endCur(s);
    s.cur = push(s, { kind: 'luoli', text: '', streaming: true, replyId, part, at });
  }
  s.cur.text += text;
  emit('delta', convId, s.cur, text);
});
bus.on('reply:retry', ({ convId, attempt, max, status: code, phase, at }) => {
  const s = get(convId);
  if (!s) return;
  const text =
    phase === 'stream'
      ? `输出中断，重新生成（${attempt}/${max}）`
      : `${code ? `请求失败（${code}）` : '请求失败'}，重试中（${attempt}/${max}）`;
  push(s, { kind: 'status', retry: true, text, at });
});
bus.on('reply:switch', ({ convId, text, at }) => {
  const s = get(convId);
  if (s) push(s, { kind: 'status', retry: true, text, at });
});
/* 流中途出错、重新生成：这一步已经显示的内容作废，这次回复的行只留前 keep 段（part 比 keep 小的）。
   以前几次回复的行、没有 part 的行（用户消息、状态行）不动 */
bus.on('reply:reset', ({ convId, replyId, keep }) => {
  const s = get(convId);
  if (!s) return;
  const dead = (l: Line) => l.replyId === replyId && l.part !== undefined && l.part >= keep;
  if (s.cur && dead(s.cur)) s.cur = null;
  if (s.think && dead(s.think)) s.think = null;
  s.tools.forEach((l, k) => dead(l) && s.tools.delete(k));
  s.lines = s.lines.filter((l) => !dead(l));
  emit('reset', convId);
});
bus.on('reply:error', ({ convId, status: code, message }) => {
  replying.delete(convId);
  const s = get(convId);
  if (!s) return;
  endCur(s);
  settleOpen(s);
  noteResult(s, 'error');
  push(s, {
    kind: 'status',
    err: true,
    text: `出错：${message ?? (code ? `请求失败（${code}）` : '回复失败')}`,
  });
  finish(s);
});
bus.on('reply:abort', ({ convId }) => {
  replying.delete(convId);
  const s = get(convId);
  if (!s) return;
  endCur(s);
  settleOpen(s);
  noteResult(s, 'abort');
  push(s, { kind: 'status', text: status.online ? '已中止' : '已中止：bot 离线' });
  finish(s);
});
/** 「自行决定」的回复里洛璃回了标记：这次回复没有发出，结束的状态这样写 */
const DISCARDED_TEXT = '未回复';
const DISCARDED_TITLE = '洛璃判断无需告知，此次回复未发出';
bus.on('reply:end', ({ convId, ms, usage, discarded }) => {
  replying.delete(convId);
  const s = get(convId);
  if (!s) return;
  /* 丢掉的回复不标「正常完成」：这一行逐字放完不放星尘 */
  if (s.cur && !discarded) s.cur.completed = true;
  endCur(s);
  noteResult(s, discarded ? 'discard' : 'end', ms, discarded ? undefined : usage);
  if (discarded) {
    /* 没有发出：用时留着，token 不写 */
    push(s, {
      kind: 'stats',
      text: `${DISCARDED_TEXT} · ${(ms / 1000).toFixed(1)}s`,
      title: DISCARDED_TITLE,
    });
    finish(s);
    return;
  }
  const tokens: string[] = [];
  if (usage.input !== undefined)
    tokens.push(`输入 ${usage.input}${usage.cache !== undefined ? `（缓存 ${usage.cache}）` : ''}`);
  if (usage.output !== undefined) tokens.push(`输出 ${usage.output}`);
  push(s, { kind: 'stats', text: [`${(ms / 1000).toFixed(1)}s`, ...tokens].join(' · ') });
  finish(s);
});
bus.on('conv:remove', ({ id }) => {
  replying.delete(id);
  sessions.delete(id);
  retained.delete(id);
  if (last && last.convId === id) last = null;
  emit('sessions');
});
/* 会话列表整批换了：会话的标题、种类可能变了，要重新画；回复的进度不动（它和会话列表是两路数据） */
bus.on('data:reset', () => emit('sessions'));

export const nowModel = {
  /** 正在按现场重建：这时发的事件是补发的 */
  replaying: () => replaying,
  sub(fn: Sub) {
    subs.add(fn);
    return () => {
      subs.delete(fn);
    };
  },
  get,
  /** 展开、收起、显示全部：记在行对象上（滚出视野再回来、小窗和全屏之间切换都在），发 view 事件让画着它的终端重画 */
  setView(convId: string, line: Line, view: Pick<Line, 'open' | 'all'>) {
    Object.assign(line, view);
    emit('view', convId, line);
  },
  get last() {
    if (!last) last = lastFromServer();
    return last;
  },
  list() {
    return [...sessions.values()];
  },
  /** 「此刻」全屏左栏列的全部会话：进行中的、最近结束的、页面里留着的（被拿掉的，含刚打开时按服务说的上次回复列的那个；合起来最多 20 个），再加按服务说的上次回复所在的会话（页面开着还没有回复过时）。
      没排序，顺序见 widgets/now/now-list.ts */
  all(): Session[] {
    /* 同一个会话只列一个：进行中、最近结束的优先，然后是页面里留着的，最后才是按服务说的上次回复所在的会话 */
    const out = [...sessions.values()];
    const has = (s: Session) => out.some((x) => x.convId === s.convId);
    for (const s of retained.values()) if (!has(s)) out.push(s);
    const l = nowModel.last;
    if (l && !has(l)) out.push(l);
    return out;
  },
  /** 这几个会话里最早的发出请求的时间（顶栏状态钮的用时）；都还在等待合并、一个都没有时是 undefined */
  requestAt(ids: string[]): number | undefined {
    const ts = ids.map((id) => sessions.get(id)?.requestAt).filter((t): t is number => t != null);
    return ts.length ? Math.min(...ts) : undefined;
  },
  /** 全部清掉（开发模式切换数据） */
  reset() {
    sessions.clear();
    retained.clear();
    replying.clear();
    last = null;
    emit('sessions');
  },
  /** 上次回复变了：手动展开时要显示的会话重新按服务说的来 */
  resetLast() {
    if (last && !last.active && !sessions.has(last.convId)) setLast(null);
  },
  /**
   * 按现场重建：这些会话的进度从头来过。replay 里发的事件和平时一样处理，只是文字行不放光标停留的动画。
   * ids 之外、这边还以为在回复的会话，是断开期间结束了的，悄悄收尾
   */
  rebuild(ids: Set<string>, replay: () => void) {
    /* 这一整段里状态汇总的变化都是按现场补发的：「此刻」卡片不为它们放切换的动画（status.ts 的 replaying，model/now-rules.ts） */
    status.asReplay(() => rebuildNow(ids, replay));
  },
};

function rebuildNow(ids: Set<string>, replay: () => void) {
  /* 重连：断开期间的消息、回复这边没收到，被拿掉的会话留着的行可能缺了一段。和刷新页面一样，都不要了，
       这些会话再回复时按新建的来，开头向服务取最近的消息 */
  rebuildGen++;
  retained.clear();
  /* 已经结束、还列着的：断开期间可能有新内容，重建完向服务对一遍 */
  const ended: Session[] = [];
  for (const s of [...sessions.values()]) {
    if (ids.has(s.convId)) {
      sessions.delete(s.convId);
      replying.delete(s.convId);
    } else if (s.active) {
      /* 断开期间结束了的：这边只收到一半（文字停在断开的那一刻，也没有结束的标记）。丢掉，按服务里已经写好的消息重新放 */
      replying.delete(s.convId);
      status.clear(s.convId);
      const fresh = newSession(s.convId, false);
      fresh.endedAt = Date.now();
      sessions.set(s.convId, fresh);
      last = fresh;
      seed(fresh, true);
    } else ended.push(s);
  }
  /* 上次回复所在的会话正在回复：原来的对象（断开前的行）不能让补发的事件接着写 */
  if (last && ids.has(last.convId)) last = null;
  else if (last && !sessions.has(last.convId)) ended.push(last);
  for (const k of [...status.conv.keys()]) if (!ids.has(k)) status.clear(k);
  for (const id of ids) status.conv.delete(id);
  replaying = true;
  try {
    replay();
  } finally {
    replaying = false;
  }
  emit('sessions');
  for (const s of ended) void recheck(s);
}
