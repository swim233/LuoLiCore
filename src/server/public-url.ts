/**
 * 公网地址（ADR-0034）：启动项 LUOLI_PUBLIC_URL，如 https://luoli.example.com。核心服务自己不做 TLS，前面是反向代理
 * （Caddy）；经这个地址来的请求就是 https 的
 */
export type PublicUrl = {
  /** 浏览器经它来时发的 Origin：https://主机[:端口]（443 不带） */
  origin: string;
  /** 浏览器经它来时发的 Host：主机[:端口]（443 不带），小写 */
  host: string;
};

/** 不合规时启动报的那一句（接在「环境变量有误」那一块里） */
export const publicUrlProblem =
  'LUOLI_PUBLIC_URL 须为 https://主机 或 https://主机:端口，不可带路径、查询参数、用户名和密码';

/**
 * 解析公网地址：只许 https://主机[:端口]，末尾的 / 可以有；带路径、查询、片段、用户名密码的，不是 https 的都不收
 * （undefined）
 */
export function parsePublicUrl(raw: string): PublicUrl | undefined {
  // 先按原文查：URL 会把空的查询（?）、片段（#）吞掉
  if (!/^https:\/\/[^/?#@\\\s]+\/?$/i.test(raw) || !URL.canParse(raw)) return undefined;
  const url = new URL(raw);
  if (
    url.protocol !== 'https:' ||
    url.username !== '' ||
    url.password !== '' ||
    url.pathname !== '/' ||
    url.search !== '' ||
    url.hash !== '' ||
    url.hostname === ''
  ) {
    return undefined;
  }
  return { origin: url.origin, host: url.host.toLowerCase() };
}
