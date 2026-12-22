import type { LogsQuery } from '../types.js';

type Fields = Readonly<Record<string, unknown>>;

/** 一行日志的字段；不是 JSON 的（含太长、只给了开头的）没有 */
function fieldsOf(line: string): Fields | undefined {
  try {
    const value: unknown = JSON.parse(line);
    return typeof value === 'object' && value !== null ? (value as Fields) : undefined;
  } catch {
    return undefined;
  }
}

const millisOf = (fields: Fields | undefined) =>
  typeof fields?.time === 'string' ? Date.parse(fields.time) : NaN;

/** 一行日志的时间（ISO）；没有的 undefined */
export function timeOf(line: string): string | undefined {
  const fields = fieldsOf(line);
  return Number.isNaN(millisOf(fields)) ? undefined : (fields!.time as string);
}

/** 量大的四种常规事件，没失败的 */
function isRoutine({ level, msg, status, error, outcome }: Fields): boolean {
  if (Number(level) >= 40) return false;
  switch (msg) {
    case 'telegram.ignored':
      return true;
    case 'web.request':
      return Number(status) < 400;
    case 'service.call':
      // 服务层把 2xx 以外的都当失败（跳转也是，不跟随），这时只记状态码、没有 error
      return error === undefined && Number(status) >= 200 && Number(status) < 300;
    case 'monitor.check':
      return outcome === 'ok';
    default:
      return false;
  }
}

/** 照条件定一行要不要；line 是抹过密钥的，搜索才猜不出密钥 */
export function matcher({
  until,
  level,
  conversationId,
  replyId,
  q,
  routine,
}: LogsQuery): (line: string) => boolean {
  const minLevel = level && { warn: 40, error: 50 }[level];
  const untilMs = until === undefined ? undefined : Date.parse(until);
  // 人看着详情里的字搜，引号、反斜杠、换行在原文里是转义过的
  const needles = q && [q, JSON.stringify(q).slice(1, -1)].map((text) => text.toLowerCase());
  return (line) => {
    if (!line.trim()) return false;
    if (needles) {
      const text = line.toLowerCase();
      if (!needles.some((needle) => text.includes(needle))) return false;
    }
    const fields = fieldsOf(line);
    if (minLevel !== undefined && !(Number(fields?.level) >= minLevel)) return false;
    if (conversationId !== undefined && fields?.conversationId !== conversationId) return false;
    // 回复派的 worker 记自己的 id，派它的回复在 parentReplyId 上，算同一批
    if (replyId !== undefined && fields?.replyId !== replyId && fields?.parentReplyId !== replyId) {
      return false;
    }
    // 没有时间的行说不出在不在这个时刻之前，不给
    if (untilMs !== undefined && !(millisOf(fields) < untilMs)) return false;
    return routine === true || !fields || !isRoutine(fields);
  };
}
