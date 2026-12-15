import { generateKeyPairSync, verify, type KeyObject } from 'node:crypto';
import { describe, expect, it, onTestFinished } from 'vitest';
import { ServiceConfigError, type ServiceEnv } from '@luoli/plugin-api';
import { trialPlugin } from '../../src/plugin-test-api.js';
import { qweatherService } from './index.js';
import { backdateSeconds, qweatherAuth, renewSeconds, tokenSeconds } from './jwt.js';

/** 现生成一对 Ed25519 密钥，私钥写成 PEM */
function ed25519(): { publicKey: KeyObject; pem: string } {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  return { publicKey, pem };
}

/** 服务拿到的凭据：私钥是内容（由文件给出时核心服务读好了再给） */
function envWith(pem: string): ServiceEnv {
  return {
    QWEATHER_API_HOST: 'abc123.def.qweatherapi.com',
    QWEATHER_DEVELOPER_ID: 'DEVELOPER01',
    QWEATHER_PROJECT_ID: 'PROJECT0001',
    QWEATHER_KEY_ID: 'KEYID00001',
    QWEATHER_PRIVATE_KEY: pem,
  };
}

/** 拆开 Authorization 里的 token：三段的原文与解出来的头、内容 */
function parse(headers: Record<string, string>) {
  const match = /^Bearer (.+)$/.exec(headers.Authorization ?? '');
  expect(match).not.toBeNull();
  const token = match![1]!;
  const [header, payload, signature] = token.split('.') as [string, string, string];
  const decode = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
  return { token, header, payload, signature, head: decode(header), body: decode(payload) };
}

function configError(run: () => unknown): string {
  let error: unknown;
  try {
    run();
  } catch (caught) {
    error = caught;
  }
  expect(error).toBeInstanceOf(ServiceConfigError);
  return (error as ServiceConfigError).message;
}

describe('JWT', () => {
  it('三段：头是 EdDSA 和凭据 ID，内容是开发者 ID、项目 ID、iat、exp，不带别的；用公钥验得过；都是 Base64URL', () => {
    const { publicKey, pem } = ed25519();
    const sign = qweatherAuth(envWith(pem));
    const now = new Date('2026-11-16T08:00:00Z');
    const { token, header, payload, signature, head, body } = parse(sign({ now }));

    expect(head).toEqual({ alg: 'EdDSA', kid: 'KEYID00001' });
    const iat = now.getTime() / 1000 - backdateSeconds;
    expect(body).toEqual({ iss: 'DEVELOPER01', sub: 'PROJECT0001', iat, exp: iat + tokenSeconds });
    expect(token).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    expect(
      verify(
        null,
        Buffer.from(`${header}.${payload}`),
        publicKey,
        Buffer.from(signature, 'base64url'),
      ),
    ).toBe(true);
    // 别的公钥验不过
    expect(
      verify(
        null,
        Buffer.from(`${header}.${payload}`),
        generateKeyPairSync('ed25519').publicKey,
        Buffer.from(signature, 'base64url'),
      ),
    ).toBe(false);
  });

  it('iat、exp 跟着给的时间走；没快过期时复用，剩不到 1 分钟时重签；时间往回拨到签发之前也重签', () => {
    const { pem } = ed25519();
    const sign = qweatherAuth(envWith(pem));
    const start = Date.parse('2026-11-16T08:00:00Z');
    const at = (seconds: number) => parse(sign({ now: new Date(start + seconds * 1000) }));

    const first = at(0);
    expect(first.body.iat).toBe(start / 1000 - backdateSeconds);
    // exp = start + 870 秒；剩不到 60 秒（过了 start + 810 秒）才重签
    const reuseUntil = tokenSeconds - backdateSeconds - renewSeconds;
    expect(at(1).token).toBe(first.token);
    expect(at(reuseUntil).token).toBe(first.token);

    const renewed = at(reuseUntil + 1);
    expect(renewed.token).not.toBe(first.token);
    expect(renewed.body.iat).toBe(start / 1000 + reuseUntil + 1 - backdateSeconds);
    expect(renewed.body.exp).toBe(renewed.body.iat + tokenSeconds);
    expect(at(reuseUntil + 2).token).toBe(renewed.token);

    const back = at(-3600);
    expect(back.body.iat).toBe(start / 1000 - 3600 - backdateSeconds);
  });

  it('私钥不是 PEM 格式的私钥、不是 Ed25519 的时报配置有误，说的是 QWEATHER_PRIVATE_KEY；说明里没有密钥的内容', () => {
    const garbage = configError(() => qweatherAuth(envWith('这不是私钥')));
    expect(garbage).toBe('QWEATHER_PRIVATE_KEY 不是 PEM 格式的私钥');

    const { privateKey: ec } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const ecPem = ec.export({ type: 'pkcs8', format: 'pem' }).toString();
    const wrongType = configError(() => qweatherAuth(envWith(ecPem)));
    expect(wrongType).toBe('QWEATHER_PRIVATE_KEY 不是 Ed25519 私钥（是 ec）');

    const { publicKey } = ed25519();
    const publicPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
    expect(configError(() => qweatherAuth(envWith(publicPem)))).toBe(
      'QWEATHER_PRIVATE_KEY 不是 PEM 格式的私钥',
    );

    for (const message of [garbage, wrongType]) {
      expect(message).not.toContain(ecPem.split('\n')[1]!);
    }
  });
});

describe('和风天气的声明', () => {
  /** 照核心服务的接法装上这个插件，取它注册以后整理成的声明 */
  async function installed() {
    const trial = await trialPlugin(new URL('.', import.meta.url));
    onTestFinished(() => trial.dispose());
    return trial.plugin()!;
  }

  it('插件只有这一个服务，没有自己的工具和设置项', async () => {
    const qweatherPlugin = await installed();
    expect(qweatherPlugin.name).toBe('qweather');
    expect(qweatherPlugin.title).toBe('和风天气');
    expect(qweatherPlugin.tools).toEqual([]);
    expect(qweatherPlugin.settings).toEqual([]);
    expect(qweatherPlugin.services).toEqual([qweatherService]);
  });

  it('五项凭据：私钥是密钥、多行，也可以由 QWEATHER_PRIVATE_KEY_FILE 指的文件给出；服务的 env 就是这五个', async () => {
    const qweatherPlugin = await installed();
    expect(qweatherPlugin.credentials).toEqual([
      { name: 'QWEATHER_API_HOST', title: '主机名' },
      { name: 'QWEATHER_DEVELOPER_ID', title: '开发者 ID' },
      { name: 'QWEATHER_PROJECT_ID', title: '项目 ID' },
      { name: 'QWEATHER_KEY_ID', title: '凭据 ID' },
      {
        name: 'QWEATHER_PRIVATE_KEY',
        title: '私钥',
        secret: true,
        multiline: true,
        fileEnv: 'QWEATHER_PRIVATE_KEY_FILE',
      },
    ]);
    expect(qweatherService.env).toEqual(qweatherPlugin.credentials.map(({ name }) => name));
  });

  it('护栏的默认值：每天最多 1500 次、最短间隔 300 秒（设置 QWEATHER_MAX_REQUESTS_PER_DAY、QWEATHER_MIN_INTERVAL_MINUTES 能改）', () => {
    expect(qweatherService.limits).toEqual({ minIntervalSeconds: 300, maxRequestsPerDay: 1500 });
  });

  it('六个接口的 id、路径、查询参数；分钟级降水没有路径参数，经纬度是查询参数 location', () => {
    expect(
      qweatherService.endpoints.map(({ id, path, query }) => [id, path, query.join(',')]),
    ).toEqual([
      ['city_lookup', '/geo/v2/city/lookup', 'location,adm,range,number,lang'],
      ['weather_now', '/weather/v1/current/{latitude}/{longitude}', 'localTime,lang'],
      ['weather_minutely', '/v7/minutely/5m', 'location,lang'],
      ['weather_hourly', '/weather/v1/hourly/{latitude}/{longitude}', 'hours,localTime,lang'],
      ['weather_daily', '/weather/v1/daily/{latitude}/{longitude}', 'days,localTime,lang'],
      ['weather_alert', '/weatheralert/v1/current/{latitude}/{longitude}', 'localTime,lang'],
    ]);
  });

  it('地址：主机名前面加 https://；带了 https://、结尾的 / 也认；不是主机名时报配置有误', () => {
    const baseUrl = qweatherService.baseUrl as (env: ServiceEnv) => string;
    const of = (host: string) => baseUrl({ ...envWith('x'), QWEATHER_API_HOST: host });
    expect(of('abc123.def.qweatherapi.com')).toBe('https://abc123.def.qweatherapi.com');
    expect(of(' https://abc123.def.qweatherapi.com/ ')).toBe('https://abc123.def.qweatherapi.com');
    expect(configError(() => of('abc.qweatherapi.com/v7'))).toBe(
      'QWEATHER_API_HOST 要写账号专属的主机名，如 abc123.def.qweatherapi.com',
    );
    expect(configError(() => of('http://abc.qweatherapi.com'))).toBe(
      'QWEATHER_API_HOST 要写账号专属的主机名，如 abc123.def.qweatherapi.com',
    );
  });

  it('认证是自己写的那种，装配时用的就是 qweatherAuth', () => {
    const { pem } = ed25519();
    const auth = qweatherService.auth;
    if (auth?.type !== 'custom') throw new Error('应当是自己写的认证');
    const headers = auth.setup(envWith(pem))({ now: new Date('2026-11-16T08:00:00Z') });
    expect(parse(headers).head.alg).toBe('EdDSA');
  });
});
