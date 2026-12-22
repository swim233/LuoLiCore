import type { StatsDay, StatsHistory, TodaySummary } from '../model/types';
import { share, shareTokens } from './today-preset';

/* 开发模式：过去各天的汇总（数据统计的 7 天、30 天、90 天、全部）。固定的数，不随机：默认连今天一共 52 天，头一个月少、后来多，中间空 5 天，20 个会话，另有几个只有 token、没有回复的（QUIET）。
   地址上的 ?history= 换别的情况：0（今天以前没有记录）、3、400（连今天一共几天）、fail（取不到）。只在开发模式里用。 */

/** 连今天一共几天 */
const DEFAULT_DAYS = 52;
export function historyParam(search = location.search): number | 'fail' {
  const v = new URLSearchParams(search).get('history');
  if (v === 'fail') return 'fail';
  const n = Number(v);
  return v !== null && Number.isInteger(n) && n >= 0 ? n : DEFAULT_DAYS;
}

/** 没有调用的日子（从有记录的第一天数） */
const EMPTY = new Set([6, 10, 11, 12, 13]);
/** 补到 20 个会话用的名字 */
const NAMES = [
  '考研互助组',
  '晨跑打卡',
  '摄影后期',
  '家庭群',
  '桌游之夜',
  '单词打卡',
  '周报提醒',
  '猫咪观察',
  '咖啡豆交换',
  '阳台种菜',
  '观鸟记录',
  '旧书漂流',
  '周末食堂',
  '骑行路线',
  '追剧小组',
  '手帐分享',
  '夜读',
  '露营清单',
  '面试经验',
  '植物急诊',
];
/** 只有 token、从来没有回复的会话（只写过摘要、描述过图片），每隔几天有一次 */
const QUIET = ['旧图归档', '通知频道', '只收不发'];
/** 第 i 天、第 k 样东西的一个固定的 0～1 的数 */
const noise = (i: number, k: number) => {
  const x = Math.sin((i + 1) * 12.9898 + k * 78.233) * 43758.5453;
  return x - Math.floor(x);
};
/** 一天里各钟点的多少 */
const SHAPE = [2, 1, 1, 1, 0, 0, 0, 1, 2, 3, 3, 3, 4, 4, 4, 3, 3, 2, 3, 4, 5, 5, 4, 3];
/** 回复以外各种用途各占这一天的百分之几；worker 每三天有一天。生成标题的先是 0：面板上还没有它那一行 */
const OTHERS = { summary: 5, curate: 2, caption: 3, merge: 1, worker: 12, title: 0 } as const;

const pad = (n: number) => String(n).padStart(2, '0');
function dateBefore(today: string, back: number): string {
  const [y, m, d] = today.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d - back));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

const tokens = (calls: number, i: number) => {
  const hit = Math.round(calls * (5200 + noise(i, 2) * 5000));
  const miss = Math.round(calls * (2400 + noise(i, 3) * 2600));
  return {
    inputTokens: hit + miss,
    cacheReadTokens: hit,
    outputTokens: Math.round(calls * (190 + noise(i, 4) * 180)),
  };
};
const scaled = (t: ReturnType<typeof tokens>, pct: number) => ({
  inputTokens: Math.floor((t.inputTokens * pct) / 100),
  cacheReadTokens: Math.floor((t.cacheReadTokens * pct) / 100),
  outputTokens: Math.floor((t.outputTokens * pct) / 100),
});

export function mockHistory(
  today: TodaySummary,
  convs: ReadonlyArray<{ id: string; title?: string }>,
  total: number,
): StatsHistory {
  const conversations = Array.from({ length: 20 }, (_, i) =>
    convs[i]
      ? { id: convs[i].id, title: convs[i].title ?? NAMES[i] }
      : { id: `old-${i}`, title: NAMES[i] },
  );
  const quietFrom = conversations.length;
  conversations.push(...QUIET.map((title, i) => ({ id: `quiet-${i}`, title })));
  const days: StatsDay[] = [];
  for (let i = 0; i < total - 1; i++) {
    if (total > 14 && EMPTY.has(i)) continue;
    const busy = i < 30 && total > 14 ? 9 : 42;
    const replies = Math.max(1, Math.round(busy * (0.25 + noise(i, 1) * 1.5)));
    const failed = noise(i, 5) < 0.5 ? Math.round(replies * noise(i, 6) * 0.12) : 0;
    const all = tokens(replies, i);
    const summary = scaled(all, OTHERS.summary),
      curate = scaled(all, OTHERS.curate),
      caption = scaled(all, OTHERS.caption),
      merge = scaled(all, OTHERS.merge),
      worker = scaled(all, i % 3 === 0 ? OTHERS.worker : 0),
      title = scaled(all, OTHERS.title);
    const reply = scaled(all, 100 - 11);
    const average = 2600 + noise(i, 7) * 3200;
    /* 会话：靠前的分得多 */
    const count = Math.min(replies, 2 + Math.floor(noise(i, 8) * 9));
    const weights = Array.from({ length: count }, (_, k) => 1 / (k + 1.4));
    const sum = weights.reduce((a, b) => a + b, 0);
    let left = replies;
    const per = weights.map((w, k): [number, number] => {
      const n =
        k === count - 1 ? left : Math.min(left, Math.max(1, Math.round((replies * w) / sum)));
      left -= n;
      return [(k + (k > 3 ? Math.floor(noise(i, 9) * 12) : 0)) % 20, n];
    });
    const sumOf = (k: keyof typeof reply) =>
      reply[k] + summary[k] + curate[k] + caption[k] + merge[k] + worker[k] + title[k];
    const used = {
      inputTokens: sumOf('inputTokens'),
      cacheReadTokens: sumOf('cacheReadTokens'),
      outputTokens: sumOf('outputTokens'),
    };
    /* 各会话的 token：大致跟着回复数，每个会话一次回复用多少不一样；加起来正好是这一天的总数 */
    const talked = per.filter(([, n]) => n > 0);
    const quiet = QUIET.flatMap((_, q) => (i % 4 === q ? [quietFrom + q] : []));
    const rows = [
      ...talked.map(([c, n]) => ({ c, n, weight: n * (0.6 + noise(c, 12)) })),
      ...quiet.map((c) => ({ c, n: 0, weight: 0.5 + noise(i, 13) })),
    ];
    const own = shareTokens(
      used,
      rows.map((r) => r.weight),
    );
    const day: StatsDay = {
      date: dateBefore(today.date, total - 1 - i),
      replies,
      failedReplies: failed,
      tokensByPurpose: { reply, summary, curate, caption, merge, worker, title },
      replyTiming: {
        replies,
        totalMs: Math.round(replies * average),
        maxMs: Math.round(average * (3 + noise(i, 10) * 9)),
        firstOutputReplies: replies,
        firstOutputTotalMs: Math.round(replies * average * 0.3),
      },
      conversations: rows.map(({ c, n }, k) => [
        c,
        n,
        own[k].inputTokens,
        own[k].cacheReadTokens,
        own[k].outputTokens,
      ]),
    };
    if (total - 1 - i <= 10) {
      const weight = SHAPE.map((v, h) => v * (0.3 + noise(i * 24 + h, 11) * 1.4));
      const all24 = weight.reduce((a, b) => a + b, 0);
      /* 按钟点累计着取整，24 项加起来正好是这一天的数 */
      const split = (n: number) => {
        let acc = 0;
        return weight.map((w) => {
          const before = Math.round((n * acc) / all24);
          acc += w;
          return Math.round((n * acc) / all24) - before;
        });
      };
      const input = split(used.inputTokens),
        cache = split(used.cacheReadTokens),
        output = split(used.outputTokens);
      day.hours = {
        replies: split(replies),
        tokens: input.map((n, h) => ({
          inputTokens: n,
          cacheReadTokens: cache[h],
          outputTokens: output[h],
        })),
      };
    }
    days.push(day);
  }
  return {
    date: today.date,
    timeZone: today.timeZone,
    callsBeforeToday: today.callsBeforeToday,
    ...(days[0] ? { firstDate: days[0].date } : {}),
    conversations,
    days,
  };
}

/** ?rank=skew：前两个会话占了九成多，别的都很小（真实数据常见的样子） */
export const skewParam = (search = location.search) =>
  new URLSearchParams(search).get('rank') === 'skew';

type Amounts = Pick<
  TodaySummary['conversations'][number],
  'replies' | 'inputTokens' | 'cacheReadTokens' | 'outputTokens'
>;
/** 把一批会话的回复数和 token 重新分：top 里的两个拿 62% 和 31%，别的平分剩下的 7%。总数不变；原来没有回复的还是没有 */
function skewed(rows: readonly Amounts[], top: readonly number[]): Amounts[] {
  const rest = Math.max(1, rows.length - top.length);
  const weight = (i: number) => (i === top[0] ? 62 : i === top[1] ? 31 : 7 / rest);
  const sum = (k: keyof Amounts) => rows.reduce((a, r) => a + r[k], 0);
  const replies = share(
    sum('replies'),
    rows.map((r, i) => (r.replies || top.includes(i) ? weight(i) : 0)),
  );
  const tokens = shareTokens(
    {
      inputTokens: sum('inputTokens'),
      cacheReadTokens: sum('cacheReadTokens'),
      outputTokens: sum('outputTokens'),
    },
    rows.map((_, i) => weight(i)),
  );
  return rows.map((_, i) => ({ replies: replies[i], ...tokens[i] }));
}

/** 今天那份：ids 是拿大头的两个会话 */
export function skewToday(t: TodaySummary, ids: readonly string[]): TodaySummary {
  const top = ids.map((id) => t.conversations.findIndex((c) => c.id === id));
  if (top.some((i) => i < 0)) return t;
  const amounts = skewed(t.conversations, top);
  return {
    ...t,
    conversations: t.conversations
      .map((c, i) => ({ ...c, ...amounts[i] }))
      .sort((a, b) => b.replies - a.replies),
  };
}

/** 历史：拿大头的是 conversations 里的头两个 */
export function skewHistory(h: StatsHistory): StatsHistory {
  return {
    ...h,
    days: h.days.map((d) => {
      const rows = [...d.conversations];
      for (const i of [0, 1]) if (!rows.some(([c]) => c === i)) rows.push([i, 0, 0, 0, 0]);
      const amounts = skewed(
        rows.map(([, replies, inputTokens, cacheReadTokens, outputTokens]) => ({
          replies,
          inputTokens,
          cacheReadTokens,
          outputTokens,
        })),
        [0, 1].map((i) => rows.findIndex(([c]) => c === i)),
      );
      return {
        ...d,
        conversations: rows.map(([c], i): StatsDay['conversations'][number] => [
          c,
          amounts[i].replies,
          amounts[i].inputTokens,
          amounts[i].cacheReadTokens,
          amounts[i].outputTokens,
        ]),
      };
    }),
  };
}
