import { APICallError, RetryError, StreamProviderError } from 'ai';
import { describe, expect, it } from 'vitest';
import { failureOf, failureText } from './failure.js';

// 失败的种类和给人看的那一句。重不重试、换不换占位、worker 接不接着做，在各自的测试里

/** 模型服务回的 HTTP 错误，和真的 provider 一样：响应体是 JSON 时说明取它的，否则是 HTTP 的原因短语 */
function http(
  statusCode: number,
  error: { message?: string; type?: string; code?: string | number | null } | string = {},
): APICallError {
  const message = typeof error === 'string' ? undefined : error.message;
  return new APICallError({
    message: message ?? 'Bad Request',
    url: 'http://mock.test/v1/chat/completions',
    requestBodyValues: {},
    statusCode,
    responseBody: typeof error === 'string' ? error : JSON.stringify({ error }),
  });
}

const stream = (fields: ConstructorParameters<typeof StreamProviderError>[0]) =>
  new StreamProviderError(fields);

/** 重试用完的：前面是连不上，最后一次是 last */
const retried = (last: unknown) =>
  new RetryError({
    message: 'Failed after 3 attempts. Last error: HTTP 503',
    reason: 'maxRetriesExceeded',
    errors: [unreachable, unreachable, last],
  });

const unreachable = new APICallError({
  message: 'Cannot connect to API: connect ECONNREFUSED 127.0.0.1:1',
  url: 'http://mock.test/v1/chat/completions',
  requestBodyValues: {},
  isRetryable: true,
});

const filtered =
  'CodeArts: 抱歉，我无法提供关于您提问内容的建议。(InferHub.ModelArts.81011.403) (HTTP 400, content_filter)\nmagpie: the model refused this request (safety…';
const tooLong = 'prompt is too long: 503 pages\nplease shorten it';
const timeout = new DOMException('等待模型输出超时：60 秒内没有收到第一段输出', 'TimeoutError');

describe('失败的种类和说法', () => {
  it.each<[name: string, error: unknown, failure: object, text: string]>([
    // 内容过滤：不看状态码，说明里的 81011.403 不算
    [
      '内容过滤，只有说明里有',
      http(400, { message: filtered, type: 'invalid_request_error', code: null }),
      { kind: 'content-filter', statusCode: 400 },
      '内容被模型服务拒绝',
    ],
    [
      '内容过滤，在 code 里',
      http(403, { message: 'refused', code: 'content_policy_violation' }),
      { kind: 'content-filter', statusCode: 403 },
      '内容被模型服务拒绝',
    ],
    [
      '内容过滤，在 type 里',
      http(500, { message: 'refused', type: 'content_filter' }),
      { kind: 'content-filter', statusCode: 500 },
      '内容被模型服务拒绝',
    ],
    [
      '内容过滤，流里报的',
      stream({ message: filtered }),
      { kind: 'content-filter' },
      '内容被模型服务拒绝',
    ],
    ['余额不足，402', http(402), { kind: 'balance', statusCode: 402 }, '模型服务余额不足'],
    [
      '余额不足，429 的 code',
      http(429, { message: 'You exceeded your quota', code: 'insufficient_quota' }),
      { kind: 'balance', statusCode: 429 },
      '模型服务余额不足',
    ],
    [
      '余额不足，403 的 type',
      http(403, { message: 'quota', type: 'insufficient_user_quota' }),
      { kind: 'balance', statusCode: 403 },
      '模型服务余额不足',
    ],
    [
      '余额不足，流里报的说明',
      stream({ message: 'insufficient balance' }),
      { kind: 'balance' },
      '模型服务余额不足',
    ],
    [
      '401',
      http(401, { message: 'Invalid key' }),
      { kind: 'auth', statusCode: 401 },
      'API key 无效或无权限',
    ],
    ['403', http(403), { kind: 'auth', statusCode: 403 }, 'API key 无效或无权限'],
    ['404', http(404), { kind: 'not-found', statusCode: 404 }, '接口地址或模型有误'],
    ['429', http(429), { kind: 'rate-limit', statusCode: 429 }, '请求过于频繁'],
    ['503', http(503), { kind: 'server', statusCode: 503 }, '模型服务出错（503）'],
    [
      '流里报的，状态码写在 code 里',
      stream({ message: 'busy', code: 429, statusCode: 429 }),
      { kind: 'rate-limit', statusCode: 429 },
      '请求过于频繁',
    ],
    ['连不上', unreachable, { kind: 'unreachable' }, '无法连接模型服务'],
    ['超时', timeout, { kind: 'timeout' }, timeout.message],
    [
      '开始返回以后连接断了，错误带着成功的状态码',
      new APICallError({
        message: 'Failed to process successful response',
        url: 'http://mock.test/v1/chat/completions',
        requestBodyValues: {},
        statusCode: 200,
      }),
      { kind: 'interrupted' },
      'Failed to process successful response',
    ],
    [
      '流里报的，没有状态码',
      stream({ message: '上游中断（502）\n详情见日志' }),
      { kind: 'interrupted' },
      '上游中断（502）',
    ],
    [
      '流里报的别的状态码',
      stream({ message: tooLong, statusCode: 400 }),
      { kind: 'interrupted', statusCode: 400 },
      '请求失败（400）：prompt is too long: 503 pages',
    ],
    [
      '别的状态码，只写说明的第一行，说明里的数字不算状态码',
      http(400, { message: tooLong, type: 'invalid_request_error' }),
      { kind: 'other', statusCode: 400 },
      '请求失败（400）：prompt is too long: 503 pages',
    ],
    [
      '别的状态码，说明不在通常的位置',
      http(400, '{"message":"unknown field"}'),
      { kind: 'other', statusCode: 400 },
      '请求失败（400）：unknown field',
    ],
    ['对方没有说明', http(400, ''), { kind: 'other', statusCode: 400 }, '请求失败（400）'],
    [
      '重试过的看最后一次的',
      retried(http(401)),
      { kind: 'auth', statusCode: 401 },
      'API key 无效或无权限',
    ],
    [
      '不是模型服务的错，写它自己的说明',
      new Error('提示词文件有误：content_filter 404'),
      { kind: 'other' },
      '提示词文件有误：content_filter 404',
    ],
  ])('%s', (_name, error, failure, text) => {
    expect(failureOf(error)).toEqual(failure);
    expect(failureText(error)).toBe(text);
  });

  it('流里刚报出来、还没整理过的：普通的对象、文字、别的错误都认', () => {
    const kinds = [
      { message: filtered, type: 'invalid_request_error', code: null },
      { message: 'You exceeded your quota', code: 'insufficient_quota' },
      { message: 'busy', code: '503' },
      { message: 'bad', code: 400 },
      '上游中断',
      new Error('连接中途断开'),
    ].map((error) => failureOf(error, { streaming: true }).kind);
    expect(kinds).toEqual([
      'content-filter',
      'balance',
      'server',
      'interrupted',
      'interrupted',
      'interrupted',
    ]);
  });
});
