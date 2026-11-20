import { describe, expect, it } from 'vitest';
import { parseJson } from '../services/json.js';
import { extractItems, fieldPaths, lookup } from './items.js';
import { monitorLimits } from './rules.js';

/** 从 JSON 原文取条目 */
const extract = (text: string, items: string, key = 'id') =>
  extractItems(parseJson(text), { items, key });

/** 取到的条目：编号与第几条 */
function keys(text: string, items: string, key = 'id') {
  const result = extract(text, items, key);
  if (!result.ok) throw new Error(result.error);
  return {
    keys: result.items.map(({ key, position }) => [key, position]),
    warnings: result.warnings,
    itemsMissing: result.itemsMissing,
  };
}

/** 不通过时的说明 */
function failure(text: string, items: string, key = 'id'): string {
  const result = extract(text, items, key);
  if (result.ok) throw new Error('应当不通过');
  return result.error;
}

describe('按路径取值', () => {
  const data = parseJson('{"a":{"b":{"c":1.10}},"list":[{"x":1}],"s":"str","n":null}');

  it('一层一层往对象里走；空的路径是整个值', () => {
    expect(lookup(data, 'a.b.c')).toEqual(parseJson('1.10'));
    expect(lookup(data, '')).toBe(data);
    expect(lookup(data, 'n')).toBeNull();
  });

  it('任何一层不存在、不是对象就是没有；不往列表里走，不走进数字', () => {
    expect(lookup(data, 'a.x.c')).toBeUndefined();
    expect(lookup(data, 's.length')).toBeUndefined();
    expect(lookup(data, 'list.0')).toBeUndefined();
    expect(lookup(data, 'list.0.x')).toBeUndefined();
    expect(lookup(data, 'a.b.c.rawJSON')).toBeUndefined();
    expect(lookup(data, 'toString')).toBeUndefined();
    expect(lookup(data, 'a.constructor')).toBeUndefined();
  });
});

describe('取条目', () => {
  it('列表在返回里、返回数据本身是列表：编号是字符串或数字，数字按原文的写法；记下是第几条', () => {
    expect(keys('{"data":{"alerts":[{"id":"a1"},{"id":7}]}}', 'data.alerts').keys).toEqual([
      ['a1', 1],
      ['7', 2],
    ]);
    expect(keys('[{"meta":{"id":1.10}},{"meta":{"id":1.1}}]', '', 'meta.id').keys).toEqual([
      ['1.10', 1],
      ['1.1', 2],
    ]);
  });

  it('数字不走样：超过安全整数的编号照原文，两个只差 1 的大整数是两条', () => {
    const result = keys('{"alerts":[{"id":9007199254740993},{"id":9007199254740992}]}', 'alerts');
    expect(result.keys).toEqual([
      ['9007199254740993', 1],
      ['9007199254740992', 2],
    ]);
    expect(result.warnings).toEqual([]);
  });

  it('条目留着原来的数据（数字保住原文）', () => {
    const result = extract('{"alerts":[{"id":"x","price":1.10,"tags":["a"]}]}', 'alerts');
    expect(result.ok && JSON.stringify(result.items[0]!.data)).toBe(
      '{"id":"x","price":1.10,"tags":["a"]}',
    );
  });

  it('空的列表：0 条，没有提醒，路径存在', () => {
    expect(keys('{"alerts":[],"metadata":{"zeroResult":true}}', 'alerts')).toEqual({
      keys: [],
      warnings: [],
      itemsMissing: false,
    });
  });

  it('items 指到的那一段没有、是 null：0 条，标出路径不存在；提醒里列出走到的最后一层有哪些键，标出类型', () => {
    expect(keys('{"code":"200","warning":{"list":[]}}', 'alerts')).toEqual({
      keys: [],
      warnings: [
        'items 填的「alerts」在返回数据中不存在（或为 null），按 0 条处理。返回数据的最外层包含这些键：code（字符串）、warning（对象）。若路径有误，请修改 items',
      ],
      itemsMissing: true,
    });
    const nulled = keys('{"data":{"items":null,"total":0}}', 'data.items');
    expect(nulled.warnings).toEqual([
      'items 填的「data.items」在返回数据中不存在（或为 null），按 0 条处理。该层（data）包含这些键：items（null）、total（数字）。若路径有误，请修改 items',
    ]);
    expect(nulled.itemsMissing).toBe(true);
    expect(keys('{"data":{"page":{}}}', 'data.page.list.x').warnings[0]).toContain(
      '该层（data.page）包含这些键：（无键）',
    );
    expect(keys('"text"', 'alerts')).toMatchObject({
      warnings: [expect.stringContaining('返回数据的最外层不是对象')],
      itemsMissing: true,
    });
  });

  it('列出的键标出类型：对象、列表（带条数，空列表是 0 条）、字符串、数字、布尔值、null', () => {
    const data = JSON.stringify({
      metadata: { tag: 'x' },
      hours: Array.from({ length: 16 }, (_, i) => ({ id: i })),
      empty: [],
      code: '200',
      total: 1.1,
      ok: true,
      next: null,
    });
    expect(keys(data, 'hourly').warnings[0]).toContain(
      '返回数据的最外层包含这些键：metadata（对象）、hours（列表，16 条）、empty（列表，0 条）、code（字符串）、total（数字）、ok（布尔值）、next（null）。',
    );
  });

  it('键超过 30 个：列前 30 个（各自标出类型），写明共几个', () => {
    const data = Object.fromEntries(Array.from({ length: 32 }, (_, i) => [`k${i}`, i]));
    const listed = Array.from({ length: 30 }, (_, i) => `k${i}（数字）`).join('、');
    expect(keys(JSON.stringify(data), 'alerts').warnings[0]).toContain(
      `返回数据的最外层包含这些键：${listed} 等共 32 个。`,
    );
  });

  it('items 指到的不是列表：不通过，说是什么；是对象时列出键，标出类型', () => {
    expect(failure('{"alerts":{"a":1,"b":[{"x":1},{"x":2}],"c":null}}', 'alerts')).toBe(
      'items 指向的「alerts」不是列表，是对象（此层包含这些键：a（数字）、b（列表，2 条）、c（null））。items 须指向返回数据中的条目列表。若要监听单个对象，把 trigger 改为 match',
    );
    expect(failure('{"alerts":"none"}', 'alerts')).toBe(
      'items 指向的「alerts」不是列表，是字符串。items 须指向返回数据中的条目列表',
    );
    expect(failure('{"alerts":[]}', '')).toBe(
      '返回数据本身不是列表，是对象（此层包含这些键：alerts（列表，0 条））。items 须指向返回数据中的条目列表。若要监听单个对象，把 trigger 改为 match',
    );
  });

  it('有一条不是对象、key 没有或不是字符串和数字、是空的：不通过，说出是第几条', () => {
    expect(failure('[{"id":"a"},"b"]', '')).toBe(
      '第 2 条不是对象，是字符串。监听任务仅支持每个条目都是对象的列表',
    );
    expect(failure('[{"id":"a"},{"name":"b"}]', '')).toBe(
      '第 2 条的 key（id）字段不存在。key 须指向每个条目中用作编号的字段',
    );
    expect(failure('[{"id":{"v":1}}]', '')).toBe(
      '第 1 条的 key（id）是对象，须为字符串或数字。key 须指向每个条目中用作编号的字段',
    );
    expect(failure('[{"id":true}]', '')).toContain('是布尔值，须为字符串或数字');
    expect(failure('[{"id":null}]', '')).toContain('是空值（null），须为字符串或数字');
    expect(failure('[{"id":"  "}]', '')).toBe(
      '第 1 条的 key（id）是空字符串。key 须指向每个条目中用作编号的字段',
    );
  });

  it('同一次返回里编号重复：只算第一次出现的那条，带一句提醒', () => {
    expect(keys('[{"id":"a"},{"id":"b"},{"id":"a"},{"id":"b"}]', '')).toEqual({
      keys: [
        ['a', 1],
        ['b', 2],
      ],
      warnings: [
        '有 2 条的编号与前面的条目重复（如「a」），仅保留首次出现的那条。若 key 选择不当（并非每条都不同），请更换字段',
      ],
      itemsMissing: false,
    });
  });

  it(`一次最多处理 ${monitorLimits.maxItems} 条，多出来的不要，带一句提醒；多出来的里有毛病也不管`, () => {
    const max = monitorLimits.maxItems;
    const list = [...Array.from({ length: max + 2 }, (_, index) => ({ id: index })), 'bad'];
    const result = keys(JSON.stringify(list), '');
    expect(result.keys).toHaveLength(max);
    expect(result.keys.at(-1)).toEqual([String(max - 1), max]);
    expect(result.warnings).toEqual([
      `返回数据共 ${max + 3} 条，每次最多处理 ${max} 条，其后的 3 条已丢弃`,
    ]);
    expect(result.itemsMissing).toBe(false);
  });
});

describe('取条目：条件成立（match，ADR-0015）', () => {
  const take = (text: string, items: string) =>
    extractItems(parseJson(text), { items, trigger: 'match' });
  /** 通过时的条目：编号（都是空的）、第几条、数据；和是不是单个对象 */
  function taken(text: string, items: string) {
    const result = take(text, items);
    if (!result.ok) throw new Error(result.error);
    return {
      items: result.items.map(({ key, position, data }) => [key, position, JSON.stringify(data)]),
      single: result.single,
      warnings: result.warnings,
      itemsMissing: result.itemsMissing,
    };
  }

  it('列表：每条都要，不认编号（编号是空的，重复也不管）；空列表是 0 条', () => {
    expect(taken('{"hours":[{"t":1},{"t":1},{"t":2}]}', 'hours')).toEqual({
      items: [
        ['', 1, '{"t":1}'],
        ['', 2, '{"t":1}'],
        ['', 3, '{"t":2}'],
      ],
      single: false,
      warnings: [],
      itemsMissing: false,
    });
    expect(taken('{"hours":[]}', 'hours')).toEqual({
      items: [],
      single: false,
      warnings: [],
      itemsMissing: false,
    });
  });

  it(`列表超过 ${monitorLimits.maxItems} 条：多出来的丢弃，带提醒；有一条不是对象：照旧不通过`, () => {
    const max = monitorLimits.maxItems;
    const many = taken(JSON.stringify(Array.from({ length: max + 1 }, (_, t) => ({ t }))), '');
    expect(many.items).toHaveLength(max);
    expect(many.warnings).toEqual([
      `返回数据共 ${max + 1} 条，每次最多处理 ${max} 条，其后的 1 条已丢弃`,
    ]);
    expect(take('[{"t":1},3]', '')).toEqual({
      ok: false,
      error: '第 2 条不是对象，是数字。监听任务仅支持每个条目都是对象的列表',
    });
  });

  it('指到对象、items 为空字符串且返回本身是对象：当作只有一条（单个对象）', () => {
    expect(taken('{"now":{"temp":"21","text":"小雨"}}', 'now')).toEqual({
      items: [['', 1, '{"temp":"21","text":"小雨"}']],
      single: true,
      warnings: [],
      itemsMissing: false,
    });
    expect(taken('{"temp":"21"}', '')).toMatchObject({
      items: [['', 1, '{"temp":"21"}']],
      single: true,
    });
  });

  it('指到字符串、数字、布尔值：不通过，说是什么', () => {
    expect(take('{"now":"晴"}', 'now')).toEqual({
      ok: false,
      error:
        'items 指向的「now」不是列表或对象，是字符串。trigger 为 match 时 items 须指向条目列表或单个对象',
    });
    expect(take('12', '')).toEqual({
      ok: false,
      error:
        '返回数据本身不是列表或对象，是数字。trigger 为 match 时 items 须指向条目列表或单个对象',
    });
    expect(take('{"ok":true}', 'ok')).toMatchObject({ ok: false });
  });

  it('路径不存在、是 null：照旧 0 条、带警告、标出路径不存在', () => {
    for (const text of ['{"code":"200"}', '{"code":"200","now":null}']) {
      expect(taken(text, 'now')).toMatchObject({
        items: [],
        single: false,
        warnings: [expect.stringContaining('items 填的「now」在返回数据中不存在（或为 null）')],
        itemsMissing: true,
      });
    }
  });
});

describe('一条里有哪些字段', () => {
  it('第一层的键，值是对象的写出第二层；列表、更深的对象标出来', () => {
    const item = parseJson(
      '{"id":"1","messageType":{"code":"alert","supersedes":[]},"color":{"code":"red","meta":{"a":1}},"tags":["x"],"empty":{},"n":null}',
    ) as Parameters<typeof fieldPaths>[0];
    expect(fieldPaths(item)).toEqual([
      'id',
      'messageType.code',
      'messageType.supersedes（列表）',
      'color.code',
      'color.meta（对象）',
      'tags（列表）',
      'empty（空对象）',
      'n',
    ]);
  });
});
