import type { MiddlewareHandler } from 'hono';

// 安全响应头（ADR-0034）：所有响应都带，页面、JSON、实时事件、对话的流、出错的都是。HSTS 不在这里加：经公网地址时
// 由 Caddy 加，本机的 http 加了也没用

/**
 * 页面和接口的 CSP。只许本站的脚本；别的按面板现在的用法放开：
 * - style-src 'unsafe-inline'：组件库在运行中注入 <style>（缓动的变量、颗粒纹理），React 的 style 也是内联的；
 * - img-src data: blob:：favicon 和颗粒纹理是 data:，附件的缩略图（还没发出去的）是 blob:；
 * - font-src data:：构建出的 CSS 里内联了 woff2；
 * - worker-src 'self'：几处特效在同源的 worker 里画。
 * 不许被别的网站嵌入（frame-ancestors），不许改 <base>，表单只许交给本站
 */
export const contentSecurityPolicy = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "worker-src 'self'",
  "media-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

/**
 * 处理完以后给响应加上 CSP、nosniff、Referrer-Policy。响应自己已经带了 CSP 的（取文件的接口的 sandbox，更严）
 * 不盖掉
 */
export const securityHeaders: MiddlewareHandler = async (c, next) => {
  await next();
  const { headers } = c.res;
  if (!headers.has('Content-Security-Policy')) {
    headers.set('Content-Security-Policy', contentSecurityPolicy);
  }
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'no-referrer');
};
