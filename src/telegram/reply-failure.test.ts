import { describe, expect, it } from 'vitest';
import type { FailureNotice } from '../core/index.js';
import { failureDetailChars, failureDetailLength, replyFailureText } from './reply-failure.js';

// 回复失败时发的那条消息怎么写。谁看得到说明、真的密钥有没有抹掉，见 src/server/reply-failure.test.ts

const reason = '请求失败（400）';
const key = 'sk-test-0123456789';
const redact = (text: string) => text.replaceAll(key, '***');
const written = (notice: FailureNotice, withDetail = true) =>
  replyFailureText(notice, { withDetail, redact });
/** 一个字上叠 count 个附加符号，长 count + 1 个字符 */
const stacked = (count: number) => `a${'\u0301'.repeat(count)}`;
/** 说明写成的那一行；没有时为 undefined */
const detailLine = (detail: string) => {
  const [first, ...rest] = written({ reason, detail }).split('\n');
  expect(first).toBe(`（回复失败：${reason}）`);
  expect(rest.length).toBeLessThan(2);
  return rest[0];
};

describe('回复失败时发的消息', () => {
  it('不带说明时只有第一行', () => {
    expect(written({ reason, detail: 'bad request' }, false)).toBe(`（回复失败：${reason}）`);
  });

  it.each([
    ['只取第一行', 'prompt is too long\nplease shorten it', 'prompt is too long'],
    ['跳过开头的空行，去掉首尾空白', '\r\n \n\t 太长了 \r\n别的', '太长了'],
    ['刚好 200 个字，不截', '字'.repeat(200), '字'.repeat(200)],
    ['超过 200 个字，连「…」一共 200', '字'.repeat(201), `${'字'.repeat(199)}…`],
    ['拼成的 emoji 是一个字，不切开', '👨‍👩‍👧'.repeat(201), `${'👨‍👩‍👧'.repeat(199)}…`],
    ['只有一个 emoji', '😵', '😵'],
    [
      '字上叠着很多附加符号：不超过 2000 个字符，仍不切开',
      stacked(100).repeat(200),
      `${stacked(100).repeat(19)}…`,
    ],
    ['头一个字就超过 2000 个字符', `${stacked(2000)}后面的`, '…'],
    ['先抹再截：密钥跨在第 200 个字上', `${'x'.repeat(195)}${key}`, `${'x'.repeat(195)}***`],
    ['先抹再取第一行', `Bearer ${key} is invalid\n${key}`, 'Bearer *** is invalid'],
    ['没有说明', undefined, undefined],
    ['全是空白', ' \n\t', undefined],
    ['和第一行说的一样', reason, undefined],
    ['和第一行说的一样，只差状态码', '请求失败', undefined],
  ])('说明：%s', (_name, detail, line) => {
    expect(detailLine(detail ?? '')).toBe(line);
    if (line === undefined) return;
    expect([...new Intl.Segmenter().segment(line)].length).toBeLessThanOrEqual(failureDetailChars);
    expect(line.length).toBeLessThanOrEqual(failureDetailLength);
  });

  describe('几家来源都失败', () => {
    const sources = [
      { name: '主网关', reason: '无法连接模型服务', detail: 'connect ETIMEDOUT 192.0.2.1:443' },
      { name: '备用', reason: '模型服务余额不足（402）', detail: 'Insufficient Balance' },
    ];
    const notice = { ...sources[1]!, sources };

    it('每家一行：名称、原因、说明', () => {
      expect(written(notice)).toBe(
        [
          '（回复失败：模型服务余额不足（402））',
          '主网关：无法连接模型服务，connect ETIMEDOUT 192.0.2.1:443',
          '备用：模型服务余额不足（402），Insufficient Balance',
        ].join('\n'),
      );
    });

    it('不带说明时只有第一行，没有名称', () => {
      expect(written(notice, false)).toBe('（回复失败：模型服务余额不足（402））');
    });

    it('说明没有、和原因一样时只写原因；各家的说明都抹、只取第一行、截短', () => {
      const lines = written({
        reason,
        sources: [
          { name: '甲', reason },
          { name: '乙', reason, detail: '请求失败' },
          { name: `丙 ${key}`, reason, detail: `${key} 不对\n第二行` },
          { name: '丁', reason, detail: '字'.repeat(201) },
        ],
      }).split('\n');
      expect(lines.slice(1)).toEqual([
        `甲：${reason}`,
        `乙：${reason}`,
        `丙 ***：${reason}，*** 不对`,
        `丁：${reason}，${'字'.repeat(199)}…`,
      ]);
    });

    it('字上叠着很多附加符号：几家合起来仍不超过一条消息的上限', () => {
      const detail = stacked(100).repeat(200);
      const many = Array.from({ length: 10 }, (_, i) => ({ name: `来源 ${i}`, reason, detail }));
      expect(written({ reason, sources: many }).length).toBeLessThan(4096);
    });
  });

  it('第一行也抹', () => {
    expect(written({ reason: `不该有的 ${key}` })).toBe('（回复失败：不该有的 ***）');
  });
});
