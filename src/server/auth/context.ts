import type { LoginMethod } from './store.js';

/** 这次请求凭什么通过的登录检查（ADR-0034）：浏览器里登录的 cookie，或者 CLI 的令牌 */
export type Credential =
  { kind: 'login'; tokenHash: string; method: LoginMethod } | { kind: 'cli' };

/**
 * 这次请求所在的站点（访问控制那一层按 Host 定）：浏览器里该有的 origin；通行密钥绑的域名（rpId），Host 是
 * 127.0.0.1 这样的 IP 时没有（IP 不能当 rpId，用不了通行密钥）
 */
export type RequestSite = { origin: string; rpId?: string };

/**
 * 核心服务的接口在请求上记的几样（Hono 的 Variables）：来源 IP（请求日志那一层取）、这次是不是 https 和所在的站点
 * （访问控制那一层按 Host 定：Host 是公网地址的就是 https），通过登录检查的凭证（登录那一层记；不要登录的接口上没有）
 */
export type AppEnv = {
  Variables: { ip: string; https: boolean; site: RequestSite; credential?: Credential };
};
