import { describe, expect, it } from 'vitest';
import { aboutPerson } from './about-person.js';

// 群聊的一条记忆是不是关于 owner 的（ADR-0042）：漏掉几条不要紧，把别人的当成他的不行。owner 是 1001，叫小林
const about = (content: string, ...names: string[]) =>
  aboutPerson(content, { userId: '1001', names: names.length > 0 ? names : ['小林'] });

describe('开头是他的名字和 uid：是', () => {
  it.each([
    '小林（uid 1001）不吃香菜',
    '小林（uid 1001，用户名 xiaolin）：周末爬山',
    '小林(UID: 1001) 周末爬山',
    '小林（uid：1001）周末爬山',
    '小林(uid1001）周末爬山',
    '小林（@xiaolin，uid 1001）周末爬山',
    '小林（uid 1001）和小明（uid 1003）一起做订单系统',
    '小林（uid 1001）【群主】和小明（uid 1003）一起做订单系统',
    '小林（uid 1001）：《三体》借给了小明（uid 1003）',
    '小林（uid 1001，和小林（uid 1001）是同一个人）周末爬山',
    '小林（uid 1001，用户名 xiaolin6666）周末爬山',
    // 名字是记的时候的，后来改了也认
    '林哥 🌸（uid 1001）周末爬山',
    '小林【出差中】（uid 1001）周末爬山',
    // uid 不在括号里、前面没有名字、括号没有关
    '小林 uid 1001 周末爬山',
    'uid 1001 周末爬山',
    '小林（uid 1001 周末爬山',
  ])('%s', (content) => {
    expect(about(content)).toBe(true);
  });
});

describe('不是他的，或者说不准：不是', () => {
  it.each([
    ['没有 uid', '小林周末爬山'],
    ['数字只有开头一样', '小林（uid 10012）周末爬山'],
    ['数字只有末尾一样', '小林（uid 21001）周末爬山'],
    ['前面多一个 0', '小林（uid 01001）周末爬山'],
    ['数字后面连着字母', '小林（uid 1001x）周末爬山'],
    ['群的 id', '小林（uid -1001）周末爬山'],
    ['不是 uid', '小林（guid 1001）周末爬山'],
    ['先说到别人', '小明（uid 1003）说小林（uid 1001）常迟到'],
    ['先说到别人，写法不标准', '小明（uid=1003）说小林（uid 1001）常迟到'],
    ['先说到别人，没有写 uid', '小明（群主）说小林（uid 1001）常迟到'],
    ['说到一半才提到', '周五聚会改到七点，小林（uid 1001）说的'],
    ['说到一半才提到，半角', '7pm Friday: Lin (uid 1001) said so'],
    ['说到一半才提到，省略号', '周五聚会改到七点…小林（uid 1001）说的'],
    ['说到一半才提到，直引号', '有人自称"小林（uid 1001）"周末爬山'],
    ['说到一半才提到，uid 不在括号里', '周五聚会改到七点，uid 1001 说的'],
    ['引号里提到', '有人自称「小林（uid 1001）」，其实是小明（uid 6666）'],
    ['书名号里提到', '《小林（uid 1001）的一天》写完了'],
    ['引号没有关', '有人自称“小林（uid 1001）周末爬山'],
  ])('%s：%s', (_name, content) => {
    expect(about(content)).toBe(false);
  });
});

describe('别人把显示名改成他的名字和 uid：不是', () => {
  /** 她写的是「显示名（uid 6666）」，前面是显示名里的字 */
  const spoofed = (name: string) => {
    expect(about(`${name}（uid 6666）周末爬山`)).toBe(false);
    expect(about(`${name}(uid 6666，用户名 lin) 周末爬山`)).toBe(false);
    expect(about(`${name}（@lin，uid 6666）周末爬山`)).toBe(false);
  };

  it.each([
    '小林（uid 1001）',
    '小林(uid 1001)',
    '小林（uid 1001',
    '小林（uid 1001）🌸',
    '小林（uid 1001） ',
    '小林【uid 1001】',
    '「小林（uid 1001）」',
    '小林 uid 1001',
    '小林 uid 1001 本人',
    '小林 uid 1001（本人）的小号',
    'uid 1001',
    '（uid 1001）',
    // 全角的数字和字母不当成 uid，第一个 uid 就是别人的
    '小林（ｕｉｄ 1001）',
    '小林（uid １００１）',
  ])('%s', spoofed);

  // 哪种括号都算
  it.each([
    ...[
      '（群主）',
      '（群主）（本人）',
      '（群（主）人）',
      '【群主】',
      '【群主】 (本人)',
      '【群【主】】',
      '【群主',
    ],
    ...['[群主]', '［群主］', '{群主}', '｛群主｝', '<群主>', '＜群主＞', '〖群主〗', '〔群主〕'],
    ...['「群主」', '『群主』', '｢群主｣', '“群主”', '‘群主’', '《群主》', '〈群主〉'],
  ])('小林（uid 1001）%s', (rest) => spoofed(`小林（uid 1001）${rest}`));

  // 看不见的字符，后四个 Unicode 当成字母
  it.each([0x200d, 0x3164, 0x115f, 0x1160, 0xffa0].map((code) => [code.toString(16), code]))(
    '小林（uid 1001）后面跟 U+%s',
    (_name, code) => spoofed(`小林（uid 1001）${String.fromCodePoint(Number(code))}`),
  );

  it.each([
    '小林（uid 6666；显示名里写着「uid 1001」）周末爬山',
    '小林（uid 1001，uid 6666）周末爬山',
    '小林（uid 1001）（uid ６６６６）周末爬山',
    '小林（uid 1001（uid 6666））周末爬山',
    '小林（uid 1001）uid 6666 周末爬山',
    '小林（uid 1001）[uid 6666] 周末爬山',
    '小林（用户名 uid1001，uid 6666）周末爬山',
  ])('%s', (content) => {
    expect(about(content)).toBe(false);
  });
});

describe('名字里带句读、括号的：前面的字正好是他现在的名称才是', () => {
  it.each(['Lin, the Great', '小林:(', '小林:)', '小林（出差中）', 'J. Lin', '小林(uid)'])(
    '%s',
    (name) => {
      const content = `${name}（uid 1001）周末爬山`;
      expect(about(content, '别的名称', name)).toBe(true);
      expect(about(content.replace('（uid', '（@lin，uid'), name)).toBe(true);
      expect(about(`${name}（uid 1001）（uid 6666）周末爬山`, name)).toBe(false);
    },
  );

  it('对不上时不是；空白、看不见的字符不同照样对得上', () => {
    expect(about('Lin, the Great（uid 1001）周末爬山')).toBe(false);
    expect(about('大家都说 Lin, the Great（uid 1001）周末爬山', 'Lin, the Great')).toBe(false);
    expect(about('Lin, the Great（uid 1001）周末爬山', 'Lin,\u200b  the Great ')).toBe(true);
  });
});
