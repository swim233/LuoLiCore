import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, describe, expect, it } from 'vitest';
import { createMemoryFileStore } from '../core/index.js';
import { contentSecurityPolicy } from './security-headers.js';
import { pngBytes, testService } from './test-kit.js';

// 安全响应头（ADR-0034）：经 Hono 的 app.request()，每一类响应都看一遍

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};

/** 回一句「好」的模型 */
const model = () =>
  new MockLanguageModelV4({
    doStream: async () => ({
      stream: simulateReadableStream({
        chunks: [
          { type: 'text-start', id: 't' },
          { type: 'text-delta', id: 't', delta: '好' },
          { type: 'text-end', id: 't' },
          { type: 'finish', finishReason: { unified: 'stop', raw: undefined }, usage },
        ],
      }),
    }),
  });

async function setup() {
  const root = mkdtempSync(join(tmpdir(), 'luoli-headers-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const dist = join(root, 'dist');
  mkdirSync(join(dist, 'assets'), { recursive: true });
  writeFileSync(join(dist, 'index.html'), '<!doctype html><title>面板</title>');
  writeFileSync(join(dist, 'assets', 'index-abc123.js'), 'console.log(1)');
  const fileStore = createMemoryFileStore();
  const image = await fileStore.save({ data: pngBytes(4, 4), mediaType: 'image/png' });
  const service = await testService({ dist, fileStore, model: model() });
  cleanups.push(() => service.sessions?.close(0, 300));
  return { service, imagePath: `/api/files/${image.slice('luoli-file:'.length)}` };
}

/** 页面和接口都该有的三个 */
function expectPageHeaders(response: Response, label: string) {
  expect(response.headers.get('content-security-policy'), label).toBe(contentSecurityPolicy);
  expect(response.headers.get('x-content-type-options'), label).toBe('nosniff');
  expect(response.headers.get('referrer-policy'), label).toBe('no-referrer');
}

describe('安全响应头', () => {
  it('CSP 的写法：只许本站的脚本，按面板的用法放开样式、图片、字体，不许被嵌入', () => {
    expect(contentSecurityPolicy).toBe(
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
        "img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; " +
        "worker-src 'self'; media-src 'self'; object-src 'none'; base-uri 'none'; " +
        "form-action 'self'; frame-ancestors 'none'",
    );
  });

  it('页面、静态资源、JSON、对话的流、实时事件、出错的、被挡下来的都带上', async () => {
    const { service } = await setup();
    const json = { 'content-type': 'application/json' };

    const cases: Array<[string, Response | Promise<Response>, number]> = [
      ['页面', service.bare('/'), 200],
      ['回退到页面', service.bare('/some/deep/link'), 200],
      ['静态资源', service.bare('/assets/index-abc123.js'), 200],
      ['没有的静态资源', service.bare('/assets/missing.js'), 404],
      ['JSON', service.request('/api/health'), 200],
      ['没登录', service.bare('/api/health'), 401],
      ['Host 不对', service.bare('/api/health', { headers: { host: 'evil.example' } }), 403],
      ['没有的接口', service.request('/api/nothing-here'), 404],
      [
        '请求体不是 JSON（出错的那一层）',
        service.request('/api/chat', { method: 'POST', headers: json, body: '{' }),
        400,
      ],
      [
        '对话的流',
        service.request('/api/chat', {
          method: 'POST',
          headers: json,
          body: JSON.stringify({ text: '你好' }),
        }),
        200,
      ],
    ];
    for (const [label, pending, status] of cases) {
      const response = await pending;
      expect(response.status, label).toBe(status);
      expectPageHeaders(response, label);
      await response.body?.cancel();
    }

    const events = await service.request('/api/events');
    expect(events.headers.get('content-type')).toContain('text/event-stream');
    expectPageHeaders(events, '实时事件');
    await events.body?.cancel();
  });

  it('取文件的接口：自己的 CSP（sandbox）不被盖掉；nosniff、Referrer-Policy 照样有；缓存头是 private', async () => {
    const { service, imagePath } = await setup();

    const response = await service.request(imagePath);

    expect(response.status).toBe(200);
    expect(response.headers.get('content-security-policy')).toBe('sandbox allow-same-origin');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('referrer-policy')).toBe('no-referrer');
    expect(response.headers.get('cache-control')).toBe('private, max-age=31536000, immutable');
    // 没有这个文件时是普通的 JSON 响应（名字合规、存储里没有：改掉哈希的最后一位）
    const other = imagePath.replace(/.(?=\.png$)/, (char) => (char === '0' ? '1' : '0'));
    const missing = await service.request(other);
    expect(missing.status).toBe(404);
    expectPageHeaders(missing, '没有这个文件');
  });

  it('不加 HSTS（经公网地址时由 Caddy 加）', async () => {
    const { service } = await setup();

    expect((await service.request('/api/health')).headers.get('strict-transport-security')).toBe(
      null,
    );
  });
});
