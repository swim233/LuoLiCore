import { generateKeyPairSync, type KeyObject } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { parsePublicUrl } from '../public-url.js';
import { testPort, testService } from '../test-kit.js';
import type {
  AuthStatus,
  PasskeyCreationOptions,
  PasskeyItem,
  PasskeyRequestOptions,
  PasskeysResponse,
} from '../types.js';
import { tokenHashOf } from './cli-token.js';
import { hashPassword } from './password.js';
import type { AuthEvent } from './service.js';
import { fakePasskey, flags, type FakeAlgorithm } from './test-passkey.js';

// 通行密钥（ADR-0034）：经 Hono 的 app.request()，不起端口。假设备是测试里现生成的密钥对，照规范拼浏览器给的结果
// （见 test-passkey.ts）。时间用假时钟

const password = 'correct horse battery staple';
const json = { 'content-type': 'application/json' };
const cheap = { N: 1024, r: 8, p: 1 };
const minute = 60_000;
const chromeAndroid =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const edgeWindows =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** 站点：localhost（本机开发）、公网地址、127.0.0.1（用不了通行密钥） */
const sites = {
  localhost: { host: `localhost:${testPort}`, origin: `http://localhost:${testPort}` },
  public: { host: 'luoli.example.com', origin: 'https://luoli.example.com' },
  ip: { host: `127.0.0.1:${testPort}`, origin: `http://127.0.0.1:${testPort}` },
} as const;
type SiteName = keyof typeof sites;

function fakeClock() {
  const clock = { now: Date.parse('2026-12-18T08:00:00.000Z') };
  return {
    now: () => new Date(clock.now),
    advance: (ms: number) => {
      clock.now += ms;
    },
  };
}

async function setup({ site = 'localhost' as SiteName, author = 'Alice' } = {}) {
  const events: AuthEvent[] = [];
  const clock = fakeClock();
  const service = await testService({
    author,
    auth: {
      publicUrl: parsePublicUrl('https://luoli.example.com')!,
      now: clock.now,
      notify: (event) => events.push(event),
    },
  });
  cleanups.push(() => service.sessions?.close(0, 300));
  service.webState.auth.setPassword(await hashPassword(password, cheap), new Date());
  const { host, origin } = sites[site];

  /**
   * 发一个请求：这个站点（或另给的站点）的 Host、Origin，可以带 cookie 或 Authorization、User-Agent、别的对端
   */
  const call = (
    path: string,
    {
      method = 'GET',
      body,
      cookie,
      authorization,
      userAgent = chromeAndroid,
      peer,
      via = site,
    }: {
      method?: string;
      body?: unknown;
      cookie?: string;
      authorization?: string;
      userAgent?: string;
      peer?: string;
      via?: SiteName;
    } = {},
  ) =>
    service.bare(
      path,
      {
        method,
        headers: {
          host: sites[via].host,
          origin: sites[via].origin,
          'user-agent': userAgent,
          ...(method === 'GET' ? {} : json),
          ...(cookie ? { cookie } : {}),
          ...(authorization ? { authorization } : {}),
        },
        ...(body === undefined
          ? {}
          : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
      },
      peer ? { incoming: { socket: { remoteAddress: peer } } } : undefined,
    );

  /** 用密码登录一次，返回 Cookie 头 */
  const loggedIn = async (peer?: string) => {
    const response = await call('/api/auth/login', {
      method: 'POST',
      body: { password },
      ...(peer ? { peer } : {}),
    });
    expect(response.status).toBe(204);
    return cookieOf(response)!;
  };

  /** 添加的第一步 */
  const addOptions = async (cookie: string, currentPassword = password) => {
    const response = await call('/api/auth/passkeys/options', {
      method: 'POST',
      body: { currentPassword },
      cookie,
    });
    return response;
  };
  const creationOptions = async (cookie: string) => {
    const response = await addOptions(cookie);
    expect(response.status).toBe(200);
    return (await response.json()) as PasskeyCreationOptions;
  };

  /** 添加一把：两步都走，返回第二步的响应 */
  const add = async (
    cookie: string,
    device: ReturnType<typeof fakePasskey>,
    tweaks: Parameters<ReturnType<typeof fakePasskey>['register']>[2] = {},
    userAgent?: string,
  ) => {
    const options = await creationOptions(cookie);
    return call('/api/auth/passkeys', {
      method: 'POST',
      body: device.register(options, origin, tweaks),
      cookie,
      ...(userAgent ? { userAgent } : {}),
    });
  };

  const requestOptions = async () => {
    const response = await call('/api/auth/login/passkey/options', { method: 'POST', body: {} });
    expect(response.status).toBe(200);
    return (await response.json()) as PasskeyRequestOptions;
  };

  /** 用通行密钥登录：两步都走 */
  const login = async (
    device: ReturnType<typeof fakePasskey>,
    tweaks: Parameters<ReturnType<typeof fakePasskey>['login']>[2] = {},
    { cookie, peer }: { cookie?: string; peer?: string } = {},
  ) => {
    const options = await requestOptions();
    return call('/api/auth/login/passkey', {
      method: 'POST',
      body: device.login(options, origin, tweaks),
      ...(cookie ? { cookie } : {}),
      ...(peer ? { peer } : {}),
    });
  };

  const list = async (cookie: string) =>
    ((await (await call('/api/auth/passkeys', { cookie })).json()) as PasskeysResponse).passkeys;

  const logs = (msg: string) => service.entries.filter((entry) => entry.msg === msg);

  /** 连上 SSE（读到 hello），返回「流结束了没有」（等到超时还没结束就是 false） */
  const events$ = async (cookie: string) => {
    const response = await service.bare('/api/events', { headers: { host, cookie } });
    expect(response.status).toBe(200);
    const reader = response.body!.getReader();
    cleanups.push(() => reader.cancel().catch(() => undefined));
    const decoder = new TextDecoder();
    let text = '';
    while (!text.includes('event: hello')) {
      const { done, value } = await reader.read();
      if (done) throw new Error('SSE 没等到 hello 就结束了');
      text += decoder.decode(value, { stream: true });
    }
    let pending: ReturnType<typeof reader.read> | undefined;
    return async (timeoutMs = 1000) => {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        let timer: NodeJS.Timeout | undefined;
        pending ??= reader.read();
        const result = await Promise.race([
          pending,
          new Promise<undefined>((resolve) => {
            timer = setTimeout(() => resolve(undefined), Math.max(0, deadline - Date.now()));
          }),
        ]);
        clearTimeout(timer);
        if (!result) return false;
        pending = undefined;
        if (result.done) return true;
      }
    };
  };

  return {
    service,
    events,
    clock,
    origin,
    call,
    loggedIn,
    addOptions,
    creationOptions,
    add,
    requestOptions,
    login,
    list,
    logs,
    events$,
  };
}

/** 响应里的登录 cookie，写成 Cookie 头 */
function cookieOf(response: Response): string | undefined {
  const [line] = response.headers.getSetCookie();
  if (!line) return undefined;
  return line.split(';')[0];
}

const algorithms: FakeAlgorithm[] = [-8, -7, -257];

describe('查登录状态：这个地址能不能用通行密钥、添加过没有', () => {
  it('localhost、公网地址能用，127.0.0.1 不能；添加过一把以后 passkeyAdded 为 true', async () => {
    const local = await setup();
    const status = async (s: Awaited<ReturnType<typeof setup>>) =>
      (await (await s.call('/api/auth')).json()) as AuthStatus;

    expect(await status(local)).toMatchObject({ passkeyAvailable: true, passkeyAdded: false });
    const cookie = await local.loggedIn();
    expect((await local.add(cookie, fakePasskey())).status).toBe(201);
    expect(await status(local)).toMatchObject({ passkeyAvailable: true, passkeyAdded: true });

    expect(await status(await setup({ site: 'public' }))).toMatchObject({ passkeyAvailable: true });
    expect(await status(await setup({ site: 'ip' }))).toMatchObject({ passkeyAvailable: false });
  });

  it('127.0.0.1：通行密钥的两组接口都回 400 passkey-unavailable，不验密码', async () => {
    const { call, loggedIn, logs } = await setup({ site: 'ip' });
    const cookie = await loggedIn();
    const unavailable = { error: '此地址不可使用通行密钥', code: 'passkey-unavailable' };

    for (const [path, body] of [
      ['/api/auth/passkeys/options', { currentPassword: 'wrong' }],
      ['/api/auth/passkeys', {}],
      ['/api/auth/login/passkey/options', {}],
      ['/api/auth/login/passkey', {}],
    ] as const) {
      const response = await call(path, { method: 'POST', body, cookie });
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual(unavailable);
    }
    expect(logs('auth.password_wrong')).toEqual([]);
  });
});

describe('添加', () => {
  it('第一步给浏览器的选项：challenge、rp、固定的用户句柄、三种算法、要可发现的凭据和验证用户、不要来历证明', async () => {
    const { creationOptions, loggedIn, service } = await setup();
    const cookie = await loggedIn();

    const first = await creationOptions(cookie);
    const second = await creationOptions(cookie);

    expect(first).toEqual({
      challenge: expect.stringMatching(/^[A-Za-z0-9_-]{75}$/),
      rp: { id: 'localhost', name: '洛璃' },
      user: {
        id: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
        name: 'Alice',
        displayName: 'Alice',
      },
      pubKeyCredParams: [
        { type: 'public-key', alg: -8 },
        { type: 'public-key', alg: -7 },
        { type: 'public-key', alg: -257 },
      ],
      timeout: 60_000,
      excludeCredentials: [],
      authenticatorSelection: {
        residentKey: 'required',
        requireResidentKey: true,
        userVerification: 'required',
      },
      attestation: 'none',
    });
    expect(second.challenge).not.toBe(first.challenge);
    expect(second.user.id).toBe(first.user.id);
    expect(Buffer.from(first.user.id, 'base64url')).toEqual(
      Buffer.from(service.webState.auth.userHandle()),
    );
  });

  it('站点名称取助手的名字，账号名取网页会话的发言人名称；经公网地址来的绑公网地址的主机名', async () => {
    const { creationOptions, loggedIn } = await setup({ site: 'public', author: 'Bob' });
    const cookie = await loggedIn();

    const options = await creationOptions(cookie);
    expect(options.rp).toEqual({ id: 'luoli.example.com', name: '洛璃' });
    expect(options.user).toMatchObject({ name: 'Bob', displayName: 'Bob' });
  });

  for (const algorithm of algorithms) {
    it(`完整流程（算法 ${algorithm}）：存下，回新的一行，名字取「浏览器 · 系统」；列表里有；通知、日志各一次`, async () => {
      const { add, loggedIn, list, events, logs, clock } = await setup();
      const cookie = await loggedIn();
      const device = fakePasskey({ algorithm });

      const response = await add(cookie, device, {}, edgeWindows);

      expect(response.status).toBe(201);
      const item = (await response.json()) as PasskeyItem;
      expect(item).toEqual({
        id: device.id,
        name: 'Edge · Windows',
        createdAt: clock.now().toISOString(),
      });
      expect(await list(cookie)).toEqual([item]);
      expect(events.filter((event) => event.kind === 'passkey-added')).toEqual([
        {
          kind: 'passkey-added',
          passkey: 'Edge · Windows',
          ip: '127.0.0.1',
          userAgent: edgeWindows,
        },
      ]);
      expect(logs('auth.passkey_added').map((entry) => entry.fields)).toEqual([
        { ip: '127.0.0.1' },
      ]);
    });
  }

  it('当前密码错：403「当前密码错误」，算一次失败、进限速，第 5 次锁住（429），登录也被挡', async () => {
    const { addOptions, loggedIn, call, events } = await setup();
    const cookie = await loggedIn();

    for (let i = 0; i < 4; i++) {
      const response = await addOptions(cookie, 'not my password');
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ error: '当前密码错误', code: 'wrong-password' });
    }
    const fifth = await addOptions(cookie, 'not my password');
    expect(fifth.status).toBe(429);
    expect(await fifth.json()).toEqual({ error: '尝试次数过多，请稍后再试', code: 'locked' });
    expect((await addOptions(cookie)).status).toBe(429);
    expect((await call('/api/auth/login', { method: 'POST', body: { password } })).status).toBe(
      429,
    );
    expect(events.filter((event) => event.kind === 'locked')).toHaveLength(1);
  });

  it('列上已有的全部；同一把再交一次不存（400）', async () => {
    const { add, creationOptions, loggedIn, list } = await setup();
    const cookie = await loggedIn();
    const one = fakePasskey();
    const two = fakePasskey({ algorithm: -8 });
    await add(cookie, one);
    await add(cookie, two);

    expect((await creationOptions(cookie)).excludeCredentials).toEqual([
      { type: 'public-key', id: one.id },
      { type: 'public-key', id: two.id },
    ]);
    expect((await add(cookie, one)).status).toBe(400);
    expect(await list(cookie)).toHaveLength(2);
  });

  it('challenge：别的登录要的、过期（5 分钟）、用过的不收；再要一次时前一个照样能用', async () => {
    const { call, creationOptions, loggedIn, clock, origin, logs } = await setup();
    const cookie = await loggedIn();
    const device = fakePasskey();
    const submit = (body: unknown) => call('/api/auth/passkeys', { method: 'POST', body, cookie });

    // 别的登录要的（绑在要它的那个登录上）
    const stray = await creationOptions(cookie);
    const other = await loggedIn();
    expect(
      (
        await call('/api/auth/passkeys', {
          method: 'POST',
          body: device.register(stray, origin),
          cookie: other,
        })
      ).status,
    ).toBe(400);

    // 过期
    const old = await creationOptions(cookie);
    clock.advance(5 * minute);
    expect((await submit(device.register(old, origin))).status).toBe(400);

    // 要了好几次：前一个照样能用，用过的不能再用
    const earlier = await creationOptions(cookie);
    await creationOptions(cookie);
    const body = device.register(earlier, origin);
    expect((await submit(body)).status).toBe(201);
    expect((await submit(body)).status).toBe(400);

    expect(logs('auth.passkey_add_failed').map((entry) => entry.fields.reason)).toEqual([
      'challenge',
      'expired',
      'used',
    ]);
  });

  it('challenge 跨用途、跨站点、重启以前发的都不收（只换 challenge，别的照这一次拼）', async () => {
    const s = await setup();
    const device = fakePasskey();
    // CLI 的令牌在哪个站点都是同一个，绑的「登录」不变，只差站点
    const authorization = `Bearer ${s.service.cliToken}`;
    const addOptionsOn = async (via: SiteName) =>
      (await (
        await s.call('/api/auth/passkeys/options', {
          method: 'POST',
          body: { currentPassword: password },
          authorization,
          via,
        })
      ).json()) as PasskeyCreationOptions;
    const submit = (options: PasskeyCreationOptions, challenge = options.challenge) =>
      s.call('/api/auth/passkeys', {
        method: 'POST',
        body: device.register({ ...options, challenge }, s.origin),
        authorization,
      });
    const forAdd = await addOptionsOn('localhost');

    // 登录用的拿来添加
    expect((await submit(forAdd, (await s.requestOptions()).challenge)).status).toBe(400);
    // 公网地址上发的拿到 localhost 交
    expect((await submit(forAdd, (await addOptionsOn('public')).challenge)).status).toBe(400);
    // 重启以前发的（另一个核心服务，签名的密钥不同）
    const before = await setup();
    const stale = await before.creationOptions(await before.loggedIn());
    expect((await submit(forAdd, stale.challenge)).status).toBe(400);
    // 乱写的
    expect((await submit(forAdd, 'A'.repeat(75))).status).toBe(400);

    // 原样的照常能用
    expect((await submit(forAdd)).status).toBe(201);
    expect(s.logs('auth.passkey_add_failed').map((entry) => entry.fields.reason)).toEqual([
      'challenge',
      'challenge',
      'challenge',
      'challenge',
    ]);
  });

  it('每一项核对没过：400「通行密钥添加失败」，原因只进日志；什么都没存', async () => {
    const { add, loggedIn, list, logs, call, creationOptions, origin } = await setup();
    const cookie = await loggedIn();
    const spkiOf = (key: KeyObject) =>
      key.export({ format: 'der', type: 'spki' }).toString('base64url');
    const ecSpki = spkiOf(generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).publicKey);
    const shortRsa = spkiOf(generateKeyPairSync('rsa', { modulusLength: 1024 }).publicKey);
    const cases: Array<
      [string, Parameters<ReturnType<typeof fakePasskey>['register']>[2], number?]
    > = [
      ['type', { type: 'webauthn.get' }],
      ['challenge', { challenge: 'bm90LXRoZS1jaGFsbGVuZ2U' }],
      ['origin', { origin: 'https://evil.example' }],
      ['origin', { crossOrigin: true }],
      ['rp', { rpId: 'evil.example' }],
      ['flags', { flags: flags.up | flags.at }],
      ['flags', { flags: flags.uv | flags.at }],
      ['credential-id', { credentialIdInData: Buffer.from('another credential') }],
      ['credential-id', { noCredentialData: true }],
      ['credential-id', { id: 'c29tZXRoaW5nLWVsc2U' }],
      ['public-key', { publicKey: 'AAAA' }],
      ['public-key', { publicKey: null }],
      // EdDSA 的算法配 P-256 的钥匙
      ['public-key', { publicKey: ecSpki }, -8],
      // RSA 不足 2048 位
      ['public-key', { publicKey: shortRsa }, -257],
      // ES384：不收
      ['algorithm', { publicKeyAlgorithm: -35 }],
    ];

    for (const [, tweaks, algorithm] of cases) {
      const response = await add(
        cookie,
        fakePasskey({ algorithm: (algorithm ?? -7) as FakeAlgorithm }),
        tweaks,
      );
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: '通行密钥添加失败', code: 'passkey-failed' });
    }
    // 请求体不是浏览器给的样子
    await creationOptions(cookie);
    const malformed = await call('/api/auth/passkeys', {
      method: 'POST',
      body: { id: 'x', response: {} },
      cookie,
    });
    expect(malformed.status).toBe(400);

    expect(logs('auth.passkey_add_failed').map((entry) => entry.fields)).toEqual([
      ...cases.map(([reason]) => ({ ip: '127.0.0.1', reason })),
      { ip: '127.0.0.1', reason: 'malformed' },
    ]);
    expect(await list(cookie)).toEqual([]);
    expect(origin).toBe(`http://localhost:${testPort}`);
  });

  it('要登录；CLI 的令牌也能走（challenge 绑在令牌上）', async () => {
    const { call, service, origin } = await setup();
    const device = fakePasskey();

    expect(
      (
        await call('/api/auth/passkeys/options', {
          method: 'POST',
          body: { currentPassword: password },
        })
      ).status,
    ).toBe(401);
    expect((await call('/api/auth/passkeys', { method: 'POST', body: {} })).status).toBe(401);

    const headers = {
      host: sites.localhost.host,
      origin,
      authorization: `Bearer ${service.cliToken}`,
      ...json,
    };
    const options = (await (
      await service.bare('/api/auth/passkeys/options', {
        method: 'POST',
        headers,
        body: JSON.stringify({ currentPassword: password }),
      })
    ).json()) as PasskeyCreationOptions;
    const added = await service.bare('/api/auth/passkeys', {
      method: 'POST',
      headers,
      body: JSON.stringify(device.register(options, origin)),
    });
    expect(added.status).toBe(201);
  });
});

describe('登录', () => {
  it('第一步给浏览器的选项：challenge、rpId、验证用户、不列凭据（可发现的）、60 秒；不要登录', async () => {
    const { requestOptions } = await setup({ site: 'public' });

    const options = await requestOptions();

    expect(options).toEqual({
      challenge: expect.stringMatching(/^[A-Za-z0-9_-]{75}$/),
      rpId: 'luoli.example.com',
      allowCredentials: [],
      userVerification: 'required',
      timeout: 60_000,
    });
  });

  for (const algorithm of algorithms) {
    it(`完整流程（算法 ${algorithm}）：发 cookie，建一个通行密钥的登录，记下这把最近一次使用和签名计数；通知带名字`, async () => {
      const s = await setup({ site: 'public' });
      const device = fakePasskey({ algorithm });
      const admin = await s.loggedIn();
      expect((await s.add(admin, device)).status).toBe(201);
      s.clock.advance(minute);

      const response = await s.login(device, {}, { peer: '203.0.113.5' });

      expect(response.status).toBe(204);
      const [line = ''] = response.headers.getSetCookie();
      expect(line).toMatch(/^__Host-luoli_login=/);
      expect(line.split('; ')).toEqual(
        expect.arrayContaining([
          'Max-Age=2592000',
          'Path=/',
          'HttpOnly',
          'Secure',
          'SameSite=Strict',
        ]),
      );
      const cookie = cookieOf(response)!;
      expect((await s.call('/api/health', { cookie })).status).toBe(200);
      expect(
        s.service.webState.auth.login(tokenHashOf(cookie.slice(cookie.indexOf('=') + 1))),
      ).toMatchObject({ method: 'passkey', passkeyId: device.id, ip: '203.0.113.5' });
      expect(s.service.webState.auth.passkey(device.id)).toMatchObject({
        counter: 1,
        usedAt: s.clock.now(),
      });
      expect((await s.list(admin))[0]?.usedAt).toBe(s.clock.now().toISOString());
      expect(s.events.filter((event) => event.kind === 'login').at(-1)).toEqual({
        kind: 'login',
        method: 'passkey',
        passkey: 'Chrome · Android',
        ip: '203.0.113.5',
        userAgent: chromeAndroid,
      });
      expect(s.logs('auth.login').at(-1)?.fields).toEqual({ ip: '203.0.113.5', method: 'passkey' });
    });
  }

  it('同一个浏览器再登录时换掉原来那个', async () => {
    const s = await setup();
    const device = fakePasskey();
    const cookie = await s.loggedIn();
    await s.add(cookie, device);

    const response = await s.login(device, {}, { cookie });

    expect(response.status).toBe(204);
    expect((await s.call('/api/health', { cookie })).status).toBe(401);
  });

  it('每一项核对没过：401「通行密钥验证失败」，不发 cookie，原因只进日志（不记签名、challenge）', async () => {
    const s = await setup();
    const device = fakePasskey();
    const stranger = fakePasskey();
    const cookie = await s.loggedIn();
    await s.add(cookie, device);
    const otherKey = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey;
    const cases: Array<[string, Parameters<ReturnType<typeof fakePasskey>['login']>[2]]> = [
      ['type', { type: 'webauthn.create' }],
      ['challenge', { challenge: 'bm90LXRoZS1jaGFsbGVuZ2U' }],
      ['origin', { origin: 'https://evil.example' }],
      ['rp', { rpId: 'evil.example' }],
      ['flags', { flags: flags.up }],
      ['flags', { flags: flags.uv }],
      ['user-handle', { userHandle: 'c29tZW9uZS1lbHNl' }],
      ['user-handle', { userHandle: null }],
      ['signature', { badSignature: true }],
      ['signature', { signWith: otherKey }],
      ['unknown-credential', { rawId: stranger.id }],
    ];

    for (const [, tweaks] of cases) {
      const response = await s.login(device, tweaks);
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ error: '通行密钥验证失败', code: 'passkey-failed' });
      expect(response.headers.getSetCookie()).toEqual([]);
    }
    // 别的设备上的、没添加过的一把
    expect((await s.login(stranger)).status).toBe(401);

    const failed = s.logs('auth.passkey_failed');
    expect(failed.map((entry) => entry.fields)).toEqual([
      ...cases.map(([reason]) => ({ ip: '127.0.0.1', reason })),
      { ip: '127.0.0.1', reason: 'unknown-credential' },
    ]);
    expect(s.events.filter((event) => event.kind === 'login')).toHaveLength(1);
    // 核对都没过以后照常能登录
    expect((await s.login(device)).status).toBe(204);
  });

  it('challenge：过期（5 分钟）、用过的不收', async () => {
    const s = await setup();
    const device = fakePasskey();
    await s.add(await s.loggedIn(), device);

    const old = await s.requestOptions();
    s.clock.advance(5 * minute);
    const expired = await s.call('/api/auth/login/passkey', {
      method: 'POST',
      body: device.login(old, s.origin),
    });
    expect(expired.status).toBe(401);

    const options = await s.requestOptions();
    const body = device.login(options, s.origin);
    const submit = () => s.call('/api/auth/login/passkey', { method: 'POST', body });
    expect((await submit()).status).toBe(204);
    expect((await submit()).status).toBe(401);
    expect(s.logs('auth.passkey_failed').map((entry) => entry.fields.reason)).toEqual([
      'expired',
      'used',
    ]);
  });

  it('发出去的不记：外人刷了大量选项以后，本人先拿到的 challenge 照样能用', async () => {
    const s = await setup();
    const device = fakePasskey();
    await s.add(await s.loggedIn(), device);

    const mine = await s.requestOptions();
    for (let i = 0; i < 1000; i++) await s.requestOptions();

    const response = await s.call('/api/auth/login/passkey', {
      method: 'POST',
      body: device.login(mine, s.origin),
    });
    expect(response.status).toBe(204);
  });

  it('challenge 跨用途、跨站点、重启以前发的都不收（只换 challenge，别的照这一次拼）', async () => {
    const s = await setup();
    const device = fakePasskey();
    const cookie = await s.loggedIn();
    await s.add(cookie, device);
    const loginOptionsOn = async (via: SiteName) =>
      (await (
        await s.call('/api/auth/login/passkey/options', { method: 'POST', body: {}, via })
      ).json()) as PasskeyRequestOptions;
    const submit = (options: PasskeyRequestOptions, challenge = options.challenge) =>
      s.call('/api/auth/login/passkey', {
        method: 'POST',
        body: device.login({ ...options, challenge }, s.origin),
      });
    const forLogin = await loginOptionsOn('localhost');

    // 添加用的拿来登录
    expect((await submit(forLogin, (await s.creationOptions(cookie)).challenge)).status).toBe(401);
    // 公网地址上发的拿到 localhost 交
    expect((await submit(forLogin, (await loginOptionsOn('public')).challenge)).status).toBe(401);
    // 重启以前发的（另一个核心服务）
    const before = await setup();
    expect((await submit(forLogin, (await before.requestOptions()).challenge)).status).toBe(401);

    expect((await submit(forLogin)).status).toBe(204);
    expect(s.logs('auth.passkey_failed').map((entry) => entry.fields.reason)).toEqual([
      'challenge',
      'challenge',
      'challenge',
    ]);
  });

  it('签名计数：会涨的照常涨，倒退、不涨、变回 0 时拒绝；一直是 0 的（同步的通行密钥）不管', async () => {
    const s = await setup();
    const counting = fakePasskey();
    const synced = fakePasskey({ counting: false });
    const cookie = await s.loggedIn();
    await s.add(cookie, counting);
    await s.add(cookie, synced);

    expect((await s.login(counting)).status).toBe(204);
    expect((await s.login(counting)).status).toBe(204);
    expect(s.service.webState.auth.passkey(counting.id)?.counter).toBe(2);
    expect((await s.login(counting, { counter: 2 })).status).toBe(401);
    expect((await s.login(counting, { counter: 1 })).status).toBe(401);
    expect((await s.login(counting, { counter: 0 })).status).toBe(401);
    expect((await s.login(counting, { counter: 9 })).status).toBe(204);
    expect(s.service.webState.auth.passkey(counting.id)?.counter).toBe(9);

    for (let i = 0; i < 3; i++) expect((await s.login(synced)).status).toBe(204);
    expect(s.service.webState.auth.passkey(synced.id)?.counter).toBe(0);
    expect(s.logs('auth.passkey_failed').map((entry) => entry.fields.reason)).toEqual([
      'counter',
      'counter',
      'counter',
    ]);
  });

  it('密码登录被锁、合计那一道停了，通行密钥照常', async () => {
    const s = await setup();
    const device = fakePasskey();
    await s.add(await s.loggedIn(), device);
    const wrong = (peer: string) =>
      s.call('/api/auth/login', { method: 'POST', body: { password: 'wrong password!!' }, peer });

    for (let i = 0; i < 5; i++) await wrong('203.0.113.5');
    expect((await s.login(device, {}, { peer: '203.0.113.5' })).status).toBe(204);
    for (let i = 0; i < 15; i++) await wrong(`198.51.100.${i}`);
    const paused = await s.call('/api/auth/login', { method: 'POST', body: { password } });
    expect(await paused.json()).toMatchObject({ code: 'paused' });

    expect((await s.login(device, {}, { peer: '198.51.100.1' })).status).toBe(204);
  });

  it('日志里没有签名、challenge、令牌', async () => {
    const s = await setup();
    const device = fakePasskey();
    await s.add(await s.loggedIn(), device);
    const options = await s.requestOptions();
    const body = device.login(options, s.origin, { badSignature: true });

    await s.call('/api/auth/login/passkey', { method: 'POST', body });

    const text = JSON.stringify(s.service.entries);
    expect(text).not.toContain(options.challenge);
    expect(text).not.toContain(body.response.signature);
  });
});

describe('列表、改名、删除', () => {
  it('列表按添加的先后；没用过的没有 usedAt', async () => {
    const s = await setup();
    const cookie = await s.loggedIn();
    const one = fakePasskey();
    const two = fakePasskey();
    await s.add(cookie, one, {}, edgeWindows);
    s.clock.advance(minute);
    await s.add(cookie, two);

    expect(await s.list(cookie)).toEqual([
      { id: one.id, name: 'Edge · Windows', createdAt: '2026-12-18T08:00:00.000Z' },
      { id: two.id, name: 'Chrome · Android', createdAt: '2026-12-18T08:01:00.000Z' },
    ]);
  });

  it('改名：去掉首尾空白，1–64 个字符，不许换行等控制字符；没有这一把 404', async () => {
    const s = await setup();
    const cookie = await s.loggedIn();
    const device = fakePasskey();
    await s.add(cookie, device);
    const rename = (name: unknown, id = device.id) =>
      s.call(`/api/auth/passkeys/${id}`, { method: 'PATCH', body: { name }, cookie });

    const renamed = await rename('  书房的电脑  ');
    expect(renamed.status).toBe(200);
    expect(await renamed.json()).toMatchObject({ id: device.id, name: '书房的电脑' });
    expect((await rename('键'.repeat(64))).status).toBe(200);

    for (const bad of ['', '   ', '键'.repeat(65), 42]) {
      const response = await rename(bad);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({
        error: '名称须为 1 至 64 个字符',
        code: 'invalid-name',
      });
    }
    const control = await rename('第一行\n第二行');
    expect(await control.json()).toEqual({
      error: '名称不可包含换行等控制字符',
      code: 'invalid-name',
    });
    const missing = await rename('别的', 'bm9uZQ');
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: '通行密钥不存在', code: 'not-found' });
    expect((await s.list(cookie))[0]?.name).toBe('键'.repeat(64));
  });

  it('删除：删掉这一把，连同用它建的登录（开着的连接马上断开）；别的登录不动；通知带名字；没有这一把 404；删完最后一把 passkeyAdded 为 false', async () => {
    const s = await setup();
    const cookie = await s.loggedIn();
    const device = fakePasskey();
    const kept = fakePasskey();
    await s.add(cookie, device);
    await s.add(cookie, kept);
    const viaPasskey = cookieOf(await s.login(device))!;
    const viaPasskeyAgain = cookieOf(await s.login(device))!;
    const viaKept = cookieOf(await s.login(kept))!;
    const ended = await s.events$(viaPasskey);
    const stillOpen = await s.events$(viaKept);

    const removed = await s.call(`/api/auth/passkeys/${device.id}`, { method: 'DELETE', cookie });

    expect(removed.status).toBe(204);
    expect(removed.headers.getSetCookie()).toEqual([]);
    expect((await s.list(cookie)).map((item) => item.id)).toEqual([kept.id]);
    expect(await ended()).toBe(true);
    expect(await stillOpen(200)).toBe(false);
    for (const gone of [viaPasskey, viaPasskeyAgain]) {
      expect((await s.call('/api/health', { cookie: gone })).status).toBe(401);
    }
    for (const alive of [cookie, viaKept]) {
      expect((await s.call('/api/health', { cookie: alive })).status).toBe(200);
    }
    expect((await s.login(device)).status).toBe(401);
    expect(s.events.filter((event) => event.kind === 'passkey-deleted')).toEqual([
      {
        kind: 'passkey-deleted',
        passkey: 'Chrome · Android',
        ip: '127.0.0.1',
        userAgent: chromeAndroid,
      },
    ]);
    expect(s.logs('auth.passkey_deleted').map((entry) => entry.fields)).toEqual([
      { ip: '127.0.0.1', logins: 2 },
    ]);
    expect(
      (await s.call(`/api/auth/passkeys/${device.id}`, { method: 'DELETE', cookie })).status,
    ).toBe(404);

    // 删最后一把
    expect(
      (await s.call(`/api/auth/passkeys/${kept.id}`, { method: 'DELETE', cookie })).status,
    ).toBe(204);
    expect(((await (await s.call('/api/auth')).json()) as AuthStatus).passkeyAdded).toBe(false);
  });

  it('删除的人自己正是用这一把登录的：当前这个也撤，照常回 204，清掉 cookie', async () => {
    const s = await setup();
    const device = fakePasskey();
    await s.add(await s.loggedIn(), device);
    const mine = cookieOf(await s.login(device))!;

    const removed = await s.call(`/api/auth/passkeys/${device.id}`, {
      method: 'DELETE',
      cookie: mine,
    });

    expect(removed.status).toBe(204);
    const [line = ''] = removed.headers.getSetCookie();
    expect(line).toMatch(/^luoli_login=;/);
    expect(line).toContain('Max-Age=0');
    expect((await s.call('/api/health', { cookie: mine })).status).toBe(401);
    expect(
      ((await (await s.call('/api/auth', { cookie: mine })).json()) as AuthStatus).loggedIn,
    ).toBe(false);
  });

  it('都要登录', async () => {
    const s = await setup();
    expect((await s.call('/api/auth/passkeys')).status).toBe(401);
    expect(
      (await s.call('/api/auth/passkeys/x', { method: 'PATCH', body: { name: 'a' } })).status,
    ).toBe(401);
    expect((await s.call('/api/auth/passkeys/x', { method: 'DELETE' })).status).toBe(401);
  });
});
