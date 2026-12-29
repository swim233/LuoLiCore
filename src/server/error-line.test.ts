import { describe, expect, it } from 'vitest';
import { errorLine } from './error-line.js';

describe('回复出错时的一句话', () => {
  it('明写了 HTTP 状态码：「请求失败（N）」，状态码单独给出', () => {
    expect(errorLine('HTTP 401')).toEqual({ text: '请求失败（401）', statusCode: 401 });
    expect(errorLine('HTTP/1.1 502 Bad Gateway')).toEqual({
      text: '请求失败（502）',
      statusCode: 502,
    });
    expect(errorLine('Request failed with status code 503')).toEqual({
      text: '请求失败（503）',
      statusCode: 503,
    });
    expect(errorLine('upstream error, statusCode: 500')).toEqual({
      text: '请求失败（500）',
      statusCode: 500,
    });
    expect(errorLine('429 Too Many Requests')).toEqual({
      text: '请求失败（429）',
      statusCode: 429,
    });
  });

  it('重试用尽、遇到不可重试的错误：看里面那个错误', () => {
    expect(errorLine('Failed after 3 attempts. Last error: Too Many Requests')).toEqual({
      text: '请求失败（429）',
      statusCode: 429,
    });
    expect(errorLine('Failed after 3 attempts. Last error: HTTP 503')).toEqual({
      text: '请求失败（503）',
      statusCode: 503,
    });
    // SDK 实际给出的：里面的错误带着类型名
    expect(
      errorLine('Failed after 3 attempts. Last error: AI_APICallError: Too Many Requests'),
    ).toEqual({
      text: '请求失败（429）',
      statusCode: 429,
    });
    expect(
      errorLine("Failed after 2 attempts with non-retryable error: 'AI_APICallError: Forbidden'"),
    ).toEqual({ text: '请求失败（403）', statusCode: 403 });
    expect(errorLine("Failed after 2 attempts with non-retryable error: 'Unauthorized'")).toEqual({
      text: '请求失败（401）',
      statusCode: 401,
    });
    // 里面是服务端自己写的说明：认不出，原样
    expect(
      errorLine('Failed after 3 attempts. Last error: Rate limit reached for requests'),
    ).toEqual({ text: 'Failed after 3 attempts. Last error: Rate limit reached for requests' });
  });

  it('网络错误：原样；地址、端口里的数字不当成状态码', () => {
    expect(errorLine('Cannot connect to API: connect ECONNREFUSED 127.0.0.1:443')).toEqual({
      text: 'Cannot connect to API: connect ECONNREFUSED 127.0.0.1:443',
    });
    expect(
      errorLine('Failed after 3 attempts. Last error: Cannot connect to API: fetch failed'),
    ).toEqual({ text: 'Failed after 3 attempts. Last error: Cannot connect to API: fetch failed' });
  });
});
