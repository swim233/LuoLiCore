import { describe, expect, it } from 'vitest';
import { dateMismatches } from './dates.js';

// 记忆内容里成对的日期和星期（ADR-0019）。2026-12-05 是周六，2026-12-06 是周日，2026-12-08 是周二，
// 2024-02-29 是周四，2028-02-29 是周二

describe('成对的日期和星期', () => {
  it('对得上的：没有问题', () => {
    expect(dateMismatches('小明的生日聚会定在 2026-12-05（周六）晚上')).toEqual([]);
    expect(dateMismatches('周日（2026-12-06）大家一起去爬山')).toEqual([]);
  });

  it('对不上的：日期照原样、星期照她写的词，actual 是那天实际是周几', () => {
    expect(dateMismatches('这周六（2026-12-06）读书会')).toEqual([
      { date: '2026-12-06', weekday: '周六', actual: '日' },
    ]);
  });

  it('三种成对的写法（中间可以有空白）：日期后面的括号里只有一个星期、日期后面直接跟星期、星期后面的括号里只有一个日期', () => {
    const wrong = { date: '2026-12-06', weekday: '周六', actual: '日' };
    for (const text of [
      '2026-12-06（周六）',
      '2026-12-06(周六)',
      '2026-12-06 （ 周六 ）',
      '2026-12-06（周六)',
      '2026-12-06 周六',
      '2026-12-06周六',
      '周六（2026-12-06）',
      '周六 (2026-12-06)',
      '周六（ 2026-12-06 ）',
    ]) {
      expect(dateMismatches(`聚会定在 ${text} 晚上`), text).toEqual([wrong]);
    }
    // 星期在前、括号里不只有日期：不算成对
    expect(dateMismatches('周六（2026-12-06 晚上）')).toEqual([]);
    // 星期在前、没有括号：不算成对
    expect(dateMismatches('周六 2026-12-06')).toEqual([]);
  });

  it('日期后面的括号里不只有一个星期：不算成对、不查', () => {
    for (const text of [
      '2026-12-06（周六、周日）',
      '2026-12-06（周五至周日）',
      '2026-12-06(周五~周日)',
      '2026-12-05（周六下午）',
      '2026-12-06（周六 周日）',
      '2026-12-06（周六',
    ]) {
      expect(dateMismatches(`聚会定在 ${text} 晚上`), text).toEqual([]);
    }
  });

  const marks = ['、', '至', '到', '和', '及', '与', '或', '或者', '~', '～', '-', '—', '–'];

  it('日期后面直接跟星期、这个星期和后面的星期连成范围或并列：不算成对、不查', () => {
    for (const mark of marks) {
      for (const text of [`2026-12-06 周六${mark}周日`, `2026-12-06 周六 ${mark} 周日`]) {
        expect(dateMismatches(text), text).toEqual([]);
      }
    }
    expect(dateMismatches('2026-12-06 周六、周日两天')).toEqual([]);
    expect(dateMismatches('2026-12-05 周一到周五的值班表')).toEqual([]);
    expect(dateMismatches('2026年12月6日星期六至星期日')).toEqual([]);
    expect(dateMismatches('2026-12-06 周六或者周日都行')).toEqual([]);
    // 星期后面是别的字：照旧算成对
    expect(dateMismatches('2026-12-06 周六聚餐')).toEqual([
      { date: '2026-12-06', weekday: '周六', actual: '日' },
    ]);
    expect(dateMismatches('2026-12-06 周六，大家一起')).toEqual([
      { date: '2026-12-06', weekday: '周六', actual: '日' },
    ]);
  });

  it('日期后面直接跟星期、范围或并列的另一个星期只写一个字，或者紧跟「日」「天」：不算成对、不查', () => {
    // 2026-12-05 是周六，2026-12-06 是周日，2026-12-07 是周一，2026-12-11 是周五
    for (const text of [
      '2026-12-07 至 2026-12-11 周一至五',
      '2026-12-07 至 2026-12-11 周一到五上班',
      '2026-12-07~2026-12-11 周一~五',
      '2026-12-05 至 2026-12-06 周六、日两天',
      '2026-12-05 至 2026-12-06 周六和日',
      '2026-12-05 至 2026-12-06 星期六、日',
      '2026-12-05 至 2026-12-06 周六日',
      '2026-12-05 至 2026-12-06 周六日两天',
      '2026-12-06 周六日',
      '2026-12-06 周六天',
      '2026-12-06 周六 或者 日',
      // 带括号的照旧：括号里只有一个星期才算
      '2026-12-07 至 2026-12-11（周一至五）',
      '2026-12-05 至 2026-12-06（周六、日）',
      '周一至五（2026-12-07 至 2026-12-11）',
    ]) {
      expect(dateMismatches(text), text).toEqual([]);
    }
  });

  it('日期后面直接跟星期、星期后面是连接的字但另一边不是星期：照旧算成对', () => {
    for (const text of [
      '2026-12-06 周六到公司加班',
      '2026-12-06 周六和小明吃饭',
      '2026-12-06 周六与家人聚餐',
      '2026-12-06 周六或者更晚',
    ]) {
      expect(dateMismatches(text), text).toEqual([
        { date: '2026-12-06', weekday: '周六', actual: '日' },
      ]);
    }
  });

  it('星期在前、这个星期和前面的星期连成范围或并列：不算成对、不查', () => {
    // 2026-12-04 是周五
    for (const mark of marks) {
      for (const text of [`周五${mark}周日（2026-12-04）`, `周五 ${mark} 周日 (2026-12-04)`]) {
        expect(dateMismatches(text), text).toEqual([]);
      }
    }
    expect(dateMismatches('周五至周日（2026-12-04）')).toEqual([]);
    expect(dateMismatches('周六、周日（2026-12-05）')).toEqual([]);
    expect(dateMismatches('星期五至星期日（2026年12月4日）')).toEqual([]);
    // 星期前面是别的字：照旧算成对
    expect(dateMismatches('这周六（2026-12-06）')).toEqual([
      { date: '2026-12-06', weekday: '周六', actual: '日' },
    ]);
    expect(dateMismatches('周六(2026/12/5)')).toEqual([]);
    expect(dateMismatches('读书会，周六（2026-12-06）')).toEqual([
      { date: '2026-12-06', weekday: '周六', actual: '日' },
    ]);
  });

  it('星期在前、星期前面是连接的字但另一边不是星期：照旧算成对', () => {
    for (const text of ['读书会-周六（2026-12-06）', '小明和周六（2026-12-06）来的人']) {
      expect(dateMismatches(text), text).toEqual([
        { date: '2026-12-06', weekday: '周六', actual: '日' },
      ]);
    }
    // 前一对的括号挡在中间：后一对照查
    expect(dateMismatches('周六（2026-12-05）至周一（2026-12-06）')).toEqual([
      { date: '2026-12-06', weekday: '周一', actual: '日' },
    ]);
    expect(dateMismatches('2026-12-05（周六）、周一（2026-12-06）')).toEqual([
      { date: '2026-12-06', weekday: '周一', actual: '日' },
    ]);
  });

  it('几对完整的「日期 星期」用连接的字连起来：每一对照查', () => {
    // 2026-12-08 是周二
    expect(dateMismatches('2026-12-05 周日、2026-12-08 周一')).toEqual([
      { date: '2026-12-05', weekday: '周日', actual: '六' },
      { date: '2026-12-08', weekday: '周一', actual: '二' },
    ]);
    expect(dateMismatches('2026年12月6日星期六 和 2026/12/8 礼拜一')).toEqual([
      { date: '2026年12月6日', weekday: '星期六', actual: '日' },
      { date: '2026/12/8', weekday: '礼拜一', actual: '二' },
    ]);
    expect(dateMismatches('2026-12-06 周六至 2026-12-08 周一')).toEqual([
      { date: '2026-12-06', weekday: '周六', actual: '日' },
      { date: '2026-12-08', weekday: '周一', actual: '二' },
    ]);
    // 写对了的不报
    expect(dateMismatches('2026-12-05 周六 至 2026-12-06 周日')).toEqual([]);
    expect(dateMismatches('周六（2026-12-05）至周日（2026-12-06）')).toEqual([]);
  });

  it('日期范围：括号里列几个星期的不查；两头各带一个星期的照旧逐对核对', () => {
    // 2026-12-04 是周五，2026-12-07 是周一，2026-12-11 是周五
    expect(dateMismatches('小红 2026-12-05 至 2026-12-06（周六、周日）出差')).toEqual([]);
    expect(dateMismatches('2026-12-04 至 2026-12-06（周五至周日）')).toEqual([]);
    expect(dateMismatches('2026-12-07 至 2026-12-11（周一至周五）')).toEqual([]);
    expect(dateMismatches('2026-12-05（周六）到 2026-12-06（周日）')).toEqual([]);
    expect(dateMismatches('2026-12-05（周六）— 2026-12-06（周日）')).toEqual([]);
    expect(dateMismatches('2026-12-04~2026-12-06(周五~周日)')).toEqual([]);
    expect(dateMismatches('2026-12-05~2026-12-06 周六~周日')).toEqual([]);
    expect(dateMismatches('2026-12-05 至 2026-12-06 周六、周日')).toEqual([]);
    expect(dateMismatches('2026-12-07（周一）至 2026-12-11（周六）')).toEqual([
      { date: '2026-12-11', weekday: '周六', actual: '五' },
    ]);
    expect(dateMismatches('2026-12-07（周二）至 2026-12-11（周五）')).toEqual([
      { date: '2026-12-07', weekday: '周二', actual: '一' },
    ]);
  });

  it('三种日期的写法（月、日一位两位都认）', () => {
    for (const date of ['2026-12-06', '2026/12/6', '2026/12/06', '2026年12月6日', '2026-12-6']) {
      expect(dateMismatches(`${date}（周六）`), date).toEqual([
        { date, weekday: '周六', actual: '日' },
      ]);
    }
    expect(dateMismatches('2026年1月3日（周六）')).toEqual([]);
    expect(dateMismatches('2026/1/3（周五）')).toEqual([
      { date: '2026/1/3', weekday: '周五', actual: '六' },
    ]);
  });

  it('三种星期的词（周、星期、礼拜），日和天都是周日', () => {
    expect(dateMismatches('2026年12月5日星期六')).toEqual([]);
    expect(dateMismatches('2026-12-06 礼拜天')).toEqual([]);
    expect(dateMismatches('2026-12-06（星期日）')).toEqual([]);
    expect(dateMismatches('2026年12月5日星期日')).toEqual([
      { date: '2026年12月5日', weekday: '星期日', actual: '六' },
    ]);
    expect(dateMismatches('礼拜一（2026-12-06）')).toEqual([
      { date: '2026-12-06', weekday: '礼拜一', actual: '日' },
    ]);
  });

  it('没有年份的日期不认', () => {
    expect(dateMismatches('12-06（周六）')).toEqual([]);
    expect(dateMismatches('12月6日周六')).toEqual([]);
    expect(dateMismatches('周六（12/6）')).toEqual([]);
  });

  it('不存在的日期不认、不报；年份要正好四位', () => {
    expect(dateMismatches('2026-02-30（周一）')).toEqual([]);
    expect(dateMismatches('2026-13-01（周一）')).toEqual([]);
    expect(dateMismatches('2026-00-10（周一）')).toEqual([]);
    expect(dateMismatches('12026-12-06（周六）')).toEqual([]);
    expect(dateMismatches('2026-12-061（周六）')).toEqual([]);
  });

  it('闰年的 2 月 29 日', () => {
    expect(dateMismatches('2024-02-29（周四）')).toEqual([]);
    expect(dateMismatches('2028-02-29（周四）')).toEqual([
      { date: '2028-02-29', weekday: '周四', actual: '二' },
    ]);
    // 平年没有 2 月 29 日
    expect(dateMismatches('2026-02-29（周日）')).toEqual([]);
  });

  it('只有日期、只有星期的不报', () => {
    expect(dateMismatches('小明 2026-12-06 生日')).toEqual([]);
    expect(dateMismatches('每周六晚上是桌游时间')).toEqual([]);
    expect(dateMismatches('2026-12-06 之后的周六')).toEqual([]);
  });

  it('第 9 步 QA 列的写法：不该报的不报，该报的报', () => {
    for (const text of [
      // 对得上的
      '2026-12-05（周六）到 2026-12-06（周日）',
      '2026-12-05 周六、周日两天',
      '2026-12-05（周六)',
      '周六(2026-12-05）',
      '周六 （2026-12-05）',
      '2026-12-05（ 周六 ）',
      '2026/12/5 礼拜六',
      '2026年12月5日星期六',
      '2026年12月6日礼拜天',
      '2026-12-5（周六）',
      '2028-02-29（周二）',
      // 不成对的
      '每周六（自 2026-12-05 起）',
      '2026-12-05（读书会）',
      '2026-12-05 周会',
      '2026-12-05 周末',
      '2026-12-05 15:00 周日见',
      '2026-12-05（本周六）',
      '截止 2026-12-05（下周六）',
      '2026年12月5号周日',
      '12026-12-05（周日）',
      '2026-12-05/周日',
      '周六 2026-12-06',
      '周日（2026-12-06 15:00）',
    ]) {
      expect(dateMismatches(text), text).toEqual([]);
    }
    expect(dateMismatches('2026-12-06（周六）')).toEqual([
      { date: '2026-12-06', weekday: '周六', actual: '日' },
    ]);
    expect(dateMismatches('这周六(2026/12/6)')).toEqual([
      { date: '2026/12/6', weekday: '周六', actual: '日' },
    ]);
    expect(dateMismatches('2026年12月6日星期六')).toEqual([
      { date: '2026年12月6日', weekday: '星期六', actual: '日' },
    ]);
    expect(dateMismatches('2026-12-05 周日、2026-12-08 周一')).toEqual([
      { date: '2026-12-05', weekday: '周日', actual: '六' },
      { date: '2026-12-08', weekday: '周一', actual: '二' },
    ]);
    expect(dateMismatches('2026-12-06 礼拜六')).toEqual([
      { date: '2026-12-06', weekday: '礼拜六', actual: '日' },
    ]);
    expect(dateMismatches('2026-12-05（周天）')).toEqual([
      { date: '2026-12-05', weekday: '周天', actual: '六' },
    ]);
  });

  it('一条里几对：对不上的按出现的先后都列出来，对得上的不列', () => {
    expect(
      dateMismatches('2026-12-06（周六）聚餐，2026-12-05（周六）彩排，周一（2026-12-08）出发'),
    ).toEqual([
      { date: '2026-12-06', weekday: '周六', actual: '日' },
      { date: '2026-12-08', weekday: '周一', actual: '二' },
    ]);
  });
});
