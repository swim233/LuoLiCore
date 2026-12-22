import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import type { HistoryRow } from './rows.js';
import { openSearchDb, schemaVersion, type RowFilter, type SearchDb } from './search-db.js';
import { matchQueryOf, termsOf } from './terms.js';

const dirs: string[] = [];
const opened: SearchDb[] = [];
afterEach(() => {
  for (const db of opened.splice(0)) db.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function tempPath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'luoli-search-'));
  dirs.push(dir);
  return join(dir, 'search.db');
}
function open(path = tempPath()): SearchDb {
  const db = openSearchDb(path);
  opened.push(db);
  return db;
}

function row(
  conversationId: string,
  seq: number,
  text: string,
  extra: Partial<HistoryRow> = {},
): HistoryRow {
  return {
    conversationId,
    messageId: `${conversationId}-${seq}`,
    seq,
    at: 1_000 * seq,
    kind: 'user',
    text,
    ...extra,
  };
}

/** 只查一个词：序号小于 before（不给时不限）的行里，文字里出现这个词的，最新的在前，最多 limit 条 */
function find(
  db: SearchDb,
  conversationId: string,
  word: string,
  { before, limit }: { before?: number; limit: number },
): HistoryRow[] {
  return db
    .search(conversationId, [word], before === undefined ? {} : { before }, limit)
    .map(({ row: found }) => found);
}

/** 固定种子的随机数（mulberry32） */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 混合语料：中文的词和单字、英文（大小写混着）、数字、时间、网址、标点、表情、全角字、假名、谚文 */
function corpus(next: () => number, count: number): string[] {
  const pick = <T>(items: readonly T[]) => items[Math.floor(next() * items.length)]!;
  const pieces = [
    '女朋友',
    '朋友',
    '爬山',
    '香山',
    '周六',
    '地铁站',
    '吃饭',
    '火锅',
    '谁推荐',
    '餐馆',
    '新赛季',
    '今晚',
    '山',
    '女',
    '友',
    '吃',
    '的',
    '了',
    '去',
    '看',
    'B站',
    'b站',
    '番剧',
    '东京',
    'カー',
    'ラーメン',
    'ひらがな',
    '한국어',
    '안녕',
    'GitHub',
    'github',
    'GITHUB',
    'TypeScript',
    'typescript',
    'iPhone',
    'hello',
    'Hello',
    'world',
    'ithub',
    'example.com',
    'https://example.com/abc?x=1',
    'b23.tv/AbC',
    '22:00',
    '21:30',
    '2026-12-03',
    '42',
    '007',
    '3.14',
    'v2',
    'C++',
    'a_b',
    '100%',
    'C:\\temp',
    '#tag',
    '@ming',
    '，',
    '。',
    '！',
    '？',
    '、',
    '「',
    '」',
    '…',
    ',',
    '.',
    '!',
    '?',
    ':',
    '/',
    '-',
    '(',
    ')',
    '😂',
    '🙂',
    '👍',
    'café',
    'CAFÉ',
    'ｘ',
    '２２',
    '⺀',
    '㈠',
    'ー',
    '々',
    ' ',
    ' ',
    '\n',
  ];
  return Array.from({ length: count }, () => {
    const length = 1 + Math.floor(next() * 12);
    return Array.from({ length }, () => pick(pieces)).join('');
  });
}

const asciiLower = (text: string) => text.replace(/[A-Z]/g, (c) => c.toLowerCase());

/** 逐条暴力比对：序号小于 before 的、文字里出现这个词（只折 A–Z）的，最新的在前，取前 limit 条 */
function bruteForce(
  rows: HistoryRow[],
  word: string,
  before: number | undefined,
  limit: number,
): number[] {
  return rows
    .filter(
      (r) =>
        (before === undefined || r.seq < before) && asciiLower(r.text).includes(asciiLower(word)),
    )
    .map((r) => r.seq)
    .sort((a, b) => b - a)
    .slice(0, limit);
}

// 逐字核对切出的字和交给全文索引的条件，是有意的绊线：这两样变了，已有的索引就和新的切法对不上，schemaVersion 要
// 跟着加一（见 terms.ts 开头）。查出的结果对不对由下面两条随机语料的用例保证
describe('切字', () => {
  it('汉字类的一串切成相邻两字一组，只有一个字时就是它；前后加空格，其余原样', () => {
    expect(termsOf('女朋友')).toBe(' 女朋 朋友 ');
    expect(termsOf('去B站看看 GitHub')).toBe(' 去 B 站看 看看  GitHub');
    expect(termsOf('ラーメン한국어')).toBe(' ラー ーメ メン ン한 한국 국어 ');
  });

  it('交给全文索引的条件：两字以上的汉字按短语；前面挨着分隔的英文按整词或前缀；取不出时没有', () => {
    expect(matchQueryOf('女朋友')).toBe('"女朋 朋友"');
    expect(matchQueryOf('example.com/abc')).toBe('"com" AND "abc"*');
    expect(matchQueryOf('iphone手机壳')).toBe('"手机 机壳"');
    expect(matchQueryOf('22:00')).toBe('"00"*');
    for (const word of ['山', 'github', 'ithu', 'b站', 'café', '😂', '', '  ']) {
      expect(matchQueryOf(word)).toBeUndefined();
    }
  });
});

/** 逐条认一个词是谁：有这个 uid 的消息时就是这个 uid，不然是用过这个名字的人（原样比）；给出一行是不是这个人说的 */
function bruteSaidBy(
  rows: HistoryRow[],
  word: string,
  before = Infinity,
): (row: HistoryRow) => boolean {
  const past = rows.filter((r) => r.seq < before && r.author !== undefined);
  if (past.some((r) => r.author!.uid === word)) return (r) => r.author?.uid === word;
  const uids = past.filter((r) => r.author!.name === word).map((r) => r.author!.uid);
  return ({ author }) =>
    author !== undefined &&
    (author.uid === undefined ? author.name === word : uids.includes(author.uid));
}

/**
 * 逐条暴力比对几个词（只折 A–Z，重复的算一个）：照 filter 筛，文字里至少出现一个；对得上的（出现在文字里，或是这个人
 * 说的）多的在前，再是文字里出现得多的、新的在前，取前 limit 条
 */
function bruteRanked(
  rows: HistoryRow[],
  words: readonly string[],
  filter: RowFilter,
  limit: number,
): Array<[number, number]> {
  const needles = [...new Set(words.map(asciiLower))].map((needle) => ({
    needle,
    saidBy: words
      .filter((word) => asciiLower(word) === needle)
      .map((word) => bruteSaidBy(rows, word, filter.before)),
  }));
  const { author } = filter;
  return rows
    .filter(
      (r) =>
        r.seq >= (filter.from ?? 0) &&
        (filter.before === undefined || r.seq < filter.before) &&
        (filter.since === undefined || (r.at !== undefined && r.at >= filter.since)) &&
        (filter.until === undefined || (r.at !== undefined && r.at < filter.until)) &&
        (author === undefined ||
          (author === 'assistant'
            ? r.kind === 'assistant'
            : r.author?.uid !== undefined
              ? author.uids.includes(r.author.uid)
              : r.author !== undefined && author.names.includes(r.author.name))),
    )
    .map((r) => {
      const inText = needles.filter(({ needle }) => asciiLower(r.text).includes(needle));
      const matched = needles.filter(
        (one) => inText.includes(one) || one.saidBy.some((said) => said(r)),
      );
      return { seq: r.seq, matched: matched.length, inText: inText.length };
    })
    .filter(({ inText }) => inText > 0)
    .sort((a, b) => b.matched - a.matched || b.inText - a.inText || b.seq - a.seq)
    .slice(0, limit)
    .map(({ seq, matched }) => [seq, matched]);
}

describe('search.db', () => {
  it('找含某个词的消息：和逐条暴力比对的结果一模一样（随机的混合语料、各种词）；序号上限、条数上限、最新的在前', () => {
    const next = random(20261218);
    const db = open();
    const texts = corpus(next, 3000);
    const rows: HistoryRow[] = texts.map((text, i) => row('c1', i + 1, text));
    // 另一个会话用同样的字：查找不越过会话
    const other = texts.slice(0, 500).map((text, i) => row('c2', i + 1, text));
    db.transaction(() => {
      for (const r of [...rows, ...other]) db.put(r);
    });

    const words = [
      '女朋友',
      '朋友',
      '爬山',
      '香山',
      '地铁站',
      '谁推荐过',
      '山',
      '女',
      '的',
      'B站',
      'b站',
      '站番',
      'ラーメン',
      'ー',
      'ーメ',
      '한국',
      '국',
      'github',
      'GitHub',
      'GITHUB',
      'ithu',
      'hub',
      'Script',
      'typescript',
      'iphone',
      'example.com',
      'com/abc',
      '.com/',
      'https://example.com',
      'b23.tv/abc',
      '22:00',
      ':00',
      '00',
      '2026-12',
      '12-03',
      '3.14',
      'C++',
      'a_b',
      '#tag',
      '@ming',
      '，',
      '…',
      '😂',
      '😂👍',
      'café',
      'CAFÉ',
      'É',
      'ｘ',
      '２２',
      '⺀',
      '㈠',
      '々',
      '女朋 友',
      'hello world',
      'Helloworld',
      '不存在的词',
      'zzzz',
      'q',
      '\n',
      '',
    ];
    // 再从语料里随机截一批子串
    for (let i = 0; i < 200; i++) {
      const text = texts[Math.floor(next() * texts.length)]!;
      const chars = [...text];
      const start = Math.floor(next() * chars.length);
      words.push(chars.slice(start, start + 1 + Math.floor(next() * 6)).join(''));
    }

    for (const word of words) {
      for (const [before, limit] of [
        [undefined, 5],
        [undefined, 10_000],
        [1500, 20],
        [2, 10],
      ] as const) {
        const found = find(db, 'c1', word, { before, limit }).map((r) => r.seq);
        expect(found, `${JSON.stringify(word)} before ${before} limit ${limit}`).toEqual(
          bruteForce(rows, word, before, limit),
        );
      }
    }
    expect(find(db, 'c2', '女朋友', { limit: 10_000 }).every((r) => r.seq <= 500)).toBe(true);
    expect(find(db, 'nobody', '女朋友', { limit: 10 })).toEqual([]);
    expect(find(db, 'c1', '女朋友', { limit: 0 })).toEqual([]);
    expect(find(db, 'c1', '女朋友', { before: 1, limit: 10 })).toEqual([]);
  });

  it('检索几个词：和逐条暴力比对一样（对得上的词多的在前，再是文字里出现得多的、新的在前）；词里有人名、uid；按序号、时间、发言人筛；LIKE 的特殊字符照原样比', () => {
    const next = random(20261219);
    const db = open();
    // 有的消息提到人名
    const texts = corpus(next, 3000).map((text, i) =>
      i % 9 === 0
        ? `${text}小明`
        : i % 13 === 0
          ? `小红${text}`
          : i % 17 === 0
            ? `${text}TOM`
            : text,
    );
    const people: Array<HistoryRow['author']> = [
      { name: '小明', uid: '1001' },
      { name: '小明', uid: '1002' },
      { name: '小红', uid: '1003' },
      { name: '小明' },
      undefined,
      { name: 'Tom', uid: '1004' },
      { name: '阿明', uid: '1001' },
    ];
    const rows = texts.map((text, i) => {
      const author = people[i % people.length];
      return row('c1', i + 1, text, author ? { author } : { kind: 'assistant' });
    });
    db.transaction(() => {
      for (const r of rows) db.put(r);
    });

    const queries: string[][] = [
      ['女朋友', '爬山'],
      ['GitHub', 'github'],
      ['GITHUB', 'hello', 'World'],
      ['山', '的', 'B站'],
      ['%', '_', '\\'],
      ['a_b', '100%', 'C:\\temp'],
      ['a%b', 'a\\_b'],
      ['.com/', '22:00', 'example.com', '😂', 'ー'],
      ['不存在的词', 'zzzz'],
      ['女朋友'],
      ['%'],
      ['小明', '爬山'],
      ['爬山', '小红', '女朋友', '小明'],
      ['阿明', '山'],
      ['1001', '山', 'GitHub'],
      ['1001', '小明', '的'],
      ['Tom', '山'],
      ['tom', '山'],
      ['tom', '山', 'Tom'],
      ['小明'],
      ['Tom', 'TOM'],
      ['小明', '不存在的词'],
      ['阿明', '不存在的词'],
      ['小明', '小红'],
    ];
    const pieces = [
      '女朋友',
      '爬山',
      '香山',
      '山',
      'GitHub',
      'hello',
      '22:00',
      'example.com',
      '的',
      'ラーメン',
      '小红',
      'Tom',
    ];
    for (let i = 0; i < 40; i++) {
      const count = 2 + Math.floor(next() * 4);
      queries.push(
        Array.from({ length: count }, () => {
          if (next() < 0.5) return pieces[Math.floor(next() * pieces.length)]!;
          const chars = [...texts[Math.floor(next() * texts.length)]!];
          const start = Math.floor(next() * chars.length);
          return chars.slice(start, start + 1 + Math.floor(next() * 4)).join('');
        }),
      );
    }
    const filters: RowFilter[] = [
      {},
      { from: 100, before: 2000 },
      { since: 500_000, until: 1_500_000 },
      { author: 'assistant' },
      { author: { uids: ['1001', '1002'], names: ['小明'] } },
      { author: { uids: ['1003'], names: [] }, before: 2500 },
      { before: 3 },
    ];
    for (const words of queries) {
      for (const filter of filters) {
        for (const limit of [7, 10_000]) {
          const found = db
            .search('c1', words, filter, limit)
            .map(({ row: r, matched }) => [r.seq, matched]);
          expect(
            found,
            `${JSON.stringify(words)} ${JSON.stringify(filter)} limit ${limit}`,
          ).toEqual(bruteRanked(rows, words, filter, limit));
        }
      }
    }
    expect(db.search('c1', [], {}, 10)).toEqual([]);
    expect(db.search('nobody', ['女朋友'], {}, 10)).toEqual([]);
  });

  it('按序号、时间、发言人取行和数行；一段的头尾和最早、最晚的时间；认发言人', () => {
    const db = open();
    const people: Array<HistoryRow['author']> = [
      { name: '小明', uid: '1' },
      { name: '明哥', uid: '1' },
      { name: '小明', uid: '2' },
      { name: '小明' },
      undefined,
    ];
    db.transaction(() => {
      for (let seq = 1; seq <= 20; seq++) {
        const author = people[seq % people.length];
        // 第 7 条没有时间；时间不按序号的先后
        const at = seq === 7 ? undefined : 1_000 * (seq === 3 ? 50 : seq);
        db.put(
          row('c1', seq, `第${seq}条`, { ...(author ? { author } : { kind: 'assistant' }), at }),
        );
      }
    });
    const seqs = (rows: HistoryRow[]) => rows.map((r) => r.seq);

    expect(seqs(db.rows('c1', { from: 5, before: 9 }, 'asc'))).toEqual([5, 6, 7, 8]);
    expect(seqs(db.rows('c1', { from: 5, before: 9 }, 'desc', 2))).toEqual([8, 7]);
    expect(seqs(db.rows('c1', { since: 4_000, until: 9_000 }, 'asc'))).toEqual([4, 5, 6, 8]);
    expect(seqs(db.rows('c1', { author: 'assistant' }, 'asc'))).toEqual([4, 9, 14, 19]);
    expect(db.count('c1', { author: { uids: ['1'], names: [] } })).toBe(8);
    expect(db.count('c1', {})).toBe(20);
    expect(db.count('nobody', {})).toBe(0);

    expect(db.span('c1', 15)).toEqual({
      firstSeq: 1,
      lastSeq: 14,
      earliest: 1_000,
      latest: 50_000,
    });
    expect(db.span('c1', 1)).toEqual({});
    expect(db.span('nobody', 15)).toEqual({});

    // 先按 uid；再按名字：用过这个名字的 uid，加上没有 uid、用这个名字的
    expect(db.author('c1', '1', 21)).toEqual({ uids: ['1'], names: [] });
    expect(db.author('c1', '小明', 21)).toEqual({
      uids: expect.arrayContaining(['1', '2']),
      names: ['小明'],
    });
    expect(db.author('c1', '小明', 21)!.uids).toHaveLength(2);
    expect(db.author('c1', '明哥', 21)).toEqual({ uids: ['1'], names: [] });
    // 只看 before 之前的
    expect(db.author('c1', '2', 2)).toBeUndefined();
    expect(db.author('c1', '2', 3)).toEqual({ uids: ['2'], names: [] });
    expect(db.author('c1', '小张', 21)).toBeUndefined();
  });

  it('查到的行带着各列：时间、类别、事件、发言人、被回复者、转发的来源', () => {
    const db = open();
    const full: HistoryRow = {
      conversationId: 'c1',
      messageId: 'm9',
      seq: 9,
      at: Date.parse('2026-12-03T13:02:00.000Z'),
      kind: 'user',
      author: { name: '小红', uid: '1' },
      replyTo: { name: '洛璃', assistant: true },
      forwardFrom: '游戏资讯',
      text: '去哪座',
    };
    const event: HistoryRow = {
      conversationId: 'c1',
      messageId: 'm10',
      seq: 10,
      kind: 'event',
      event: { type: 'plugin', plugin: 'echo' },
      text: '来自插件 echo：去哪',
    };
    db.put(full);
    db.put(event);
    expect(find(db, 'c1', '去哪', { limit: 10 })).toEqual([event, full]);
    expect(db.row('c1', 9)).toEqual(full);
    expect(db.rows('c1', { from: 0 }, 'desc')).toEqual([event, full]);
  });

  it('增、改、删、重开以后全文索引和检索表逐行对得上；数得出各会话和全部已索引了多少条', () => {
    const path = tempPath();
    const db = open(path);
    db.transaction(() => {
      for (let seq = 1; seq <= 50; seq++) db.put(row('c1', seq, `第 ${seq} 条 女朋友 GitHub`));
      for (let seq = 1; seq <= 20; seq++) db.put(row('c2', seq, '朋友'));
    });
    db.check();
    db.put(row('c1', 3, '改成了 爬山'));
    db.put({ ...row('c1', 4, '第 4 条 女朋友 GitHub'), author: { name: '小明' } });
    db.remove('c1', 5);
    db.remove('c1', 999);
    db.check();
    expect(find(db, 'c1', '女朋友', { limit: 100 }).map((r) => r.seq)).not.toContain(3);
    expect(find(db, 'c1', '爬山', { limit: 100 }).map((r) => r.seq)).toEqual([3]);
    expect(db.indexed('c1')).toBe(49);
    expect(db.indexed('c2')).toBe(20);
    expect(db.indexed('nobody')).toBe(0);
    expect(db.indexed()).toBe(69);
    db.close();

    const reopened = open(path);
    reopened.check();
    expect(reopened.indexed()).toBe(69);
    expect(reopened.conversations()).toEqual(['c1', 'c2']);
    for (let seq = 1; seq <= 20; seq++) reopened.remove('c2', seq);
    reopened.forget('c2');
    reopened.forget('c1');
    expect(reopened.conversations()).toEqual(['c1']);
    reopened.check();
  });

  it('第一次写一个会话的那个事务回滚以后：再写它和别的会话，互相搜不到，同一个序号不互相盖', () => {
    const db = open();
    expect(() =>
      db.transaction(() => {
        db.put(row('甲', 1, '甲群的火锅'));
        throw new Error('写到一半');
      }),
    ).toThrow('写到一半');
    expect(db.conversations()).toEqual([]);
    expect(db.indexed()).toBe(0);

    db.put(row('甲', 1, '甲群的火锅'));
    db.put(row('甲', 2, '甲群的爬山'));
    db.put(row('乙', 2, '乙群的爬山'));
    db.put(row('乙', 3, '乙群的地铁'));
    expect(db.conversations().sort()).toEqual(['乙', '甲'].sort());
    const all = (conversationId: string) =>
      db.rows(conversationId, {}, 'asc').map(({ seq, text }) => [seq, text]);
    expect(all('甲')).toEqual([
      [1, '甲群的火锅'],
      [2, '甲群的爬山'],
    ]);
    expect(all('乙')).toEqual([
      [2, '乙群的爬山'],
      [3, '乙群的地铁'],
    ]);
    const texts = (conversationId: string, word: string) =>
      find(db, conversationId, word, { limit: 5 }).map(({ text }) => text);
    expect(texts('甲', '爬山')).toEqual(['甲群的爬山']);
    expect(texts('乙', '爬山')).toEqual(['乙群的爬山']);
    expect(texts('乙', '火锅')).toEqual([]);
    expect(texts('甲', '地铁')).toEqual([]);
    db.check();
  });

  it('把一段里的几块换成另几块，加到一半出错：删的也退回来，旧的块、向量、跳过的记录都在；之后照常能换', () => {
    const path = tempPath();
    const db = open(path);
    const chunk = (first: number, last: number) => ({
      first,
      last,
      assistant: false,
      hash: `${first}-${last}`,
    });
    const ranges = (conversationId: string) =>
      db.vectors.chunks(conversationId).map(({ first, last }) => [first, last]);
    db.vectors.replace('甲', 1, [], [chunk(1, 8), chunk(5, 12), chunk(13, 14)]);
    const [computed, skipped, kept] = db.vectors.chunks('甲').map(({ id }) => id);
    db.vectors.put(computed!, 'eg2', new Float32Array([1, 0]));
    db.vectors.put(kept!, 'eg2', new Float32Array([0, 1]));
    db.vectors.skip(skipped!, 'eg2', 400);
    const before = {
      chunks: db.vectors.chunks('甲'),
      vectors: db.vectors.vectorPage('甲', 'eg2', 0, 10),
      counts: db.vectors.counts('eg2'),
    };
    expect(before.counts).toEqual({ total: 2, done: 2, skipped: 1 });

    const raw = new DatabaseSync(path);
    raw.exec(`CREATE TRIGGER broken BEFORE INSERT ON chunks WHEN NEW.first_seq = 6
              BEGIN SELECT RAISE(ABORT, 'disk I/O error'); END`);
    const wanted = [chunk(2, 9), chunk(6, 12)];
    expect(() => db.vectors.replace('甲', 1, [computed!, skipped!], wanted)).toThrow(
      'disk I/O error',
    );
    expect({
      chunks: db.vectors.chunks('甲'),
      vectors: db.vectors.vectorPage('甲', 'eg2', 0, 10),
      counts: db.vectors.counts('eg2'),
    }).toEqual(before);
    // 第一次写的会话：它的编号也退回来，不和下一个新会话混在一起
    expect(() => db.vectors.replace('乙', 1, [], wanted)).toThrow('disk I/O error');
    raw.exec('DROP TRIGGER broken');
    raw.close();
    db.vectors.replace('丙', 1, [], [chunk(1, 3)]);
    expect(ranges('乙')).toEqual([]);
    expect(ranges('丙')).toEqual([[1, 3]]);

    db.vectors.replace('甲', 1, [computed!, skipped!], wanted);
    expect(ranges('甲')).toEqual([
      [13, 14],
      [2, 9],
      [6, 12],
    ]);
    expect(db.vectors.counts('eg2')).toEqual({ total: 4, done: 1, skipped: 0 });

    // 只删不加时记号也要变，不然检索的缓存里还留着删掉的块
    const stamp = db.vectors.stamp('甲');
    db.vectors.replace('甲', 1, [kept!], []);
    expect(db.vectors.stamp('甲')).not.toBe(stamp);
  });

  it('表结构的版本和程序的不一样（旧的、新的都算）：清掉重建', () => {
    for (const version of [schemaVersion - 1, schemaVersion + 1]) {
      const path = tempPath();
      const db = open(path);
      db.put(row('c1', 1, '女朋友'));
      db.close();
      const raw = new DatabaseSync(path);
      raw.exec(`PRAGMA user_version = ${version}`);
      raw.exec('CREATE TABLE leftover (x)');
      raw.close();

      const rebuilt = open(path);
      expect(rebuilt.cleared).toBe(version);
      expect(rebuilt.indexed()).toBe(0);
      expect(rebuilt.conversations()).toEqual([]);
      rebuilt.put(row('c1', 1, '女朋友'));
      rebuilt.check();
      expect(find(rebuilt, 'c1', '女朋友', { limit: 5 }).map((r) => r.seq)).toEqual([1]);
      rebuilt.close();
      const check = new DatabaseSync(path, { readOnly: true });
      const tables = check.prepare("SELECT name FROM sqlite_schema WHERE name = 'leftover'").all();
      expect(tables).toEqual([]);
      check.close();
      expect(open(path).cleared).toBeUndefined();
    }
  });

  it('打不开的文件（不是 SQLite 文件、别的程序的库）：抛错，文件不动', () => {
    const notSqlite = tempPath();
    writeFileSync(notSqlite, 'hello, this is not a database at all'.repeat(100));
    expect(() => openSearchDb(notSqlite)).toThrow();

    const foreign = tempPath();
    const raw = new DatabaseSync(foreign);
    raw.exec('CREATE TABLE messages (id TEXT PRIMARY KEY); PRAGMA user_version = 10');
    raw.close();
    expect(() => openSearchDb(foreign)).toThrow('不是检索库');
    const after = new DatabaseSync(foreign, { readOnly: true });
    expect(after.prepare('PRAGMA user_version').get()?.user_version).toBe(10);
    expect(after.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all()).toEqual([
      { name: 'messages' },
    ]);
    after.close();
  });
});
