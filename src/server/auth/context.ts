import type { LoginMethod } from './store.js';

/** 这次请求凭什么通过的登录检查（ADR-0034）：浏览器里登录的 cookie，或者 CLI 的令牌 */
export type Credential =
  { kind: 'login'; tokenHash: string; method: LoginMethod } | { kind: 'cli' };

/**
 * 核心服务的接口在请求上记的几样（Hono 的 Variables）：来源 IP（请求日志那一层取）、这次是不是 https（访问控制那一层
 * 按 Host 定：Host 是公网地址的就是），通过登录检查的凭证（登录那一层记；不要登录的接口上没有）
 */
export type AppEnv = {
  Variables: { ip: string; https: boolean; credential?: Credential };
};
