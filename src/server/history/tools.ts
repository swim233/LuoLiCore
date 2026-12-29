import { z } from 'zod';
import {
  defineTool,
  ToolError,
  type InstalledTool,
  type PriorNotes,
  type Storage,
  type ToolContext,
  type ToolDefinition,
} from '../../core/index.js';
import { createReplyRecords } from '../reply-records.js';
import { endOfLocalDay, parseLocalTime } from '../tasks/schedule.js';
import { charsOf, headLine, lineOf, minuteOf, namerFor, resultChars, rowsText } from './format.js';
import type { HistoryIndex } from './indexer.js';
import type { HistoryRow } from './rows.js';
import type { AuthorFilter, HistoryReader, RowFilter } from './search-db.js';

// 检索历史消息的两个工具（docs/behavior/history.md）：search_history 按内容搜、read_history 按位置读，只查当前会话里
// 当前段开始之前、进了检索表的消息（/clear 之前的也算）。由核心服务提供，所有会话都有；search.db 打不开时这次运行
// 不给（设置来源的 disabledTools）。结果在以后的回复、摘要、整理记忆里不保留。检索分字面、语义两路，各取各的，
// 分两类列出（语义这一路见 semantic.ts）。说明、参数说明、结果、报错的字是用户审过的
// （.grill/history-search/final.md「用户审过的字」），一字不改

export const searchHistoryName = 'search_history';
export const readHistoryName = 'read_history';
export const historyToolNames = [searchHistoryName, readHistoryName] as const;

/** 「工具与服务」里这一组的 id（toolbox.ts） */
export const historyGroupId = 'history';

/** 工具的组给面板之前：search.db 打不开（没有索引）时历史消息这一组标上用不了 */
export function markHistoryGroup<GROUP extends { id: string }>(
  groups: readonly GROUP[],
  indexed: boolean,
): Array<GROUP & { unavailable?: true }> {
  return groups.map((group) =>
    !indexed && group.id === historyGroupId ? { ...group, unavailable: true as const } : group,
  );
}

/** 一次回复里两个工具合计最多调用几次（出错的也算） */
export const callsPerReply = 8;

/**
 * system 里「之前的对话」那一节的附注（核心的 PriorNotes）：接在摘要那一节的头一句、清空的那一句的句号之前。
 * 字是用户审过的（.grill/history-search/final.md「system 里加的半句」），一字不改
 */
const historyPriorNotes: PriorNotes = {
  summary: '，需要时用 search_history、read_history 检索',
  cleared: '，原文仍可用 search_history、read_history 检索',
};

/**
 * 这一次给不给附注：两个工具这一次都会发给模型（在这次的工具清单里、不在 disabled 里）时给；只给其中一个时也不给
 * （字里提到了两个工具）。回复前问一次时插件去掉了它们，不在这里管
 */
export function historyNotesFor(
  tools: readonly InstalledTool[],
  disabled: readonly string[],
): PriorNotes | undefined {
  const offered = (name: string) =>
    !disabled.includes(name) && tools.some((tool) => tool.definition.name === name);
  return historyToolNames.every(offered) ? historyPriorNotes : undefined;
}

/** search_history 的说明：semantic 是设置里配了语义检索时的，没有配时不讲语义、不让填整句话 */
const searchDescription = (semantic: boolean) =>
  [
    '此工具用于检索此会话中已不在上下文中的消息，返回原文。有人提到以前的事而上下文和摘要中没有，或需要原话、具体的数字、网址时使用。',
    ...(semantic
      ? [
          '- query 填写几个关键的词，以空格分开；也可填写一句话，描述要找的内容。',
          '- 结果分为两类：「字面」是原文中出现这些词的消息，「语义」是意思相近的片段。每处附前后的消息，行首方括号内是消息的序号。',
        ]
      : [
          '- query 填写几个关键的词，以空格分开；不要填写整句话。',
          '- 结果为原文中出现这些词的消息。每处附前后的消息，行首方括号内是消息的序号。',
        ]),
    '- 需要更多上下文时，用 read_history 从序号处继续读取。',
    '- 未找到不代表没有说过：换用其他词，或放宽时间范围后再检索。',
    '- 对话中不提及序号。',
  ].join('\n');

const readDescription = [
  '此工具用于按位置读取此会话中已不在上下文中的消息原文，由早到晚。有人要求回顾某段时间的对话，或需要 search_history 结果前后的更多消息时使用。',
  '- around、from、to 至少填写一项：around 读取某条消息前后的内容；from、to 读取一段，可只填写其中一项。',
  '- 较长的消息会被截断；around 填写该序号、limit 填写 1 可读取全文。',
  '- 对话中不提及序号。',
].join('\n');

const errors = {
  noConversation: '当前不在任何会话中，无法检索历史消息',
  emptyQuery: 'query 不能为空',
  timeFormat: (param: 'from' | 'to') =>
    `${param} 的时间格式有误，请使用 2026-12-03 或 2026-12-03 21:00 的格式`,
  order: 'from 须早于 to',
  noAuthor: (text: string) => `未找到发言人「${text}」`,
  noPosition: 'around、from、to 须至少填写一项',
  aroundAlone: '填写 around 后不可再填写 from、to',
  outOfRange: (seq: number) => `序号 ${seq} 不在可读取的范围内`,
  tooMany: `一次回复中检索、读取历史消息合计最多 ${callsPerReply} 次`,
};

/** 查得到的最后一条以后的消息在哪里：她的在上下文里；worker 看不到会话，也查不到 */
const restOf = ({ purpose }: ToolContext) =>
  purpose === 'worker' ? '此后的消息无法检索' : '此后的消息在当前上下文中';

const texts = {
  range: (earliest: number, latest: number, rest: string) =>
    `可检索的范围：${minuteOf(earliest)} 至 ${minuteOf(latest)}，${rest}。`,
  noSemantic: '语义检索当前不可用，以下仅包含按字面匹配检索词找到的结果。',
  /** 语义用不了、字面又是 0 处时，接在「未找到…」前面（strings.md） */
  noSemanticNothing: '语义检索当前不可用，此次仅按字面检索，query 请填写以空格分开的词。',
  literal: (groups: number) => `字面 ${groups} 处`,
  semantic: (groups: number) => `语义 ${groups} 处`,
  notFound: '未找到相关的历史消息。可换用其他词，或放宽时间范围后再检索。',
  emptyRange: '此范围内没有消息。',
  nothingEarlier: '此会话没有更早的消息。',
  tooLong: (hidden: number) => `结果过长，另有 ${hidden} 处未列出；可限定时间范围后再检索。`,
  moreInRange: (hidden: number, from: number) =>
    `此范围内另有 ${hidden} 条未列出，继续读取：from 填写 ${from}。`,
  moreBefore: (to: number) => `之前另有消息：to 填写 ${to}。`,
  moreAfter: (from: number) => `之后另有消息：from 填写 ${from}。`,
  noneEarlier: '之前没有更早的消息。',
};

/** 一次回复里两个工具调用了几次，每次回复各记各的（见 reply-records.ts） */
export type HistoryCalls = {
  /** 记一次；这一次超过了上限时返回 false */
  take(conversationId: string, replyId: string): boolean;
};

/** active：一次回复是不是还没完（见 reply-records.ts） */
export function createHistoryCalls(active?: (replyId: string) => boolean): HistoryCalls {
  const replies = createReplyRecords(() => ({ calls: 0 }), active);
  return {
    take(conversationId, replyId) {
      const record = replies.of(conversationId, replyId);
      record.calls++;
      return record.calls <= callsPerReply;
    },
  };
}

/** 两个工具要的：读当前段的存储，检索历史消息的索引（这次运行打不开时没有），一次回复调用了几次 */
export type HistoryToolDeps = {
  storage: Pick<Storage, 'openConversation'>;
  index: HistoryIndex | undefined;
  calls: HistoryCalls;
};

/** 一次调用能查的范围：会话、当前段开始的序号、读检索表的 */
type Scope = { conversationId: string; segment: number; reader: HistoryReader };

/** 两个工具开头都做的：算一次调用、认会话、取当前段 */
async function scopeOf(deps: HistoryToolDeps, ctx: ToolContext): Promise<Scope> {
  const conversationId = ctx.conversation.id;
  if (conversationId === undefined) throw new ToolError(errors.noConversation);
  if (!deps.calls.take(conversationId, ctx.replyId)) throw new ToolError(errors.tooMany);
  const reader = deps.index?.reader();
  // search.db 打不开时这两个工具不给（disabledTools），走不到这里
  if (!reader) throw new Error('检索历史消息的索引不可用');
  const store = await deps.storage.openConversation(conversationId);
  const { startSeq } = await store.currentSegment();
  return { conversationId, segment: startSeq, reader };
}

/** 一个时间（本地）：只写日期时是那一整天，写到分钟时是那一分钟；[start, end) */
type TimeSpan = { start: number; end: number };

function parseTime(text: string): TimeSpan | undefined {
  const trimmed = text.trim();
  const day = endOfLocalDay(trimmed);
  if (day) {
    const start = new Date(day.getFullYear(), day.getMonth(), day.getDate());
    const next = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1);
    return { start: start.getTime(), end: next.getTime() };
  }
  const minute = parseLocalTime(trimmed);
  return minute ? { start: minute.getTime(), end: minute.getTime() + 60_000 } : undefined;
}

/** 可选的文字参数：没填、只有空白时算没填 */
const given = (text: string | undefined) =>
  text !== undefined && text.trim() !== '' ? text.trim() : undefined;

/** 时间参数：from、to 照 [start, end) 的两头；格式不对、from 晚于 to 时报错 */
function timeRange(from: string | undefined, to: string | undefined): RowFilter {
  const since = from === undefined ? undefined : parseTime(from);
  if (from !== undefined && !since) throw new ToolError(errors.timeFormat('from'));
  const until = to === undefined ? undefined : parseTime(to);
  if (to !== undefined && !until) throw new ToolError(errors.timeFormat('to'));
  if (since && until && since.start >= until.end) throw new ToolError(errors.order);
  return {
    ...(since ? { since: since.start } : {}),
    ...(until ? { until: until.end } : {}),
  };
}

/** 发言人：「你」是她的回复；别的先按 uid 再按名字认，认不出时报错 */
function authorFilter(scope: Scope, author: string | undefined): AuthorFilter | undefined {
  if (author === undefined) return undefined;
  if (author === '你') return 'assistant';
  const found = scope.reader.author(scope.conversationId, author, scope.segment);
  if (!found) throw new ToolError(errors.noAuthor(author));
  return found;
}

/** 检索最多取多少条命中：一次结果 4000 字，用不完这么多 */
const hitCap = 500;

/** 语义这一路最多看排在前面的多少个片段（挨着字面、并进别处的往后取，到 limit 处为止） */
const rankedCap = 300;

/** 每处带前后各几条 */
const around = 2;

/** 一处：序号从 start 到 end（都是进了表的行），order 是它最早的那条命中排第几 */
type Group = { start: number; end: number; order: number };

async function search(
  deps: HistoryToolDeps,
  input: { query: string; from?: string; to?: string; author?: string; limit?: number },
  ctx: ToolContext,
): Promise<string> {
  const scope = await scopeOf(deps, ctx);
  const words = input.query.split(/\s+/).filter((word) => word !== '');
  if (words.length === 0) throw new ToolError(errors.emptyQuery);
  const times = timeRange(given(input.from), given(input.to));
  const { reader, conversationId, segment } = scope;
  const span = reader.span(conversationId, segment);
  if (span.firstSeq === undefined) return texts.nothingEarlier;
  const author = authorFilter(scope, given(input.author));
  const limit = input.limit ?? 10;
  const started = performance.now();
  const filter = { before: segment, ...times, ...(author ? { author } : {}) };
  const hits = reader.search(conversationId, words, filter, hitCap);
  const semantic = await deps.index!.semantic.query(
    conversationId,
    input.query.trim(),
    filter,
    rankedCap,
    ctx.abortSignal,
  );
  const ranked = semantic.ok ? semantic.ranked : [];
  const log = (fields: Record<string, unknown>) =>
    ctx.logger.info(
      {
        semantic: semantic.ok,
        ...(semantic.ok
          ? {}
          : {
              unavailable: semantic.reason,
              ...(semantic.error === undefined ? {} : { error: semantic.error }),
              ...(semantic.cause === undefined ? {} : { cause: semantic.cause }),
            }),
        ...fields,
        ms: Math.round(performance.now() - started),
      },
      'history.search',
    );
  if (hits.length === 0 && ranked.length === 0) {
    log({ literal: 0, semanticGroups: 0 });
    // 语义那一路没在工作时说一声，免得她以为两路都查过了
    return semantic.ok ? texts.notFound : `${texts.noSemanticNothing}\n${texts.notFound}`;
  }

  // 前后的消息不筛发言人、时间，只看进了表、在当前段之前
  const windowOf = (seq: number): { start: number; end: number } => {
    const before = reader.rows(conversationId, { before: seq }, 'desc', around);
    const after = reader.rows(conversationId, { from: seq + 1, before: segment }, 'asc', around);
    return { start: before.at(-1)?.seq ?? seq, end: after.at(-1)?.seq ?? seq };
  };
  const nextSeqs = new Map<number, number | undefined>();
  const nextSeq = (seq: number) => {
    if (!nextSeqs.has(seq)) {
      const [next] = reader.rows(conversationId, { from: seq + 1, before: segment }, 'asc', 1);
      nextSeqs.set(seq, next?.seq);
    }
    return nextSeqs.get(seq);
  };
  /** 两处挨着或重叠 */
  const touches = (a: { start: number; end: number }, b: { start: number; end: number }) =>
    (a.start <= b.end && b.start <= a.end) ||
    nextSeq(a.end) === b.start ||
    nextSeq(b.end) === a.start;
  /** 排第 order 的那一处并进去；要多出第 limit + 1 处时为 undefined */
  const place = (
    groups: readonly Group[],
    window: { start: number; end: number },
    order: number,
  ) => {
    const joined = groups.filter((group) => touches(group, window));
    if (joined.length === 0) {
      return groups.length >= limit ? undefined : [...groups, { ...window, order }];
    }
    const merged: Group = {
      start: Math.min(window.start, ...joined.map(({ start }) => start)),
      end: Math.max(window.end, ...joined.map(({ end }) => end)),
      order: Math.min(...joined.map((group) => group.order)),
    };
    return [...groups.filter((group) => !joined.includes(group)), merged].sort(
      (a, b) => a.order - b.order,
    );
  };
  const spanRows = new Map<string, HistoryRow[]>();
  const rowsOf = ({ start, end }: Group) => {
    const key = `${start}:${end}`;
    let rows = spanRows.get(key);
    if (!rows) {
      rows = reader.rows(conversationId, { from: start, before: end + 1 }, 'asc');
      spanRows.set(key, rows);
    }
    return rows;
  };

  // 字面的几处（不看字数）：照命中的先后并，到 limit 处为止
  const literalWindows = hits.map((hit) => windowOf(hit.row.seq));
  let literalAll: Group[] = [];
  for (let i = 0; i < literalWindows.length; i++) {
    const next = place(literalAll, literalWindows[i]!, i);
    if (!next) break;
    literalAll = next;
  }
  // 语义的几处（不看字数）：照分数从高到低，片段是它的第一条到最后一条，她的回复块是那条加前后各 2 条；和字面
  // 任何一处挨着、重叠的不列（只列在字面里），往后取下一个
  const semanticWindows: Array<{ start: number; end: number }> = [];
  let semanticAll: Group[] = [];
  for (const chunk of ranked) {
    const window = chunk.assistant
      ? windowOf(chunk.first)
      : { start: chunk.first, end: chunk.last };
    if (literalAll.some((group) => touches(group, window))) continue;
    const next = place(semanticAll, window, semanticWindows.length);
    if (!next) break;
    semanticWindows.push(window);
    semanticAll = next;
  }

  const head = [
    headLine,
    ...(span.earliest !== undefined && span.latest !== undefined
      ? [texts.range(span.earliest, span.latest, restOf(ctx))]
      : []),
    ...(semantic.ok ? [] : [texts.noSemantic]),
  ];
  const render = (literal: readonly Group[], similar: readonly Group[], hidden = 0) => {
    const literalParts = literal.map(rowsOf);
    const similarParts = similar.map(rowsOf);
    const name = namerFor([...literalParts.flat(), ...similarParts.flat()]);
    return [
      ...head,
      '',
      texts.literal(literal.length),
      ...literalParts.flatMap((rows) => ['', ...rowsText(rows, name)]),
      ...(semantic.ok
        ? [
            '',
            texts.semantic(similar.length),
            ...similarParts.flatMap((rows) => ['', ...rowsText(rows, name)]),
          ]
        : []),
      ...(hidden > 0 ? ['', texts.tooLong(hidden)] : []),
    ].join('\n');
  };
  // 末尾「结果过长」那一句也要放得下
  const budget = resultChars - charsOf(`\n\n${texts.tooLong(hitCap)}`);

  // 一次 4000 字两类合算：先放字面的，再放语义的，照上面的先后一处一处并进去，放不下就停；没列出的处数两类合计
  // （并进已列出的那几处的不算）
  const fit = (
    windows: ReadonlyArray<{ start: number; end: number }>,
    all: readonly Group[],
    shown: (groups: readonly Group[]) => string,
  ): { groups: Group[]; hidden: number } => {
    let groups: Group[] = [];
    for (let i = 0; i < windows.length; i++) {
      const next = place(groups, windows[i]!, i);
      if (!next) break;
      if (charsOf(shown(next)) > budget) {
        const hidden = all.filter((group) => !groups.some((kept) => touches(kept, group)));
        return { groups, hidden: hidden.length };
      }
      groups = next;
    }
    return { groups, hidden: 0 };
  };
  const literal = fit(literalWindows, literalAll, (groups) => render(groups, []));
  const similar =
    literal.hidden > 0
      ? { groups: [], hidden: semanticAll.length }
      : fit(semanticWindows, semanticAll, (groups) => render(literal.groups, groups));
  const hidden = literal.hidden + similar.hidden;
  log({
    literal: literal.groups.length,
    semanticGroups: similar.groups.length,
    ...(hidden > 0 ? { hidden } : {}),
  });
  return render(literal.groups, similar.groups, hidden);
}

/** read_history 的序号或时间：一串数字是序号 */
type Position = { seq: number } | { time: TimeSpan };

function parsePosition(
  value: string | number | undefined,
  param: 'from' | 'to',
): Position | undefined {
  if (value === undefined) return undefined;
  if (typeof value === 'number') return { seq: value };
  const text = value.trim();
  if (text === '') return undefined;
  if (/^\d+$/.test(text)) return { seq: Number(text) };
  const time = parseTime(text);
  if (!time) throw new ToolError(errors.timeFormat(param));
  return { time };
}

async function read(
  deps: HistoryToolDeps,
  input: {
    around?: number;
    from?: string | number;
    to?: string | number;
    author?: string;
    limit?: number;
  },
  ctx: ToolContext,
): Promise<string> {
  const scope = await scopeOf(deps, ctx);
  const from = parsePosition(input.from, 'from');
  const to = parsePosition(input.to, 'to');
  if (input.around === undefined && !from && !to) throw new ToolError(errors.noPosition);
  if (input.around !== undefined && (from || to)) throw new ToolError(errors.aroundAlone);
  if (from && to) {
    const inverted =
      'seq' in from && 'seq' in to
        ? from.seq > to.seq
        : 'time' in from && 'time' in to && from.time.start >= to.time.end;
    if (inverted) throw new ToolError(errors.order);
  }
  const { reader, conversationId, segment } = scope;
  const span = reader.span(conversationId, segment);
  if (span.firstSeq === undefined) return texts.nothingEarlier;
  for (const position of [from, to]) {
    if (position && 'seq' in position && position.seq >= segment) {
      throw new ToolError(errors.outOfRange(position.seq));
    }
  }
  const author = authorFilter(scope, given(input.author));
  const limit = input.limit ?? 30;
  const full = limit === 1;
  const rest = `${restOf(ctx)}。`;
  const by: RowFilter = author ? { author } : {};
  const rows = (filter: RowFilter, order: 'asc' | 'desc', count?: number) =>
    reader.rows(conversationId, { ...by, ...filter }, order, count);
  /** 某个序号之后（不含）到当前段之前还有没有（照 author 筛） */
  const anyAfter = (seq: number) => rows({ from: seq + 1, before: segment }, 'asc', 1).length > 0;

  const render = (shown: readonly HistoryRow[], tail: string[]) => {
    const name = namerFor(shown);
    const build = (maxChars?: number) =>
      [
        headLine,
        '',
        ...rowsText(shown, name, {
          full,
          dayBreak: true,
          ...(maxChars === undefined ? {} : { maxChars }),
        }),
        ...(tail.length > 0 ? ['', tail.join('')] : []),
      ].join('\n');
    const text = build();
    const over = charsOf(text) - resultChars;
    if (!full || over <= 0 || shown.length !== 1) return text;
    // 只读一条、给全文时也超过 4000 字：这一条截到整个结果放得下
    return build(charsOf(lineOf(shown[0]!, name, { full })) - over);
  };

  if (input.around !== undefined) {
    const center = input.around;
    if (center < span.firstSeq || center >= segment) throw new ToolError(errors.outOfRange(center));
    const beforeCount = Math.floor((limit - 1) / 2);
    const afterCount = limit - 1 - beforeCount;
    const before = rows({ before: center }, 'desc', beforeCount + 1);
    const self = rows({ from: center, before: center + 1 }, 'asc');
    const after = rows({ from: center + 1, before: segment }, 'asc', afterCount + 1);
    let earlier = before.slice(0, beforeCount).reverse();
    let later = after.slice(0, afterCount);
    let moreBefore = before.length > beforeCount;
    let moreAfter = after.length > afterCount;
    const tail = () => {
      const shown = [...earlier, ...self, ...later];
      const first = shown[0]!;
      const last = shown.at(-1)!;
      return [
        moreBefore ? texts.moreBefore(first.seq - 1) : texts.noneEarlier,
        moreAfter ? texts.moreAfter(last.seq + 1) : rest,
      ];
    };
    if (earlier.length + self.length + later.length === 0) return texts.emptyRange;
    // 超过 4000 字：两头轮流少给一条（先少后面的）
    let text = render([...earlier, ...self, ...later], tail());
    let trimLater = true;
    while (charsOf(text) > resultChars && earlier.length + later.length > 0) {
      if ((trimLater && later.length > 0) || earlier.length === 0) {
        later = later.slice(0, -1);
        moreAfter = true;
      } else {
        earlier = earlier.slice(1);
        moreBefore = true;
      }
      trimLater = !trimLater;
      text = render([...earlier, ...self, ...later], tail());
    }
    return text;
  }

  const range: RowFilter = {
    ...(from && 'seq' in from ? { from: from.seq } : {}),
    ...(from && 'time' in from ? { since: from.time.start } : {}),
    before: to && 'seq' in to ? to.seq + 1 : segment,
    ...(to && 'time' in to ? { until: to.time.end } : {}),
  };

  if (!from) {
    // 只填 to：to 之前最近的 limit 条
    const found = rows(range, 'desc', limit + 1);
    let shown = found.slice(0, limit).reverse();
    if (shown.length === 0) return texts.emptyRange;
    let more = found.length > limit;
    const tail = () => [
      more ? texts.moreBefore(shown[0]!.seq - 1) : texts.noneEarlier,
      ...(anyAfter(shown.at(-1)!.seq) ? [] : [rest]),
    ];
    let text = render(shown, tail());
    while (charsOf(text) > resultChars && shown.length > 1) {
      shown = shown.slice(1);
      more = true;
      text = render(shown, tail());
    }
    return text;
  }

  // 填了 from（可能也填了 to）：由早到晚，超过 limit 时给前面的
  let shown = rows(range, 'asc', limit);
  if (shown.length === 0) return texts.emptyRange;
  const total = reader.count(conversationId, { ...by, ...range });
  const tail = () => {
    const last = shown.at(-1)!;
    const hidden = total - shown.length;
    if (hidden > 0) return [texts.moreInRange(hidden, last.seq + 1)];
    return anyAfter(last.seq) ? [] : [rest];
  };
  let text = render(shown, tail());
  while (charsOf(text) > resultChars && shown.length > 1) {
    shown = shown.slice(0, -1);
    text = render(shown, tail());
  }
  return text;
}

/**
 * 检索的界面摘要（strings.md）：query 加找到的处数（字面、语义合计，含太长没列出的）；没有结果时写「未找到」；
 * 还没有结果、出错时只写 query
 */
export function searchSummary(query: string, output: unknown): string {
  const text = query.trim();
  if (typeof output !== 'string') return text;
  const counted = [
    ...output.matchAll(/^(?:字面|语义) (\d+) 处$/gm),
    // 只认末尾那一行：消息原文里也可能有这几个字
    ...output.matchAll(/^结果过长，另有 (\d+) 处未列出；/gm),
  ];
  const groups = counted.reduce((sum, match) => sum + Number(match[1]), 0);
  return groups > 0 ? `${text} · ${groups} 处` : `${text} · 未找到`;
}

/**
 * 读取的界面摘要（strings.md）：范围加列出的条数（范围里没有消息时 0）；还没有结果、出错时只写范围。范围：
 * 「序号 {around} 前后」「{from} 起」「{from} 至 {to}」「{to} 止」，序号写「序号 {n}」（两头都是序号时只写一次），
 * 时间照她填的
 */
export function readSummary(
  input: { around?: number; from?: string | number; to?: string | number },
  output: unknown,
): string | undefined {
  const text = (value: string | number | undefined) =>
    value === undefined ? undefined : String(value).trim() || undefined;
  const isSeq = (value: string) => /^\d+$/.test(value);
  const label = (value: string) => (isSeq(value) ? `序号 ${value}` : value);
  const around = text(input.around);
  const from = text(input.from);
  const to = text(input.to);
  const range =
    around !== undefined
      ? `序号 ${around} 前后`
      : from !== undefined && to !== undefined
        ? isSeq(from) && isSeq(to)
          ? `序号 ${from} 至 ${to}`
          : `${label(from)} 至 ${label(to)}`
        : from !== undefined
          ? `${label(from)} 起`
          : to !== undefined
            ? `${label(to)} 止`
            : undefined;
  if (range === undefined || typeof output !== 'string') return range;
  const rows = output.split('\n').filter((line) => /^\[\d+\] /.test(line)).length;
  return `${range} · ${rows} 条`;
}

const resultLimit = z.number().int().min(1).max(10).optional();

const searchInput = z.object({
  query: z.string().describe('检索内容，如「爬山 香山」「谁推荐过吃辣的餐馆」'),
  from: z
    .string()
    .optional()
    .describe('仅检索此时间之后的消息，如 2026-12-03 或 2026-12-03 21:00；可选'),
  to: z.string().optional().describe('仅检索此时间之前的消息，格式同 from；可选'),
  author: z
    .string()
    .optional()
    .describe('仅检索此人的消息，填写名字或 uid，填「你」表示你的回复；可选'),
  limit: resultLimit.describe('每类结果的数量，1 到 10，默认为 10'),
});

/** 没有配语义检索时换上的说明和参数 */
const literalOnly = {
  description: searchDescription(false),
  input: searchInput.extend({
    query: z.string().describe('检索内容，如「爬山 香山」'),
    limit: resultLimit.describe('结果的数量，1 到 10，默认为 10'),
  }),
};

/** 设置里没有配语义检索时用的清单：search_history 换说明和参数，执行照旧；别的工具原样 */
export const withLiteralSearch = (tools: readonly InstalledTool[]): readonly InstalledTool[] =>
  tools.map((tool) =>
    tool.definition.name === searchHistoryName
      ? { ...tool, definition: { ...tool.definition, ...literalOnly } }
      : tool,
  );

/** 两个工具；给的是取值函数：工具在服务启动时就要装配，执行时才取。没有配语义检索时另换一份，见 withLiteralSearch */
export function createHistoryTools(deps: () => HistoryToolDeps): ToolDefinition[] {
  return [
    defineTool({
      name: searchHistoryName,
      title: '检索历史消息',
      description: searchDescription(true),
      input: searchInput,
      history: 'omit',
      summary: ({ input, output }) => searchSummary(input.query, output),
      execute: (input, ctx) => search(deps(), input, ctx),
    }),
    defineTool({
      name: readHistoryName,
      title: '读取历史消息',
      description: readDescription,
      input: z.object({
        around: z
          .number()
          .int()
          .optional()
          .describe('读取此序号前后的消息；填写后不可再填写 from、to；可选'),
        from: z
          .union([z.string(), z.number().int()])
          .optional()
          .describe(
            '从此处开始读取。填写序号，如 38412；或时间，如 2026-12-03 或 2026-12-03 21:00；可选',
          ),
        to: z
          .union([z.string(), z.number().int()])
          .optional()
          .describe('读取到此处为止，格式同 from；可选'),
        author: z
          .string()
          .optional()
          .describe('仅读取此人的消息，填写名字或 uid，填「你」表示你的回复；可选'),
        limit: z
          .number()
          .int()
          .min(1)
          .max(100)
          .optional()
          .describe('读取的消息数，1 到 100，默认为 30'),
      }),
      history: 'omit',
      summary: ({ input, output }) => readSummary(input, output),
      execute: (input, ctx) => read(deps(), input, ctx),
    }),
  ];
}
