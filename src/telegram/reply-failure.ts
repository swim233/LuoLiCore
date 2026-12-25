import type { FailureNotice } from '../core/index.js';

/** 说明最多几个字，连末尾的「…」 */
export const failureDetailChars = 200;
/**
 * 说明最多多长（UTF-16 码元，Telegram 也这样数），连末尾的「…」；几家来源的说明合在一起也不超过它。一个字上能叠很多附加符号，只数字数的话会超过一条消息的
 * 上限 4096，整条发不出去；正常的说明碰不到
 */
export const failureDetailLength = 2000;

const graphemes = new Intl.Segmenter('zh', { granularity: 'grapheme' });

/**
 * 回复失败时发的那条消息。第一行是哪一种失败，谁都看得到；withDetail 时另起一行写说明的第一行，没有说明、说的和第一行
 * 一样时不写。几家来源都失败的，withDetail 时改成每家一行：名称、原因、说明。先抹掉秘密再取第一行、截短：反过来的话，断成
 * 两截的密钥就认不出了
 */
export function replyFailureText(
  { reason, detail, sources }: FailureNotice,
  { withDetail, redact }: { withDetail: boolean; redact: (text: string) => string },
): string {
  const first = `（回复失败：${redact(reason)}）`;
  if (!withDetail) return first;
  if (!sources) {
    const line = detailLine({ reason, detail }, redact, failureDetailLength);
    return line === '' ? first : `${first}\n${line}`;
  }
  const maxLength = Math.floor(failureDetailLength / sources.length);
  const lines = sources.map(({ name, ...notice }) => {
    const line = detailLine(notice, redact, maxLength);
    return `${redact(name)}：${redact(notice.reason)}${line === '' ? '' : `，${line}`}`;
  });
  return [first, ...lines].join('\n');
}

/** 说明的第一行，抹掉秘密、截短；没有、说的和原因一样时是空的 */
function detailLine(
  { reason, detail = '' }: Pick<FailureNotice, 'reason' | 'detail'>,
  redact: (text: string) => string,
  maxLength: number,
): string {
  const cause = redact(reason);
  const line = firstLine(redact(detail));
  // 原因后面的状态码不算不一样
  if (line === cause || line === cause.replace(/（\d+）$/, '')) return '';
  return clip(line, maxLength);
}

/** 第一个不是空白的行，去掉首尾空白 */
function firstLine(text: string): string {
  return (
    text
      .split(/[\r\n\u2028\u2029]/)
      .map((line) => line.trim())
      .find((line) => line !== '') ?? ''
  );
}

/** 字按看到的算：一个 emoji 是一个字，不管由几个码点拼成；不把一个字切成两半 */
function clip(line: string, maxLength: number): string {
  let kept = '';
  let count = 0;
  for (const { segment } of graphemes.segment(line)) {
    const length = kept.length + segment.length;
    // 后面还有字时，要给「…」留位置
    const rest = length === line.length ? 0 : 1;
    if (count + 1 + rest > failureDetailChars || length + rest > maxLength) {
      return `${kept}…`;
    }
    kept += segment;
    count++;
  }
  return line;
}
