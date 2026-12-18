import { isIP } from 'node:net';
import { getConnInfo } from '@hono/node-server/conninfo';
import type { Context } from 'hono';

/**
 * 这次请求的来源 IP（ADR-0034）。取 TCP 对端的地址；对端是本机回环并且带 X-Forwarded-For 时（反向代理在本机，
 * 经它来的），取其中最右边那一项：Caddy 默认丢掉不可信来源自带的值、只写它看到的对端，最右边的总是它写的。
 * 别的对端带的 X-Forwarded-For 不信。去掉 IPv4 映射的前缀（::ffff:）。
 * 取不到对端时（测试里的 app.request 没有真的连接）当作 127.0.0.1；测试要别的对端时经 app.request 的第三个参数
 * 给 { incoming: { socket: { remoteAddress } } }
 */
export function clientIp(c: Context): string {
  const peer = plain(peerAddress(c) ?? '127.0.0.1');
  if (!isLoopback(peer)) return peer;
  const forwarded = c.req.header('x-forwarded-for');
  if (forwarded === undefined) return peer;
  const last = plain(forwarded.split(',').at(-1)?.trim() ?? '');
  return isIP(last) ? last : peer;
}

function peerAddress(c: Context): string | undefined {
  try {
    return getConnInfo(c).remote.address || undefined;
  } catch {
    return undefined;
  }
}

/** 去掉 IPv4 映射的前缀：::ffff:203.0.113.5 → 203.0.113.5 */
function plain(address: string): string {
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(address);
  return mapped ? mapped[1]! : address;
}

/** 本机回环：127.0.0.0/8、::1（IPv4 映射的已经去掉前缀） */
function isLoopback(address: string): boolean {
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(address) || address === '::1';
}
