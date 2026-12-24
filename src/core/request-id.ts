import { APICallError } from 'ai';

// 模型服务给一次请求的编号，日志里叫 requestId：出错时拿它去网关、模型服务那边查这次请求。只进日志

/** 响应头的名字，照先后取。网关自己的排在前面：它转发时可能把上游的也带上，用户能查的是网关 */
const headerNames = ['x-oneapi-request-id', 'x-request-id', 'request-id', 'x-ds-request-id'];

/** 错误体里的名字，在最外层或 error 里 */
const bodyNames = ['request_id', 'requestId'];

const maxChars = 128;

/** 从哪里取请求 id，有什么给什么 */
export type RequestIdSource = {
  /** 响应头；普通对象的名字须是小写（SDK 给的就是） */
  headers?: Headers | Readonly<Record<string, string>> | undefined;
  /** 出错时的响应体 */
  errorBody?: string | undefined;
  /** 正常返回时响应体里的 id（SDK 的 response-metadata） */
  id?: string | undefined;
};

/** 日志的 requestId 这一项，直接展开进字段：先看响应头，再看响应体；拿不到时是空对象 */
export function requestIdOf({ headers, errorBody, id }: RequestIdSource): { requestId?: string } {
  const requestId =
    firstText(
      headerNames.map((name) => (headers instanceof Headers ? headers.get(name) : headers?.[name])),
    ) ?? firstText([...idsIn(errorBody), id]);
  return requestId === undefined ? {} : { requestId };
}

/** 请求失败的错误里能取到的；没有收到响应的（连不上、超时）是空的 */
export function errorIdSource(error: unknown): RequestIdSource {
  return APICallError.isInstance(error)
    ? { headers: error.responseHeaders, errorBody: error.responseBody }
    : {};
}

/** 第一个整理完不是空的：去掉控制字符、首尾空白，截到 maxChars；不是文字的不要 */
function firstText(values: readonly unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value !== 'string') continue;
    const text = value.replace(/\p{Cc}/gu, '').trim();
    if (text) return [...text].slice(0, maxChars).join('');
  }
  return undefined;
}

function idsIn(body: string | undefined): unknown[] {
  if (!body) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return [];
  }
  const outer = recordOf(parsed);
  return [outer, recordOf(outer.error)].flatMap((from) => bodyNames.map((name) => from[name]));
}

const recordOf = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
