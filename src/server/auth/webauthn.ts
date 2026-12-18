import {
  createHash,
  createPublicKey,
  verify as verifySignature,
  type KeyObject,
} from 'node:crypto';
import { z } from 'zod';
import type { PasskeyAlgorithm, PasskeyRecord } from './store.js';

// 通行密钥（WebAuthn）的核对，只用 Node 自带的 crypto（ADR-0034：不加依赖）。
// 添加时用浏览器直接给出的公钥（credential.toJSON() 里的 response.publicKey，SPKI）和算法，不验来历证明
// （attestation 为 none，不解 attestationObject）；登录时核对 authenticatorData 开头的固定字段，用存着的公钥验签名。
// 浏览器那一半用 Chrome 的 PublicKeyCredential.parseCreationOptionsFromJSON、parseRequestOptionsFromJSON 和
// credential.toJSON()，二进制的字段都是 base64url

/** 收的三种签名算法（COSE 的编号），也是给浏览器的次序：EdDSA、ES256、RS256 */
export const passkeyAlgorithms: readonly PasskeyAlgorithm[] = [-8, -7, -257];

/** 这次请求所在的站点：通行密钥绑的域名（rpId）和浏览器里该有的 origin */
export type Site = { rpId: string; origin: string };

/** 核对没过的原因（只进日志） */
export type PasskeyFailure =
  | 'malformed'
  | 'type'
  | 'challenge'
  | 'expired'
  | 'used'
  | 'origin'
  | 'rp'
  | 'flags'
  | 'credential-id'
  | 'algorithm'
  | 'public-key'
  | 'unknown-credential'
  | 'user-handle'
  | 'signature'
  | 'counter';

/**
 * 核对 clientDataJSON 里的 challenge（见 challenge.ts）：ok 有效；unknown 不是发给这一次的；expired 过期；used 用过。
 * 这里不记为用过：全部核对通过以后由调用方记（结果里带着这个 challenge）
 */
export type ChallengeCheck = (challenge: string) => 'ok' | 'unknown' | 'expired' | 'used';

/** base64url（不带 =；带了也认） */
const base64url = z.string().regex(/^[A-Za-z0-9_-]*={0,2}$/);

/** 添加时浏览器给的 credential.toJSON()（只取用得上的几样） */
export const registrationBody = z.object({
  id: base64url,
  rawId: base64url,
  type: z.literal('public-key'),
  response: z.object({
    clientDataJSON: base64url,
    authenticatorData: base64url,
    /** 没有时是浏览器给不出这种算法的 SPKI（只请求了它认得的三种，不该没有） */
    publicKey: base64url.optional(),
    publicKeyAlgorithm: z.number().int(),
  }),
});

/** 登录时浏览器给的 credential.toJSON()（只取用得上的几样） */
export const authenticationBody = z.object({
  id: base64url,
  rawId: base64url,
  type: z.literal('public-key'),
  response: z.object({
    clientDataJSON: base64url,
    authenticatorData: base64url,
    signature: base64url,
    userHandle: base64url.nullish(),
  }),
});

export type RegistrationBody = z.infer<typeof registrationBody>;
export type AuthenticationBody = z.infer<typeof authenticationBody>;

/** 随机的 challenge、凭据 id 这样的二进制写成 base64url（不带 =） */
export function toBase64url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64url');
}

/** 规范的写法：解开再写回（去掉 =），存、比较凭据 id 都用它 */
export function canonicalId(id: string): string {
  return toBase64url(Buffer.from(id, 'base64url'));
}

const sha256 = (data: Uint8Array) => createHash('sha256').update(data).digest();

/** clientDataJSON 里用得上的几样 */
type ClientData = { type: string; challenge: string; origin: string; crossOrigin?: unknown };

function readClientData(bytes: Uint8Array): ClientData | undefined {
  try {
    const data: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (typeof data !== 'object' || data === null) return undefined;
    const { type, challenge, origin, crossOrigin } = data as Record<string, unknown>;
    if (typeof type !== 'string' || typeof challenge !== 'string' || typeof origin !== 'string') {
      return undefined;
    }
    return { type, challenge, origin, crossOrigin };
  } catch {
    return undefined;
  }
}

/** authenticatorData 的标志位：用户在场（UP）、验证过用户（UV）、带凭据数据（AT） */
const flagUp = 0x01;
const flagUv = 0x04;
const flagAt = 0x40;

/**
 * authenticatorData：rpIdHash（32 字节）、标志（1）、签名计数（4，大端）；带凭据数据时接着 AAGUID（16）、凭据 id 的
 * 长度（2，大端）、凭据 id、公钥（COSE，不解）。太短时 undefined
 */
function readAuthenticatorData(bytes: Uint8Array) {
  if (bytes.length < 37) return undefined;
  const view = Buffer.from(bytes);
  const flags = view[32]!;
  const result = {
    rpIdHash: view.subarray(0, 32),
    up: (flags & flagUp) !== 0,
    uv: (flags & flagUv) !== 0,
    counter: view.readUInt32BE(33),
    credentialId: undefined as Buffer | undefined,
  };
  if ((flags & flagAt) === 0) return result;
  if (view.length < 55) return undefined;
  const length = view.readUInt16BE(53);
  if (view.length < 55 + length) return undefined;
  result.credentialId = view.subarray(55, 55 + length);
  return result;
}

type Common = { site: Site; challenge: ChallengeCheck };

/**
 * 两样都要核对的：id 和 rawId 是同一个，clientDataJSON 的 type、challenge、origin（不许跨源嵌入），authenticatorData 的
 * rpIdHash、UP 和 UV
 */
function checkCommon(
  {
    id,
    rawId,
    response,
  }: { id: string; rawId: string; response: { clientDataJSON: string; authenticatorData: string } },
  type: 'webauthn.create' | 'webauthn.get',
  { site, challenge }: Common,
) {
  if (canonicalId(id) !== canonicalId(rawId))
    return { ok: false, reason: 'credential-id' } as const;
  const clientDataBytes = Buffer.from(response.clientDataJSON, 'base64url');
  const clientData = readClientData(clientDataBytes);
  if (!clientData) return { ok: false, reason: 'malformed' } as const;
  if (clientData.type !== type) return { ok: false, reason: 'type' } as const;
  const verdict = challenge(clientData.challenge);
  if (verdict === 'unknown') return { ok: false, reason: 'challenge' } as const;
  if (verdict === 'expired') return { ok: false, reason: 'expired' } as const;
  if (verdict === 'used') return { ok: false, reason: 'used' } as const;
  if (clientData.origin !== site.origin || clientData.crossOrigin === true) {
    return { ok: false, reason: 'origin' } as const;
  }
  const authenticatorDataBytes = Buffer.from(response.authenticatorData, 'base64url');
  const authenticatorData = readAuthenticatorData(authenticatorDataBytes);
  if (!authenticatorData) return { ok: false, reason: 'malformed' } as const;
  if (!authenticatorData.rpIdHash.equals(sha256(Buffer.from(site.rpId)))) {
    return { ok: false, reason: 'rp' } as const;
  }
  if (!authenticatorData.up || !authenticatorData.uv)
    return { ok: false, reason: 'flags' } as const;
  return {
    ok: true,
    challenge: clientData.challenge,
    clientDataBytes,
    authenticatorDataBytes,
    authenticatorData,
  } as const;
}

/** RSA 的钥匙至少这么多位（真的设备都是 2048 位以上） */
export const minRsaBits = 2048;

/**
 * 公钥（SPKI 的 DER）读得出来，种类和算法对得上：EdDSA 是 Ed25519，ES256 是 P-256，RS256 是至少 2048 位的 RSA
 */
function publicKeyOf(der: Uint8Array, algorithm: PasskeyAlgorithm): KeyObject | undefined {
  let key: KeyObject;
  try {
    key = createPublicKey({ key: Buffer.from(der), format: 'der', type: 'spki' });
  } catch {
    return undefined;
  }
  switch (algorithm) {
    case -8:
      return key.asymmetricKeyType === 'ed25519' ? key : undefined;
    case -7:
      return key.asymmetricKeyType === 'ec' && key.asymmetricKeyDetails?.namedCurve === 'prime256v1'
        ? key
        : undefined;
    case -257:
      return key.asymmetricKeyType === 'rsa' &&
        (key.asymmetricKeyDetails?.modulusLength ?? 0) >= minRsaBits
        ? key
        : undefined;
  }
}

/** 验签名：ES256 的签名是 DER 的，EdDSA 不带摘要算法，RS256 是 PKCS#1 v1.5。签名的格式不对时（会抛错）算没过 */
function signatureValid(
  algorithm: PasskeyAlgorithm,
  key: KeyObject,
  signed: Buffer,
  signature: Buffer,
): boolean {
  try {
    switch (algorithm) {
      case -8:
        return verifySignature(null, signed, key, signature);
      case -7:
        return verifySignature('sha256', signed, { key, dsaEncoding: 'der' }, signature);
      case -257:
        return verifySignature('sha256', signed, key, signature);
    }
  } catch {
    return false;
  }
}

const isAlgorithm = (value: number): value is PasskeyAlgorithm =>
  (passkeyAlgorithms as readonly number[]).includes(value);

/**
 * 添加时核对的结果：过了时是要存的那几样（名字、时间由调用方给），和用掉的 challenge（调用方记为用过）
 */
export type RegistrationResult =
  | {
      ok: true;
      passkey: Pick<PasskeyRecord, 'id' | 'publicKey' | 'algorithm' | 'counter'>;
      challenge: string;
    }
  | { ok: false; reason: PasskeyFailure };

/**
 * 核对添加时浏览器给的结果：type 是 webauthn.create，challenge、origin、rpIdHash、UP 和 UV（见 checkCommon）；带凭据
 * 数据，里面的凭据 id 等于 rawId；算法是收的三种之一，公钥读得出来、和算法对得上
 */
export function verifyRegistration(body: RegistrationBody, expected: Common): RegistrationResult {
  const common = checkCommon(body, 'webauthn.create', expected);
  if (!common.ok) return common;
  const { credentialId, counter } = common.authenticatorData;
  const rawId = Buffer.from(body.rawId, 'base64url');
  if (!credentialId || !credentialId.equals(rawId)) return { ok: false, reason: 'credential-id' };
  const algorithm = body.response.publicKeyAlgorithm;
  if (!isAlgorithm(algorithm)) return { ok: false, reason: 'algorithm' };
  if (body.response.publicKey === undefined) return { ok: false, reason: 'public-key' };
  const publicKey = new Uint8Array(Buffer.from(body.response.publicKey, 'base64url'));
  if (!publicKeyOf(publicKey, algorithm)) return { ok: false, reason: 'public-key' };
  return {
    ok: true,
    passkey: { id: toBase64url(rawId), publicKey, algorithm, counter },
    challenge: common.challenge,
  };
}

/** 登录时核对的结果：过了时是哪一把、要存下的签名计数、用掉的 challenge（调用方记为用过） */
export type AuthenticationResult =
  | { ok: true; passkey: PasskeyRecord; counter: number; challenge: string }
  | { ok: false; reason: PasskeyFailure };

/**
 * 核对登录时浏览器给的结果：type 是 webauthn.get，challenge、origin、rpIdHash、UP 和 UV（见 checkCommon）；凭据 id
 * 是存着的一把，userHandle 等于存着的用户句柄；签名用存着的公钥对 authenticatorData ‖ sha256(clientDataJSON) 验
 * （ES256 的签名是 DER 的，EdDSA 不带摘要算法）。签名计数：存着的不是 0 时，新的必须比它大（新的是 0 也拒绝：
 * 像是被复制的设备）；存着的是 0 时（同步的通行密钥一直是 0）不管
 */
export function verifyAuthentication(
  body: AuthenticationBody,
  expected: Common & {
    passkey: (id: string) => PasskeyRecord | undefined;
    userHandle: Uint8Array;
  },
): AuthenticationResult {
  const common = checkCommon(body, 'webauthn.get', expected);
  if (!common.ok) return common;
  const passkey = expected.passkey(canonicalId(body.rawId));
  if (!passkey) return { ok: false, reason: 'unknown-credential' };
  const handle = body.response.userHandle;
  if (!handle || !Buffer.from(handle, 'base64url').equals(Buffer.from(expected.userHandle))) {
    return { ok: false, reason: 'user-handle' };
  }
  const key = publicKeyOf(passkey.publicKey, passkey.algorithm);
  if (!key) return { ok: false, reason: 'public-key' };
  const signed = Buffer.concat([common.authenticatorDataBytes, sha256(common.clientDataBytes)]);
  const signature = Buffer.from(body.response.signature, 'base64url');
  if (!signatureValid(passkey.algorithm, key, signed, signature)) {
    return { ok: false, reason: 'signature' };
  }
  const { counter } = common.authenticatorData;
  if (passkey.counter !== 0 && counter <= passkey.counter) return { ok: false, reason: 'counter' };
  return { ok: true, passkey, counter, challenge: common.challenge };
}
