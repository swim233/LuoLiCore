import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import type { PasskeyCreationOptions, PasskeyRequestOptions } from '../types.js';

// 测试用的假设备（通行密钥）：现生成的密钥对，照 WebAuthn 的规范自己拼 clientDataJSON、authenticatorData、签名，
// 交出来的样子同浏览器的 credential.toJSON()。每一项都能改坏，测核对。只在测试里用

export type FakeAlgorithm = -8 | -7 | -257;

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url');
const sha256 = (data: Uint8Array | string) => createHash('sha256').update(data).digest();

/** authenticatorData 的标志位 */
export const flags = { up: 0x01, uv: 0x04, at: 0x40 } as const;

/** 添加时改坏哪一项（不给的照规范） */
export type RegisterTweaks = {
  origin?: string;
  type?: string;
  challenge?: string;
  /** 算 rpIdHash 用的域名 */
  rpId?: string;
  flags?: number;
  crossOrigin?: boolean;
  /** authenticatorData 里的凭据 id（默认同 rawId） */
  credentialIdInData?: Uint8Array;
  /** 不带凭据数据（AT 不置位、后面没有凭据） */
  noCredentialData?: boolean;
  /** 给的公钥（SPKI 的 base64url）；null 是不给 */
  publicKey?: string | null;
  publicKeyAlgorithm?: number;
  /** id 和 rawId 不一样 */
  id?: string;
};

/** 登录时改坏哪一项（不给的照规范） */
export type LoginTweaks = {
  origin?: string;
  type?: string;
  challenge?: string;
  rpId?: string;
  flags?: number;
  /** null 是不给 */
  userHandle?: string | null;
  /** 签名计数（默认是设备自己的计数加一；counting 为 false 的设备一直是 0） */
  counter?: number;
  /** 签名改坏一个字节 */
  badSignature?: boolean;
  /** 换成另一把钥匙签 */
  signWith?: KeyObject;
  /** 凭据 id 换成这个 */
  rawId?: string;
};

function keyPair(algorithm: FakeAlgorithm) {
  switch (algorithm) {
    case -8:
      return generateKeyPairSync('ed25519');
    case -7:
      return generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    case -257:
      return generateKeyPairSync('rsa', { modulusLength: 2048 });
  }
}

function signWith(algorithm: FakeAlgorithm, key: KeyObject, data: Buffer): Buffer {
  switch (algorithm) {
    case -8:
      return sign(null, data, key);
    case -7:
      return sign('sha256', data, { key, dsaEncoding: 'der' });
    case -257:
      return sign('sha256', data, key);
  }
}

/**
 * 一台假设备上的一把通行密钥：register 照添加的选项造出浏览器给的结果（记下用户句柄、rpId），login 照登录的选项
 * 造出登录的结果。counting 为 false 时签名计数一直是 0（同步的通行密钥）
 */
export function fakePasskey({
  algorithm = -7,
  counting = true,
}: { algorithm?: FakeAlgorithm; counting?: boolean } = {}) {
  const { publicKey, privateKey } = keyPair(algorithm);
  const rawId = randomBytes(16);
  const spki = publicKey.export({ format: 'der', type: 'spki' });
  let counter = 0;
  let userHandle: string | undefined;
  let rpId: string | undefined;

  function clientData(fields: {
    type: string;
    challenge: string;
    origin: string;
    crossOrigin?: boolean;
  }) {
    return Buffer.from(
      JSON.stringify({
        type: fields.type,
        challenge: fields.challenge,
        origin: fields.origin,
        crossOrigin: fields.crossOrigin ?? false,
      }),
    );
  }

  return {
    id: b64(rawId),
    algorithm,
    privateKey,
    /** 浏览器的 navigator.credentials.create() 加 toJSON() */
    register(options: PasskeyCreationOptions, origin: string, tweaks: RegisterTweaks = {}) {
      userHandle = options.user.id;
      rpId = options.rp.id;
      const data = clientData({
        type: tweaks.type ?? 'webauthn.create',
        challenge: tweaks.challenge ?? options.challenge,
        origin: tweaks.origin ?? origin,
        ...(tweaks.crossOrigin === undefined ? {} : { crossOrigin: tweaks.crossOrigin }),
      });
      const credentialId = tweaks.credentialIdInData ?? rawId;
      const head = Buffer.alloc(37);
      sha256(tweaks.rpId ?? options.rp.id).copy(head, 0);
      head[32] =
        tweaks.flags ??
        (tweaks.noCredentialData ? flags.up | flags.uv : flags.up | flags.uv | flags.at);
      head.writeUInt32BE(0, 33);
      const attested = Buffer.alloc(18);
      attested.writeUInt16BE(credentialId.length, 16);
      const authenticatorData = tweaks.noCredentialData
        ? head
        : Buffer.concat([head, attested, credentialId, Buffer.from([0xa0])]);
      const response: Record<string, unknown> = {
        clientDataJSON: b64(data),
        authenticatorData: b64(authenticatorData),
        publicKeyAlgorithm: tweaks.publicKeyAlgorithm ?? algorithm,
        attestationObject: b64(Buffer.from([0xa0])),
        transports: ['internal', 'hybrid'],
      };
      if (tweaks.publicKey !== null) response.publicKey = tweaks.publicKey ?? b64(spki);
      return {
        id: tweaks.id ?? b64(rawId),
        rawId: b64(rawId),
        type: 'public-key',
        authenticatorAttachment: 'platform',
        clientExtensionResults: {},
        response,
      };
    },
    /** 浏览器的 navigator.credentials.get() 加 toJSON() */
    login(options: PasskeyRequestOptions, origin: string, tweaks: LoginTweaks = {}) {
      const data = clientData({
        type: tweaks.type ?? 'webauthn.get',
        challenge: tweaks.challenge ?? options.challenge,
        origin: tweaks.origin ?? origin,
      });
      if (counting) counter++;
      const authenticatorData = Buffer.alloc(37);
      sha256(tweaks.rpId ?? rpId ?? options.rpId).copy(authenticatorData, 0);
      authenticatorData[32] = tweaks.flags ?? flags.up | flags.uv;
      authenticatorData.writeUInt32BE(tweaks.counter ?? counter, 33);
      const signed = Buffer.concat([authenticatorData, sha256(data)]);
      const signature = signWith(algorithm, tweaks.signWith ?? privateKey, signed);
      if (tweaks.badSignature)
        signature[signature.length - 1] = signature[signature.length - 1]! ^ 0xff;
      const handle = tweaks.userHandle === undefined ? userHandle : tweaks.userHandle;
      const id = tweaks.rawId ?? b64(rawId);
      return {
        id,
        rawId: id,
        type: 'public-key',
        authenticatorAttachment: 'platform',
        clientExtensionResults: {},
        response: {
          clientDataJSON: b64(data),
          authenticatorData: b64(authenticatorData),
          signature: b64(signature),
          userHandle: handle ?? null,
        },
      };
    },
  };
}
