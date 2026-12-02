import { plainPreview } from '@luoli/ui/md';

/* 「对话」桌面卡片小形态里最近的一句，纯逻辑（画在 ChatSmall.tsx）：
   显示哪一条（正在生成或刚结束、还没写进历史的回复优先，没有就是历史里洛璃最后一条回复）、写什么字（纯文字，中止、出错写对话里现有的标记）。 */

/** 最近的一句从哪里取：这个标签页发的、还没写进历史的回复（inflight，按先后，取最后一个），否则历史里洛璃最后一条回复（事件不算）；都没有是 null。
    没出过字就中止的回复永远写不进历史，会一直留在 inflight 里：它已经结束、而且比历史里洛璃最后一条回复早的，不算最近的（取历史里那条）。
    at.req 给结束的时刻，还在生成的给 null（那时一定取它）；at.row 给历史里那条消息写入的时刻 */
export type Latest<R, Q> = { kind: 'req'; req: Q } | { kind: 'row'; row: R } | null;
export function latestReply<R extends { role: string }, Q>(
  rows: readonly R[],
  isEvent: (row: R) => boolean,
  inflight: readonly Q[],
  at: { row: (row: R) => number; req: (req: Q) => number | null },
): Latest<R, Q> {
  const req = inflight.at(-1);
  const row = rows.findLast((r) => r.role === 'assistant' && !isEvent(r));
  if (req) {
    const ended = at.req(req);
    if (ended === null || !row || ended >= at.row(row)) return { kind: 'req', req };
  }
  return row ? { kind: 'row', row } : null;
}

/** 回复里的文字块连起来，去掉 Markdown 符号、空白压成一个空格（和会话列表的预览同一个函数）；没有文字块是空串 */
export function plainOf(texts: readonly string[]): string {
  return texts
    .map((t) => plainPreview(t))
    .filter(Boolean)
    .join(' ');
}

/** 中止、出错的标记（写法同对话里气泡后面的标记，传进来）；出错优先于中止，都不是时是空串 */
export function endMark(
  ended: { aborted?: boolean; failed?: boolean },
  marks: { abort: string; fail: string },
): string {
  return ended.failed ? marks.fail : ended.aborted ? marks.abort : '';
}

/** 一句话的两行字：名字旁边的小字（正在生成时是「正在回复」，否则是时间，中止、出错时后面接「 · 标记」）和正文。
    标记放在名字那一行：正文三行截断，接在正文后面的标记会被截掉；没有文字时（没出过字就结束）正文位置写标记，名字那一行只有时间 */
export function smallLines(o: {
  text: string;
  mark: string;
  streaming: boolean;
  /** 正在生成时写什么（「正在回复」） */
  typing: string;
  time: string;
}): { who: string; body: string } {
  if (o.streaming) return { who: o.typing, body: o.text };
  if (!o.mark) return { who: o.time, body: o.text };
  if (!o.text) return { who: o.time, body: o.mark };
  return { who: o.time + ' · ' + o.mark, body: o.text };
}

/** 没有最近的一句可显示时，小形态里写什么：消息还没取到、连不上、取失败，写对话里同样情形的标题（字同 Chat.tsx 的 ChatLog）；
    新对话（cur 为空）、取到了但还没有洛璃的回复是 null（那时写新对话原来的那句「在下面说点什么吧」） */
export function smallNote(o: {
  cur: string | null;
  hasConv: boolean;
  phase: 'loading' | 'ready' | 'down';
  /** 这个会话的消息取到哪一步了；还没开始取是 undefined */
  info: 'loading' | 'ready' | 'error' | undefined;
  /** 已经有最近的一句（含这个标签页刚发出、等回复的） */
  hasLatest: boolean;
}): string | null {
  if (o.cur === null || o.hasLatest) return null;
  if (!o.hasConv) return '没有选中的对话';
  if (o.phase === 'down' && o.info !== 'ready') return '与核心服务的连接中断';
  if (o.info === undefined || o.info === 'loading') return '加载中…';
  if (o.info === 'error') return '这个对话的消息没取到';
  return null;
}
