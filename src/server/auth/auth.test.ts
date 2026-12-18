import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { fixturePrompts } from '../../core/test-prompts.js';
import { parseServerConfig } from '../config.js';
import { parsePublicUrl } from '../public-url.js';
import { testService } from '../test-kit.js';
import type { WebState } from '../web-state.js';
import { tokenHashOf } from './cli-token.js';
import { hashPassword } from './password.js';
import { savePassword } from './passwd.js';
import { createAuth, loginCookie, type AuthEvent } from './service.js';

// 核心服务的登录（ADR-0034）：经 Hono 的 app.request()，不起端口。密码的哈希用调小的参数（验得快）；
// 时间用假时钟

const password = 'correct horse battery staple';
const json = { 'content-type': 'application/json' };
const publicUrl = parsePublicUrl('https://luoli.example.com')!;
/** 调小的 scrypt 参数：测试里设的密码照这个存（存的那一串带参数，验的时候照它算） */
const cheap = { N: 1024, r: 8, p: 1 };

const cleanups: Array<() => unknown> = [];
const readers: Array<ReadableStreamDefaultReader<Uint8Array>> = [];
afterEach(async () => {
  for (const reader of readers.splice(0)) await reader.cancel().catch(() => {});
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'luoli-auth-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function setPassword(state: WebState, value = password): Promise<void> {
  state.auth.setPassword(await hashPassword(value, cheap), new Date());
}

/** 假时钟：登录的「现在」 */
function fakeClock(start = '2026-12-18T08:00:00.000Z') {
  const clock = { now: Date.parse(start) };
  return {
    now: () => new Date(clock.now),
    advance: (ms: number) => {
      clock.now += ms;
    },
  };
}

type Options = NonNullable<Parameters<typeof testService>[0]>;

async function setup(options: Options = {}, { withPassword = true } = {}) {
  const events: AuthEvent[] = [];
  const service = await testService({
    ...options,
    auth: { ...options.auth, notify: (event) => events.push(event) },
  });
  cleanups.push(() => service.sessions?.close(0, 300));
  if (withPassword) await setPassword(service.webState);
  /** 用密码登录；headers 可以换 Host、加 Origin、X-Forwarded-For，peer 是 TCP 对端的地址 */
  const login = (value = password, headers: Record<string, string> = {}, peer?: string) =>
    service.bare(
      '/api/auth/login',
      {
        method: 'POST',
        headers: { ...json, ...headers },
        body: JSON.stringify({ password: value }),
      },
      peer ? { incoming: { socket: { remoteAddress: peer } } } : undefined,
    );
  /** 登录一次，返回之后带上的 Cookie 头 */
  const loggedIn = async (headers: Record<string, string> = {}) => {
    const response = await login(password, headers);
    expect(response.status).toBe(204);
    const cookie = setCookieOf(response)!;
    return `${cookie.name}=${cookie.value}`;
  };
  /** 带着 cookie 发一个请求 */
  const withCookie = (cookie: string, path: string, init: RequestInit = {}) =>
    service.bare(path, { ...init, headers: { cookie, ...init.headers } });
  return { service, events, login, loggedIn, withCookie };
}

/** 响应里的 Set-Cookie（只看第一个）：名字、值、属性 */
function setCookieOf(response: Response) {
  const [line] = response.headers.getSetCookie();
  if (!line) return undefined;
  const [pair = '', ...attributes] = line.split(/;\s*/);
  const eq = pair.indexOf('=');
  return { name: pair.slice(0, eq), value: pair.slice(eq + 1), attributes };
}

const loginRow = (state: WebState, cookie: string) =>
  state.auth.login(tokenHashOf(cookie.slice(cookie.indexOf('=') + 1)));

const minute = 60_000;
const day = 24 * 60 * minute;

describe('访问控制：公网地址', () => {
  it('没设公网地址时只认本机的 Host', async () => {
    const { service } = await setup();

    expect((await service.bare('/api/auth')).status).toBe(200);
    const other = await service.bare('/api/auth', { headers: { host: 'luoli.example.com' } });
    expect(other.status).toBe(403);
  });

  it('设了时另认它的 Host，经它来的 Origin 须等于公网地址的 origin；本机的照旧', async () => {
    const { service } = await setup({ auth: { publicUrl } });
    const get = (headers: Record<string, string>) => service.bare('/api/auth', { headers });

    expect((await get({ host: 'luoli.example.com' })).status).toBe(200);
    expect(
      (await get({ host: 'LUOLI.example.com', origin: 'https://luoli.example.com' })).status,
    ).toBe(200);
    expect((await get({ host: '127.0.0.1:7310', origin: 'http://127.0.0.1:7310' })).status).toBe(
      200,
    );
    expect((await get({ host: 'localhost:7310' })).status).toBe(200);
    const refused: Array<Record<string, string>> = [
      // 经公网地址来的，Origin 不是它
      { host: 'luoli.example.com', origin: 'http://luoli.example.com' },
      { host: 'luoli.example.com', origin: 'https://evil.example' },
      { host: 'luoli.example.com', origin: 'http://127.0.0.1:7310' },
      // 本机来的，Origin 是公网地址也不行
      { host: '127.0.0.1:7310', origin: 'https://luoli.example.com' },
      // 别的主机、带了默认端口的写法（浏览器不这样发）
      { host: 'evil.example' },
      { host: 'luoli.example.com:443' },
    ];
    for (const headers of refused) expect((await get(headers)).status).toBe(403);
  });

  it('公网地址带端口时 Host、Origin 都带端口', async () => {
    const { service } = await setup({
      auth: { publicUrl: parsePublicUrl('https://luoli.example.com:8443')! },
    });
    const get = (headers: Record<string, string>) => service.bare('/api/auth', { headers });

    expect(
      (await get({ host: 'luoli.example.com:8443', origin: 'https://luoli.example.com:8443' }))
        .status,
    ).toBe(200);
    expect((await get({ host: 'luoli.example.com' })).status).toBe(403);
    expect(
      (await get({ host: 'luoli.example.com:8443', origin: 'https://luoli.example.com' })).status,
    ).toBe(403);
  });
});

describe('来源 IP', () => {
  /** 发一个请求，返回日志里这一行 web.request 的 ip */
  async function ipOf(peer: string | undefined, forwarded?: string): Promise<unknown> {
    const { service } = await setup();
    await service.bare(
      '/api/auth',
      { headers: forwarded === undefined ? {} : { 'x-forwarded-for': forwarded } },
      peer === undefined ? undefined : { incoming: { socket: { remoteAddress: peer } } },
    );
    return service.entries.find((entry) => entry.msg === 'web.request')?.fields.ip;
  }

  it('对端是本机回环并且带 X-Forwarded-For：取最右边那一项', async () => {
    expect(await ipOf('127.0.0.1', '203.0.113.9')).toBe('203.0.113.9');
    expect(await ipOf('127.0.0.1', '10.0.0.1, 203.0.113.9 ,198.51.100.2')).toBe('198.51.100.2');
    expect(await ipOf('127.0.0.5', '203.0.113.9')).toBe('203.0.113.9');
    expect(await ipOf('::1', '2001:db8::7')).toBe('2001:db8::7');
    expect(await ipOf('::ffff:127.0.0.1', '::ffff:203.0.113.9')).toBe('203.0.113.9');
  });

  it('对端不是本机：不信 X-Forwarded-For，取对端；去掉 IPv4 映射的前缀', async () => {
    expect(await ipOf('203.0.113.5', '10.0.0.1')).toBe('203.0.113.5');
    expect(await ipOf('::ffff:198.51.100.3')).toBe('198.51.100.3');
    expect(await ipOf('2001:db8::1', '127.0.0.1')).toBe('2001:db8::1');
  });

  it('本机回环不带、带了认不出的 X-Forwarded-For：取对端；取不到对端时当作 127.0.0.1', async () => {
    expect(await ipOf('127.0.0.1')).toBe('127.0.0.1');
    expect(await ipOf('127.0.0.1', 'unknown')).toBe('127.0.0.1');
    expect(await ipOf('127.0.0.1', '')).toBe('127.0.0.1');
    expect(await ipOf(undefined, '203.0.113.9')).toBe('203.0.113.9');
    expect(await ipOf(undefined)).toBe('127.0.0.1');
  });
});

describe('全部接口挡在登录后', () => {
  /** 各类接口：方法、路径，非 GET 的都带 JSON（上传带图片类型） */
  const endpoints: Array<[string, string, RequestInit?]> = [
    ['GET', '/api/health'],
    ['GET', '/api/events'],
    ['HEAD', '/api/events'],
    ['GET', '/api/conversations'],
    ['GET', '/api/conversations/c1/messages'],
    ['GET', '/api/today'],
    ['GET', '/api/avatars'],
    ['GET', '/api/tasks'],
    ['GET', '/api/files/abc.png'],
    ['POST', '/api/files', { headers: { 'content-type': 'image/png' }, body: 'png' }],
    ['POST', '/api/chat', { headers: json, body: '{}' }],
    ['POST', '/api/chat/c1/abort', { headers: json, body: '{}' }],
    ['POST', '/api/tasks/1/cancel', { headers: json, body: '{}' }],
    ['GET', '/api/settings'],
    ['PATCH', '/api/settings', { headers: json, body: '{"values":{"LUOLI_NAME":"x"}}' }],
    // 检索历史消息的设置（状态、向量服务的测试连接）、点开看详情（看图层、资料卡）
    ['GET', '/api/settings/history'],
    ['POST', '/api/settings/history/test', { headers: json, body: '{"values":{}}' }],
    ['GET', '/api/images/abc.png'],
    ['GET', '/api/conversations/c1/people/123'],
    ['GET', '/api/conversations/c1/people?username=someone'],
    ['GET', '/api/conversations/c1/card'],
    ['GET', '/api/prompts'],
    ['GET', '/api/conversations/c1/memories'],
    // 立即合并记忆（ADR-0035）
    ['POST', '/api/conversations/c1/memories/merge', { headers: json, body: '{}' }],
    ['POST', '/api/commands/ping', { headers: json, body: '{}' }],
    ['POST', '/api/conversations/c1/compact', { headers: json, body: '{}' }],
    ['POST', '/api/auth/password', { headers: json, body: '{}' }],
    // 不认识的也先要登录
    ['GET', '/api'],
    ['GET', '/api/nope'],
    ['DELETE', '/api/nope/deeper', { headers: json, body: '{}' }],
    // 退出登录会删掉这个登录：放在最后
    ['POST', '/api/auth/logout', { headers: json, body: '{}' }],
  ];

  async function full() {
    const dir = tempDir();
    const dist = join(dir, 'dist');
    mkdirSync(join(dist, 'assets'), { recursive: true });
    writeFileSync(join(dist, 'index.html'), '<!doctype html><title>面板</title>');
    writeFileSync(join(dist, 'assets', 'index-abc.js'), 'console.log(1)');
    const parsed = parseServerConfig(
      {
        LUOLI_BASE_URL: 'https://api.example.com/v1',
        LUOLI_MODEL: 'm',
        LUOLI_SETTINGS_FILE: join(dir, 'settings.json'),
      },
      { systemUser: () => 'alice' },
    );
    if (!parsed.ok) throw new Error(parsed.error);
    return setup({
      dist,
      settings: { current: parsed.settings },
      prompts: { dir: fixturePrompts, overrideDir: join(dir, 'prompts') },
      model: undefined,
    });
  }

  it('没登录（什么凭证都不带、令牌不对、cookie 认不出）：一律 401，不透露有没有这个接口', async () => {
    const { service } = await full();

    const credentials: Array<Record<string, string>> = [
      {},
      { authorization: 'Bearer not-the-token' },
      { authorization: `Basic ${service.cliToken}` },
      { cookie: `${loginCookie}=forged` },
      // 本机 http 的 cookie 名字带 __Host- 的不认
      { cookie: `__Host-${loginCookie}=forged` },
    ];
    for (const auth of credentials) {
      for (const [method, path, init = {}] of endpoints) {
        const response = await service.bare(path, {
          ...init,
          method,
          headers: { ...auth, ...(init.headers as Record<string, string>) },
        });
        expect([method, path, response.status]).toEqual([method, path, 401]);
        if (method !== 'HEAD') expect(await response.json()).toEqual({ error: '未登录' });
      }
    }
  });

  it('登录的 cookie、CLI 的令牌都能通过（不认识的接口这时才是 404）', async () => {
    const { service, loggedIn } = await full();
    const cookie = await loggedIn();

    const credentials: Array<Record<string, string>> = [
      { cookie },
      { authorization: `Bearer ${service.cliToken}` },
    ];
    for (const auth of credentials) {
      for (const [method, path, init = {}] of endpoints) {
        const response = await service.bare(path, {
          ...init,
          method,
          headers: { ...auth, ...(init.headers as Record<string, string>) },
        });
        await response.body?.cancel();
        expect([method, path, response.status]).not.toEqual([method, path, 401]);
        if (path.startsWith('/api/nope') || path === '/api') expect(response.status).toBe(404);
      }
    }
  });

  it('不要登录的：查登录状态、用密码登录、页面文件', async () => {
    const { service, login } = await full();

    const status = await service.bare('/api/auth');
    expect(status.status).toBe(200);
    expect(await status.json()).toEqual({
      loggedIn: false,
      passwordSet: true,
      passkeyAvailable: false,
      passkeyAdded: false,
    });
    const wrong = await login('wrong password!!');
    expect(wrong.status).toBe(401);
    expect(await wrong.json()).toEqual({ error: '密码错误', code: 'wrong-password' });
    for (const path of ['/', '/index.html', '/conversations/42', '/assets/index-abc.js']) {
      const page = await service.bare(path);
      expect([path, page.status]).toEqual([path, 200]);
    }
    expect((await service.bare('/assets/index-abc.js', { method: 'HEAD' })).status).toBe(200);
    // 页面以外的方法照旧 404，同样先要登录
    const post = await service.bare('/', { method: 'POST', headers: json, body: '{}' });
    expect(post.status).toBe(401);
  });

  it('访问控制在登录之前：别的 Host 403、不是 JSON 415，都不到 401', async () => {
    const { service } = await full();

    expect((await service.bare('/api/health', { headers: { host: 'evil.example' } })).status).toBe(
      403,
    );
    const form = await service.bare('/api/auth/logout', {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: 'x',
    });
    expect(form.status).toBe(415);
  });
});

describe('登录和 cookie', () => {
  it('本机 http：HttpOnly、SameSite=Strict、Path=/、Max-Age 30 天，名字不带 __Host-、不带 Secure', async () => {
    const { service, login } = await setup();

    const response = await login();

    expect(response.status).toBe(204);
    const cookie = setCookieOf(response)!;
    expect(cookie.name).toBe(loginCookie);
    expect(cookie.value).toMatch(/^[\w-]{43,}$/);
    expect(cookie.attributes.sort()).toEqual(
      ['HttpOnly', 'Max-Age=2592000', 'Path=/', 'SameSite=Strict'].sort(),
    );
    // 库里只存令牌的哈希
    const row = service.webState.auth.login(tokenHashOf(cookie.value));
    expect(row).toMatchObject({ method: 'password', ip: '127.0.0.1' });
    expect(service.webState.auth.login(cookie.value)).toBeUndefined();
    const status = await service.bare('/api/auth', {
      headers: { cookie: `${cookie.name}=${cookie.value}` },
    });
    expect(await status.json()).toEqual({
      loggedIn: true,
      passwordSet: true,
      passkeyAvailable: false,
      passkeyAdded: false,
    });
  });

  it('经公网地址来的（https）：名字带 __Host-、带 Secure；只在经公网地址来的请求上认', async () => {
    const { service, login } = await setup({ auth: { publicUrl } });
    const viaPublic = { host: 'luoli.example.com', origin: 'https://luoli.example.com' };

    const response = await login(password, viaPublic);

    expect(response.status).toBe(204);
    const cookie = setCookieOf(response)!;
    expect(cookie.name).toBe(`__Host-${loginCookie}`);
    expect(cookie.attributes.sort()).toEqual(
      ['HttpOnly', 'Max-Age=2592000', 'Path=/', 'SameSite=Strict', 'Secure'].sort(),
    );
    const header = `${cookie.name}=${cookie.value}`;
    const health = (headers: Record<string, string>) =>
      service.bare('/api/health', { headers: { cookie: header, ...headers } });
    expect((await health({ host: 'luoli.example.com' })).status).toBe(200);
    // 本机 http 认的是不带前缀的名字
    expect((await health({})).status).toBe(401);
  });

  it('带 User-Agent 登录：截短记下；X-Forwarded-For 的来源 IP 记在登录上', async () => {
    const { service, login } = await setup();

    const response = await login(
      password,
      { 'user-agent': 'Mozilla/5.0 '.repeat(100), 'x-forwarded-for': '203.0.113.7' },
      '127.0.0.1',
    );

    const row = service.webState.auth.login(tokenHashOf(setCookieOf(response)!.value))!;
    expect(row.ip).toBe('203.0.113.7');
    expect([...row.userAgent]).toHaveLength(256);
  });

  it('密码错：401，不发 cookie；请求体不对：400', async () => {
    const { service, login } = await setup();

    const wrong = await login('wrong password!!');
    expect(wrong.status).toBe(401);
    expect(wrong.headers.getSetCookie()).toEqual([]);
    const bad = await service.bare('/api/auth/login', {
      method: 'POST',
      headers: json,
      body: JSON.stringify({ pass: password }),
    });
    expect(bad.status).toBe(400);
    const notJson = await service.bare('/api/auth/login', {
      method: 'POST',
      headers: json,
      body: 'not json',
    });
    expect(notJson.status).toBe(400);
  });

  it('没设过密码：回能认出来的错误，不算失败、不进限速', async () => {
    const { service, login } = await setup({}, { withPassword: false });

    expect(await (await service.bare('/api/auth')).json()).toEqual({
      loggedIn: false,
      passwordSet: false,
      passkeyAvailable: false,
      passkeyAdded: false,
    });
    for (let i = 0; i < 6; i++) {
      const response = await login();
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({
        error: '尚未设置密码，请在服务器上运行 pnpm passwd',
        code: 'no-password',
      });
    }
    await setPassword(service.webState);
    expect((await login()).status).toBe(204);
  });

  it('同一个浏览器再登录：换掉原来的那个登录', async () => {
    const { service, login, loggedIn } = await setup();
    const first = await loggedIn();

    const again = await login(password, { cookie: first });

    expect(again.status).toBe(204);
    expect(loginRow(service.webState, first)).toBeUndefined();
    expect((await service.bare('/api/health', { headers: { cookie: first } })).status).toBe(401);
  });

  it('退出登录：删掉当前的登录、清掉 cookie，别的登录不动', async () => {
    const { service, loggedIn, withCookie } = await setup();
    const mine = await loggedIn();
    const other = await loggedIn();

    const response = await withCookie(mine, '/api/auth/logout', {
      method: 'POST',
      headers: json,
      body: '{}',
    });

    expect(response.status).toBe(204);
    const cleared = setCookieOf(response)!;
    expect(cleared.name).toBe(loginCookie);
    expect(cleared.value).toBe('');
    expect(cleared.attributes).toContain('Max-Age=0');
    expect((await withCookie(mine, '/api/health')).status).toBe(401);
    expect((await withCookie(other, '/api/health')).status).toBe(200);
    expect(service.entries.find((entry) => entry.msg === 'auth.logout')?.fields).toEqual({
      ip: '127.0.0.1',
      method: 'password',
    });
  });

  it('带着认不出的 cookie 被拒时顺手清掉它', async () => {
    const { service } = await setup();

    const response = await service.bare('/api/health', {
      headers: { cookie: `${loginCookie}=forged` },
    });

    expect(response.status).toBe(401);
    expect(setCookieOf(response)).toMatchObject({ name: loginCookie, value: '' });
  });
});

describe('顺延和过期', () => {
  it('30 天没用才过期：每次用顺延，最近一次使用最多每小时写一次、同时重发 cookie', async () => {
    const clock = fakeClock();
    const { service, loggedIn, withCookie } = await setup({ auth: { now: clock.now } });
    const cookie = await loggedIn();
    const usedAt = () => loginRow(service.webState, cookie)!.usedAt.toISOString();
    const loginAt = usedAt();

    clock.advance(59 * minute);
    const early = await withCookie(cookie, '/api/health');
    expect(early.status).toBe(200);
    expect(early.headers.getSetCookie()).toEqual([]);
    expect(usedAt()).toBe(loginAt);

    clock.advance(minute);
    const renewed = await withCookie(cookie, '/api/health');
    expect(renewed.status).toBe(200);
    expect(setCookieOf(renewed)).toMatchObject({ name: loginCookie, value: cookie.split('=')[1] });
    expect(setCookieOf(renewed)!.attributes).toContain('Max-Age=2592000');
    expect(usedAt()).toBe(clock.now().toISOString());

    // 隔 29 天多用一次：还在（从上次使用算）
    clock.advance(30 * day - minute);
    expect((await withCookie(cookie, '/api/health')).status).toBe(200);

    // 从上次使用起整 30 天：过期，删掉，清 cookie
    clock.advance(30 * day);
    const expired = await withCookie(cookie, '/api/health');
    expect(expired.status).toBe(401);
    expect(setCookieOf(expired)).toMatchObject({ value: '' });
    expect(loginRow(service.webState, cookie)).toBeUndefined();
  });

  it('查登录状态也顺延；过期了说没登录', async () => {
    const clock = fakeClock();
    const { service, loggedIn, withCookie } = await setup({ auth: { now: clock.now } });
    const cookie = await loggedIn();

    clock.advance(2 * 60 * minute);
    const status = await withCookie(cookie, '/api/auth');
    expect(await status.json()).toEqual({
      loggedIn: true,
      passwordSet: true,
      passkeyAvailable: false,
      passkeyAdded: false,
    });
    expect(setCookieOf(status)?.attributes).toContain('Max-Age=2592000');

    clock.advance(30 * day);
    expect(await (await withCookie(cookie, '/api/auth')).json()).toEqual({
      loggedIn: false,
      passwordSet: true,
      passkeyAvailable: false,
      passkeyAdded: false,
    });
    expect(loginRow(service.webState, cookie)).toBeUndefined();
  });

  it('启动时清一次过期的登录', async () => {
    const clock = fakeClock();
    const { service, loggedIn } = await setup({ auth: { now: clock.now } });
    const old = await loggedIn();
    clock.advance(20 * day);
    const fresh = await loggedIn();
    clock.advance(11 * day);

    // 照核心服务启动时的做法再建一次
    createAuth({
      store: service.webState.auth,
      cliToken: 'x',
      logger: { info() {}, warn() {}, error() {} },
      assistantName: () => '洛璃',
      webName: () => 'alice',
      now: clock.now,
    });

    expect(loginRow(service.webState, old)).toBeUndefined();
    expect(loginRow(service.webState, fresh)).toBeDefined();
  });
});

describe('pnpm passwd 以后', () => {
  it('另一个进程改了库：旧的 cookie 马上失效（不缓存），新密码能登录、旧的不能', async () => {
    const dir = tempDir();
    const webDbPath = join(dir, 'web.db');
    const { login, loggedIn, withCookie } = await setup({ webDbPath });
    const cookie = await loggedIn();
    expect((await withCookie(cookie, '/api/health')).status).toBe(200);

    // pnpm passwd 照它的规矩找到同一个 web.db，另开一个连接写
    await savePassword(
      { LUOLI_DB: join(dir, 'luoli.db'), LUOLI_WEB_DB: webDbPath },
      'a brand new password',
    );

    expect((await withCookie(cookie, '/api/health')).status).toBe(401);
    expect((await login()).status).toBe(401);
    expect((await login('a brand new password')).status).toBe(204);
  });
});

describe('改密码', () => {
  const change = (
    withCookie: (cookie: string, path: string, init?: RequestInit) => Response | Promise<Response>,
    cookie: string,
    body: unknown,
  ) =>
    withCookie(cookie, '/api/auth/password', {
      method: 'POST',
      headers: json,
      body: JSON.stringify(body),
    });

  it('成功：别的登录都删掉，当前这个浏览器换一个新的登录（旧 cookie 作废）；新密码能登录、旧的不能；通知一次', async () => {
    const { service, events, login, loggedIn, withCookie } = await setup();
    const mine = await loggedIn();
    const other = await loggedIn();

    const response = await change(withCookie, mine, {
      currentPassword: password,
      newPassword: 'another long password',
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ message: '密码已修改，其他设备已退出登录' });
    const renewed = setCookieOf(response)!;
    expect(renewed.name).toBe(loginCookie);
    expect(renewed.attributes).toContain('Max-Age=2592000');
    const fresh = `${renewed.name}=${renewed.value}`;
    expect(fresh).not.toBe(mine);
    expect((await withCookie(fresh, '/api/health')).status).toBe(200);
    expect(loginRow(service.webState, fresh)).toMatchObject({ method: 'password' });
    expect((await withCookie(mine, '/api/health')).status).toBe(401);
    expect((await withCookie(other, '/api/health')).status).toBe(401);
    expect((await login()).status).toBe(401);
    expect((await login('another long password')).status).toBe(204);
    expect(events.filter((event) => event.kind === 'password-changed')).toEqual([
      { kind: 'password-changed', ip: '127.0.0.1', userAgent: '' },
    ]);
    expect(service.entries.find((entry) => entry.msg === 'auth.password_changed')?.fields).toEqual({
      ip: '127.0.0.1',
    });
  });

  it('用 CLI 的令牌改：全部登录都删掉', async () => {
    const { service, loggedIn, withCookie } = await setup();
    const cookie = await loggedIn();

    const response = await service.request('/api/auth/password', {
      method: 'POST',
      headers: json,
      body: JSON.stringify({ currentPassword: password, newPassword: 'another long password' }),
    });

    expect(response.status).toBe(200);
    expect((await withCookie(cookie, '/api/health')).status).toBe(401);
  });

  it('新密码太短：400，不验当前密码、不算失败', async () => {
    const { loggedIn, withCookie, login } = await setup();
    const cookie = await loggedIn();

    for (let i = 0; i < 6; i++) {
      const response = await change(withCookie, cookie, {
        currentPassword: 'wrong',
        newPassword: '短密码'.repeat(3),
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: '新密码至少 12 个字符', code: 'too-short' });
    }
    expect((await login()).status).toBe(204);
  });

  it('当前密码错：403「当前密码错误」，算一次失败、进限速（第 5 次锁住，登录也被挡）', async () => {
    const { loggedIn, withCookie, login, events } = await setup();
    const cookie = await loggedIn();
    const wrong = () =>
      change(withCookie, cookie, {
        currentPassword: 'not my password',
        newPassword: 'another long password',
      });

    for (let i = 0; i < 4; i++) {
      const response = await wrong();
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ error: '当前密码错误', code: 'wrong-password' });
    }
    const fifth = await wrong();
    expect(fifth.status).toBe(429);
    expect(await fifth.json()).toEqual({ error: '尝试次数过多，请稍后再试', code: 'locked' });
    // 锁着时不验密码：对的当前密码、登录都 429
    const right = await change(withCookie, cookie, {
      currentPassword: password,
      newPassword: 'another long password',
    });
    expect(right.status).toBe(429);
    expect((await login()).status).toBe(429);
    expect(events.filter((event) => event.kind === 'locked')).toHaveLength(1);
    // 这个登录本身还在
    expect((await withCookie(cookie, '/api/health')).status).toBe(200);
  });
});

describe('失败限速（只限密码）', () => {
  it('同一 IP 15 分钟内错 5 次：第 5 次起 429，锁 15 分钟；锁着时对的也不验；别的 IP 照常；到时解除', async () => {
    const clock = fakeClock();
    const { login, events, service } = await setup({ auth: { now: clock.now } });
    const from = (ip: string) => ({ 'x-forwarded-for': ip });

    for (let i = 0; i < 4; i++) {
      expect((await login('wrong password!!', from('203.0.113.5'), '127.0.0.1')).status).toBe(401);
    }
    const fifth = await login('wrong password!!', from('203.0.113.5'), '127.0.0.1');
    expect(fifth.status).toBe(429);
    expect(fifth.headers.get('retry-after')).toBe('900');
    expect(await fifth.json()).toEqual({ error: '尝试次数过多，请稍后再试', code: 'locked' });
    const right = await login(password, from('203.0.113.5'), '127.0.0.1');
    expect(right.status).toBe(429);
    expect((await login(password, from('198.51.100.8'), '127.0.0.1')).status).toBe(204);
    // 锁着期间再试不重复通知
    expect(events.filter((event) => event.kind === 'locked')).toEqual([
      { kind: 'locked', ip: '203.0.113.5', until: new Date(clock.now().getTime() + 15 * minute) },
    ]);
    expect(service.entries.filter((entry) => entry.msg === 'auth.locked')).toHaveLength(1);

    clock.advance(15 * minute);
    expect((await login(password, from('203.0.113.5'), '127.0.0.1')).status).toBe(204);
  });

  it('登录成功清掉这个 IP 的计数', async () => {
    const { login } = await setup();

    for (let i = 0; i < 4; i++) expect((await login('wrong password!!')).status).toBe(401);
    expect((await login()).status).toBe(204);
    for (let i = 0; i < 4; i++) expect((await login('wrong password!!')).status).toBe(401);
    expect((await login()).status).toBe(204);
  });

  it('所有来源 1 小时内合计错 20 次：密码登录整个停 1 小时；通知一次，不带 IP', async () => {
    const clock = fakeClock();
    const { login, events, service } = await setup({ auth: { now: clock.now } });

    for (let i = 1; i <= 19; i++) {
      const response = await login('wrong password!!', {}, `198.51.100.${i}`);
      expect(response.status).toBe(401);
    }
    const twentieth = await login('wrong password!!', {}, '198.51.100.20');
    expect(twentieth.status).toBe(429);
    expect(twentieth.headers.get('retry-after')).toBe('3600');
    expect(await twentieth.json()).toEqual({
      error: '密码登录已暂停，请使用通行密钥或稍后再试',
      code: 'paused',
    });
    const anyone = await login(password, {}, '203.0.113.200');
    expect(anyone.status).toBe(429);
    expect(events.filter((event) => event.kind === 'paused')).toEqual([
      { kind: 'paused', until: new Date(clock.now().getTime() + 60 * minute) },
    ]);
    expect(service.entries.find((entry) => entry.msg === 'auth.paused')?.fields).toEqual({
      until: new Date(clock.now().getTime() + 60 * minute).toISOString(),
    });

    clock.advance(60 * minute);
    expect((await login(password, {}, '203.0.113.200')).status).toBe(204);
  });

  it('同时来的猜测一个一个验：同一 IP 并发 10 次错的，只验了 5 次密码（第 5 次锁上），其余 429', async () => {
    const { login, service } = await setup();

    const responses = await Promise.all(
      Array.from({ length: 10 }, () => login('wrong password!!', {}, '203.0.113.5')),
    );

    const statuses = responses.map((response) => response.status).sort();
    expect(statuses.filter((status) => status === 401)).toHaveLength(4);
    expect(statuses.filter((status) => status === 429)).toHaveLength(6);
    expect(service.entries.filter((entry) => entry.msg === 'auth.password_wrong')).toHaveLength(5);
  });
});

describe('日志', () => {
  it('登录成功、密码错各一行，带 IP、方式；不记密码、cookie、令牌、User-Agent', async () => {
    const { service, login } = await setup();
    const userAgent = 'Mozilla/5.0 (X11; Linux x86_64) Chrome/131';

    await login('wrong password!!', { 'user-agent': userAgent });
    const response = await login(password, { 'user-agent': userAgent });
    const cookie = setCookieOf(response)!.value;

    expect(service.entries.find((entry) => entry.msg === 'auth.login')).toEqual({
      level: 'info',
      msg: 'auth.login',
      fields: { ip: '127.0.0.1', method: 'password' },
    });
    expect(service.entries.find((entry) => entry.msg === 'auth.password_wrong')).toEqual({
      level: 'warn',
      msg: 'auth.password_wrong',
      fields: { ip: '127.0.0.1', method: 'password', during: 'login' },
    });
    const text = JSON.stringify(service.entries);
    for (const secret of [password, 'wrong password!!', cookie, service.cliToken, userAgent]) {
      expect(text).not.toContain(secret);
    }
  });
});

describe('实时事件', () => {
  /** 连上 SSE，读到 hello */
  async function connect(
    service: Awaited<ReturnType<typeof setup>>['service'],
    headers: Record<string, string>,
  ) {
    const response = await service.bare('/api/events', { headers });
    expect(response.status).toBe(200);
    const reader = response.body!.getReader();
    readers.push(reader);
    const decoder = new TextDecoder();
    let text = '';
    let ended = false;
    // 超时时还没读到的那一次读留着，下次接着等它（不然它读到的数据就丢了）
    let pending: ReturnType<typeof reader.read> | undefined;
    /** 读到满足条件或者流结束为止；返回流结束了没有 */
    const readUntil = async (done: (text: string) => boolean, timeoutMs = 2000) => {
      const deadline = Date.now() + timeoutMs;
      while (!ended && !done(text)) {
        let timer: NodeJS.Timeout | undefined;
        pending ??= reader.read();
        const result = await Promise.race([
          pending,
          new Promise<undefined>((resolve) => {
            timer = setTimeout(() => resolve(undefined), Math.max(0, deadline - Date.now()));
          }),
        ]);
        clearTimeout(timer);
        if (!result) throw new Error(`等待 SSE 超时，已收到：${text}`);
        pending = undefined;
        if (result.done) ended = true;
        else text += decoder.decode(result.value, { stream: true });
      }
      return ended;
    };
    await readUntil((t) => t.includes('event: hello'));
    return {
      /** 流结束了（等到超时还没结束就是 false） */
      ended: async (timeoutMs = 2000) => {
        try {
          return await readUntil(() => false, timeoutMs);
        } catch {
          return false;
        }
      },
      /** 收得到之后推的事件 */
      receives: async (marker: string) => {
        await readUntil((t) => t.includes(marker));
        return text.includes(marker);
      },
    };
  }

  const broadcast = (service: Awaited<ReturnType<typeof setup>>['service'], name: string) =>
    service.events.broadcast('status', {
      ...service.status.status(),
      assistant: { name, wakeWords: [] },
    });

  it('登录被别的进程撤掉：开着的连接在下一次重查时断开', async () => {
    const { service, loggedIn } = await setup({ auth: { recheckMs: 20 } });
    const cookie = await loggedIn();
    const events = await connect(service, { cookie });

    expect(await events.ended(100)).toBe(false);
    service.webState.auth.removeLogin(tokenHashOf(cookie.split('=')[1]!));

    expect(await events.ended()).toBe(true);
    // 重连就是 401
    expect((await service.bare('/api/events', { headers: { cookie } })).status).toBe(401);
  });

  it('面板里改密码：用旧令牌连着的（连同发起的这个浏览器的、拷走同一个 cookie 的）马上断开，新 cookie 能重连', async () => {
    const { service, loggedIn, withCookie } = await setup({ auth: { recheckMs: 60_000 } });
    const mine = await loggedIn();
    const other = await loggedIn();
    const mineEvents = await connect(service, { cookie: mine });
    // 同一个 cookie 被人拷走，也连着
    const copiedEvents = await connect(service, { cookie: mine });
    const otherEvents = await connect(service, { cookie: other });

    const response = await withCookie(mine, '/api/auth/password', {
      method: 'POST',
      headers: json,
      body: JSON.stringify({ currentPassword: password, newPassword: 'another long password' }),
    });
    expect(response.status).toBe(200);

    expect(await mineEvents.ended(1000)).toBe(true);
    expect(await copiedEvents.ended(1000)).toBe(true);
    expect(await otherEvents.ended(1000)).toBe(true);
    // 旧的重连 401；本人带改密码响应里的新 cookie 重连，照常收事件
    for (const cookie of [mine, other]) {
      expect((await service.bare('/api/events', { headers: { cookie } })).status).toBe(401);
    }
    const renewed = setCookieOf(response)!;
    const again = await connect(service, { cookie: `${renewed.name}=${renewed.value}` });
    broadcast(service, '改了以后');
    expect(await again.receives('改了以后')).toBe(true);
  });

  it('退出登录：这个登录开着的连接马上断开', async () => {
    const { service, loggedIn, withCookie } = await setup({ auth: { recheckMs: 60_000 } });
    const cookie = await loggedIn();
    const events = await connect(service, { cookie });

    await withCookie(cookie, '/api/auth/logout', { method: 'POST', headers: json, body: '{}' });

    expect(await events.ended(1000)).toBe(true);
  });

  it('连 SSE 时该顺延的照样顺延（响应头里重发 cookie），流照常', async () => {
    const clock = fakeClock();
    const { service, loggedIn } = await setup({ auth: { now: clock.now } });
    const cookie = await loggedIn();
    clock.advance(2 * 60 * minute);

    const response = await service.bare('/api/events', { headers: { cookie } });

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    expect(setCookieOf(response)?.attributes).toContain('Max-Age=2592000');
    const reader = response.body!.getReader();
    readers.push(reader);
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toContain('event: hello');
  });

  it('CLI 的令牌连的不重查：登录全删了也不断', async () => {
    const { service, loggedIn } = await setup({ auth: { recheckMs: 20 } });
    await loggedIn();
    const events = await connect(service, { authorization: `Bearer ${service.cliToken}` });

    await setPassword(service.webState, 'reset by pnpm passwd');
    expect(await events.ended(150)).toBe(false);
    broadcast(service, '还连着');
    expect(await events.receives('还连着')).toBe(true);
  });
});
