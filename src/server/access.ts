import { isIP } from 'node:net';
import type { MiddlewareHandler } from 'hono';
import type { Logger } from '../core/index.js';
import type { AppEnv, RequestSite } from './auth/context.js';
import type { PublicUrl } from './public-url.js';
import { mediaTypeOfHeader, uploadTypes } from './upload.js';

/**
 * 访问控制：挡住浏览器里别的网页发来的请求（登录在这一层之后，ADR-0034）。依次检查：
 * 1. Host 必须是 127.0.0.1:端口、localhost:端口，或者设了公网地址时它的 主机[:端口]，否则 403：防 DNS 重绑定
 *    （别的域名解析到本机）；
 * 2. 带 Origin 的请求：Host 是公网地址的，Origin 必须是公网地址的 origin（https://…）；Host 是本机的，Origin
 *    必须是 http://（这次请求的 Host）。否则 403：别的网页的跨站请求；
 * 3. GET、HEAD 以外的请求必须是 Content-Type: application/json，否则 415：表单、text/plain 这类
 *    不用预检就能跨站发出的请求一律不收。唯一的例外是上传图片（POST /api/files）：请求体是图片的
 *    原始字节，Content-Type 是图片类型。图片类型同样不在浏览器「简单请求」的类型之列，别的网页
 *    跨站发这种请求要先过预检，过不去；Host、Origin 的检查照旧。
 * 过了的请求记下这次是不是 https：只按 Host 是不是公网地址定（核心服务自己不做 TLS，前面是反向代理）；还有所在的
 * 站点：该有的 origin（同第 2 条），通行密钥绑的域名（公网地址的主机名，localhost；IP 没有，见 RequestSite）。
 * 被拒的请求记一条 web.rejected，只有方法、路径、来源 IP 与原因，不记请求体
 */
export function accessControl({
  port,
  publicUrl,
  logger,
}: {
  port: number;
  /** 公网地址（LUOLI_PUBLIC_URL）；没设时只认本机 */
  publicUrl?: PublicUrl;
  logger: Logger;
}): MiddlewareHandler<AppEnv> {
  const local = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  const publicSite: RequestSite | undefined = publicUrl && {
    origin: publicUrl.origin,
    ...rpIdOf(new URL(publicUrl.origin).hostname),
  };
  return async (c, next) => {
    const reject = (status: 403 | 415, reason: 'host' | 'origin' | 'content-type') => {
      logger.warn(
        { method: c.req.method, path: c.req.path, ip: c.get('ip'), reason },
        'web.rejected',
      );
      return c.json({ error: status === 415 ? '请求体必须是 JSON' : '拒绝访问' }, status);
    };
    const host = c.req.header('host')?.toLowerCase();
    const https = publicUrl !== undefined && host === publicUrl.host;
    if (!host || (!https && !local.has(host))) return reject(403, 'host');
    const origin = c.req.header('origin')?.toLowerCase();
    const expected = https ? publicUrl.origin : `http://${host}`;
    if (origin !== undefined && origin !== expected) return reject(403, 'origin');
    const contentType = c.req.header('content-type');
    const upload =
      c.req.method === 'POST' &&
      c.req.path === '/api/files' &&
      uploadTypes.has(mediaTypeOfHeader(contentType) ?? '');
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD' && !isJson(contentType) && !upload) {
      return reject(415, 'content-type');
    }
    c.set('https', https);
    c.set(
      'site',
      https
        ? publicSite!
        : { origin: expected, ...(host === `localhost:${port}` ? { rpId: 'localhost' } : {}) },
    );
    await next();
  };
}

/** 主机名能当通行密钥绑的域名时（不是 IP）给出 rpId */
function rpIdOf(hostname: string): { rpId?: string } {
  return isIP(hostname.replace(/^\[|\]$/g, '')) ? {} : { rpId: hostname };
}

/** application/json，可以带参数（如 charset） */
function isJson(contentType: string | undefined): boolean {
  return contentType?.split(';')[0]?.trim().toLowerCase() === 'application/json';
}
