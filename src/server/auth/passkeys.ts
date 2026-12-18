import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { z } from 'zod';
import type { Logger } from '../../core/index.js';
import { invalid } from '../api.js';
import type {
  PasskeyAddOptionsRequest,
  PasskeyCreationOptions,
  PasskeyItem,
  PasskeyRenameRequest,
  PasskeyRequestOptions,
  PasskeysResponse,
} from '../types.js';
import { createChallenges, type ChallengeBinding } from './challenge.js';
import type { AppEnv, Credential } from './context.js';
import { deviceName } from './device.js';
import type { AuthEvent, Fail } from './service.js';
import type { AuthStore, PasskeyRecord } from './store.js';
import {
  authenticationBody,
  passkeyAlgorithms,
  registrationBody,
  toBase64url,
  verifyAuthentication,
  verifyRegistration,
  type PasskeyFailure,
  type Site,
} from './webauthn.js';

// 通行密钥的接口（ADR-0034），挂在 /api/auth 下：添加（先验当前密码，再交给浏览器）、用它登录、列表、改名、删除。
// 核对的细节见 webauthn.ts。challenge 发出去的不记，自己带着签名和发出时间（见 challenge.ts）：5 分钟内有效，
// 全部核对通过才记为用过；签名的密钥每次启动换，重启以后发过的都作废（浏览器那一步本来就只等 60 秒）

/** 给浏览器的 timeout：通行密钥的弹窗等多久 */
export const passkeyTimeoutMs = 60_000;

/** 通行密钥的名字最多这么多个字符 */
export const maxPasskeyNameChars = 64;

/** 给面板的字（新写的，等用户审） */
const texts = {
  unavailable: '此地址不可使用通行密钥',
  addFailed: '通行密钥添加失败',
  loginFailed: '通行密钥验证失败',
  nameLength: `名称须为 1 至 ${maxPasskeyNameChars} 个字符`,
  nameControl: '名称不可包含换行等控制字符',
  notFound: '通行密钥不存在',
} as const;

// 控制字符（含换行、制表符）和 Unicode 的行、段分隔符：名字要写进登录通知的一行里
const controlChars = /[\p{Cc}\u2028\u2029]/u;

/** 一把通行密钥给面板的样子 */
function itemOf({ id, name, createdAt, usedAt }: PasskeyRecord): PasskeyItem {
  return {
    id,
    name,
    createdAt: createdAt.toISOString(),
    ...(usedAt ? { usedAt: usedAt.toISOString() } : {}),
  };
}

/** 名字截到最多 maxPasskeyNameChars 个字符（按码点数） */
const clip = (name: string) => [...name].slice(0, maxPasskeyNameChars).join('');

export function createPasskeyRoutes({
  store,
  logger,
  now,
  assistantName,
  webName,
  tooLarge,
  fail,
  withPassword,
  blocked,
  startLogin,
  userAgentOf,
  emit,
  revoked,
  clearCookie,
}: {
  store: AuthStore;
  logger: Logger;
  now: () => Date;
  /** 站点名称（LUOLI_NAME） */
  assistantName: () => string;
  /** 系统的通行密钥选择框里这个账号的名字（LUOLI_WEB_NAME；只有一个账号，没有用户名） */
  webName: () => string;
  /** 请求体太大时 413 */
  tooLarge: MiddlewareHandler<AppEnv>;
  fail: Fail;
  /** 验当前密码（规矩同改密码），对了做 then */
  withPassword: (
    c: Context<AppEnv>,
    password: string,
    during: 'passkey',
    then: () => Promise<Response> | Response,
  ) => Promise<Response>;
  /** 这个 IP 此刻试不了密码时的 429 */
  blocked: (c: Context<AppEnv>) => Response | undefined;
  startLogin: (
    c: Context<AppEnv>,
    how: { method: 'passkey'; passkeyId: string; passkey: string },
  ) => void;
  userAgentOf: (c: Context<AppEnv>) => string;
  emit: (event: AuthEvent) => void;
  /** 撤掉了登录：SSE 马上重查 */
  revoked: () => void;
  clearCookie: (c: Context<AppEnv>) => void;
}) {
  const challenges = createChallenges(() => now().getTime());

  /** 添加用的绑发起添加的那个登录（CLI 的令牌算一个） */
  const addBinding = (credential: Credential | undefined, rpId: string): ChallengeBinding => ({
    purpose: 'add',
    rpId,
    owner: credential?.kind === 'login' ? credential.tokenHash : 'cli',
  });

  /** 这次请求所在的站点能用通行密钥时给出 rpId、origin */
  function siteOf(c: Context<AppEnv>): Site | undefined {
    const { origin, rpId } = c.get('site');
    return rpId === undefined ? undefined : { origin, rpId };
  }

  const unavailable = (c: Context<AppEnv>) =>
    fail(c, 400, 'passkey-unavailable', texts.unavailable);

  const bodyOf = (c: Context<AppEnv>) => c.req.json().catch(() => undefined);

  const addOptionsBody = z.object({
    currentPassword: z.string(),
  }) satisfies z.ZodType<PasskeyAddOptionsRequest>;
  const renameBody = z.object({ name: z.string() }) satisfies z.ZodType<PasskeyRenameRequest>;

  function addFailed(c: Context<AppEnv>, reason: PasskeyFailure | 'duplicate') {
    logger.warn({ ip: c.get('ip'), reason }, 'auth.passkey_add_failed');
    return fail(c, 400, 'passkey-failed', texts.addFailed);
  }

  function loginFailed(c: Context<AppEnv>, reason: PasskeyFailure) {
    logger.warn({ ip: c.get('ip'), reason }, 'auth.passkey_failed');
    return fail(c, 401, 'passkey-failed', texts.loginFailed);
  }

  return (
    new Hono<AppEnv>()
      // 添加的第一步：验当前密码，给浏览器的选项
      .post('/passkeys/options', tooLarge, async (c) => {
        const site = siteOf(c);
        if (!site) return unavailable(c);
        const refused = blocked(c);
        if (refused) return refused;
        const body = addOptionsBody.safeParse(await bodyOf(c));
        if (!body.success) return invalid(body, c)!;
        const binding = addBinding(c.get('credential'), site.rpId);
        return withPassword(c, body.data.currentPassword, 'passkey', () => {
          const handle = toBase64url(store.userHandle());
          const account = webName();
          return c.json<PasskeyCreationOptions>({
            challenge: challenges.issue(binding),
            rp: { id: site.rpId, name: assistantName() },
            user: { id: handle, name: account, displayName: account },
            pubKeyCredParams: passkeyAlgorithms.map((alg) => ({ type: 'public-key', alg })),
            timeout: passkeyTimeoutMs,
            excludeCredentials: store.passkeys().map(({ id }) => ({ type: 'public-key', id })),
            authenticatorSelection: {
              residentKey: 'required',
              requireResidentKey: true,
              userVerification: 'required',
            },
            attestation: 'none',
          });
        });
      })
      // 添加的第二步：核对浏览器给的结果，存下
      .post('/passkeys', tooLarge, async (c) => {
        const site = siteOf(c);
        if (!site) return unavailable(c);
        const body = registrationBody.safeParse(await bodyOf(c));
        if (!body.success) return addFailed(c, 'malformed');
        const binding = addBinding(c.get('credential'), site.rpId);
        const result = verifyRegistration(body.data, {
          site,
          challenge: (value) => challenges.check(value, binding),
        });
        if (!result.ok) return addFailed(c, result.reason);
        // 核对通过就算用过（和上面的核对在同一拍里，没有 await，并发的同一份交不进来两次）
        challenges.spend(result.challenge);
        const userAgent = userAgentOf(c);
        const record: PasskeyRecord = {
          ...result.passkey,
          name: clip(deviceName(userAgent)),
          createdAt: now(),
        };
        if (!store.addPasskey(record)) return addFailed(c, 'duplicate');
        const ip = c.get('ip');
        logger.info({ ip }, 'auth.passkey_added');
        emit({ kind: 'passkey-added', passkey: record.name, ip, userAgent });
        return c.json<PasskeyItem>(itemOf(record), 201);
      })
      .get('/passkeys', (c) => c.json<PasskeysResponse>({ passkeys: store.passkeys().map(itemOf) }))
      .patch('/passkeys/:id', tooLarge, async (c) => {
        const body = renameBody.safeParse(await bodyOf(c));
        const name = body.success ? body.data.name.trim() : '';
        const length = [...name].length;
        if (length === 0 || length > maxPasskeyNameChars) {
          return fail(c, 400, 'invalid-name', texts.nameLength);
        }
        if (controlChars.test(name)) return fail(c, 400, 'invalid-name', texts.nameControl);
        const renamed = store.renamePasskey(c.req.param('id'), name);
        if (!renamed) return fail(c, 404, 'not-found', texts.notFound);
        logger.info({ ip: c.get('ip') }, 'auth.passkey_renamed');
        return c.json<PasskeyItem>(itemOf(renamed));
      })
      // 删除：连同用它建的登录（手机丢了，删掉它的通行密钥，那台手机的登录跟着失效）；删的人自己正是用这一把登录的，
      // 当前这个也撤，照常回成功、清掉 cookie
      .delete('/passkeys/:id', (c) => {
        const removed = store.removePasskey(c.req.param('id'));
        if (!removed) return fail(c, 404, 'not-found', texts.notFound);
        const ip = c.get('ip');
        logger.info({ ip, logins: removed.logins }, 'auth.passkey_deleted');
        emit({
          kind: 'passkey-deleted',
          passkey: removed.passkey.name,
          ip,
          userAgent: userAgentOf(c),
        });
        if (removed.logins > 0) revoked();
        const credential = c.get('credential');
        if (credential?.kind === 'login' && !store.login(credential.tokenHash)) clearCookie(c);
        return c.body(null, 204);
      })
      // 登录的第一步（不要登录）：给浏览器的选项。不进密码的限速
      .post('/login/passkey/options', (c) => {
        const site = siteOf(c);
        if (!site) return unavailable(c);
        return c.json<PasskeyRequestOptions>({
          challenge: challenges.issue({ purpose: 'login', rpId: site.rpId }),
          rpId: site.rpId,
          allowCredentials: [],
          userVerification: 'required',
          timeout: passkeyTimeoutMs,
        });
      })
      // 登录的第二步（不要登录）：核对浏览器给的结果，建一个登录
      .post('/login/passkey', tooLarge, async (c) => {
        const site = siteOf(c);
        if (!site) return unavailable(c);
        const body = authenticationBody.safeParse(await bodyOf(c));
        if (!body.success) return loginFailed(c, 'malformed');
        const result = verifyAuthentication(body.data, {
          site,
          challenge: (value) => challenges.check(value, { purpose: 'login', rpId: site.rpId }),
          passkey: (id) => store.passkey(id),
          userHandle: store.userHandle(),
        });
        if (!result.ok) return loginFailed(c, result.reason);
        // 全部核对通过才记为用过：只有手里有通行密钥的人才能往「用过的」里加东西
        challenges.spend(result.challenge);
        const { passkey, counter } = result;
        store.usePasskey(passkey.id, counter, now());
        startLogin(c, { method: 'passkey', passkeyId: passkey.id, passkey: passkey.name });
        return c.body(null, 204);
      })
  );
}
