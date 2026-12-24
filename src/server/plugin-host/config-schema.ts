import { z } from 'zod';
import type { PluginCredential, PluginSetting } from './declaration.js';
import type { PluginValue } from '../settings/settings.js';

// 插件的 Config（Zod 4 的 z.object，ADR-0030）推出插件的项。核心服务不跑插件的 apply 就读得到：设置的那张表、
// 面板、设置文件的校验都照它。每一项的种类由 schema 的类型定：字符串是凭据，整数是整数设置项，布尔是开关；
// 名称、说明、是否密钥、单位写在 .meta() 里（见 plugin-api.ts 的 PluginConfigMeta）。整个对象的 .meta() 写插件的
// 名称和简介。推的办法是 z.toJSONSchema（input 一侧：带 .default() 的项算可选），.meta() 的键原样出现在结果里

/** .meta() 里认的键 */
const metaKeys = {
  /** 每一项：给人看的名称（必填） */
  title: 'title',
  /** 每一项：一句说明；整个对象上是插件的简介 */
  description: 'description',
  /** 凭据：是密钥（只写不读） */
  secret: 'secret',
  /** 凭据：值可以有换行 */
  multiline: 'multiline',
  /** 凭据：也可以由这个环境变量指的文件给出 */
  fileEnv: 'fileEnv',
  /** 整数设置项：显示用的单位 */
  unit: 'unit',
  /** 整数设置项：面板里加减钮的步长 */
  step: 'step',
} as const;

/** 从 Config 推出来的声明：名称、简介，凭据和设置项（照 Config 里的次序） */
export type ConfigDeclaration = {
  title?: string;
  summary?: string;
  credentials: PluginCredential[];
  settings: PluginSetting[];
  /** Config 里的全部键（照次序） */
  keys: string[];
};

type JsonSchema = {
  type?: string | string[];
  title?: unknown;
  description?: unknown;
  default?: unknown;
  minimum?: unknown;
  maximum?: unknown;
  properties?: Record<string, JsonSchema>;
  [key: string]: unknown;
};

/** Config 推不出声明：每条一句 */
export class ConfigSchemaError extends Error {
  constructor(readonly problems: string[]) {
    super(`Config 有误：${problems.join('；')}`);
    this.name = 'ConfigSchemaError';
  }
}

/** Config 是 Zod 4 的 schema（有 _zod）；别的 Standard Schema 推不出声明 */
function isZod(value: unknown): value is z.ZodType {
  return typeof value === 'object' && value !== null && '_zod' in value;
}

/**
 * 从 Config 推出声明。没有 Config 时是空的（插件没有项）。Config 不是 Zod 的 z.object、某一项的类型不认识、
 * 没写名称、整数项没写默认值或范围时抛 ConfigSchemaError（问题一次列全）
 */
export function declarationOf(config: unknown): ConfigDeclaration {
  if (config === undefined) return { credentials: [], settings: [], keys: [] };
  if (!isZod(config)) throw new ConfigSchemaError(['Config 须为 Zod 4 的 z.object']);
  let schema: JsonSchema;
  try {
    schema = z.toJSONSchema(config, { io: 'input', unrepresentable: 'any' }) as JsonSchema;
  } catch (error) {
    throw new ConfigSchemaError([`Config 无法转换为 JSON Schema：${(error as Error).message}`]);
  }
  if (schema.type !== 'object' || !schema.properties) {
    throw new ConfigSchemaError(['Config 须为 z.object']);
  }
  const problems: string[] = [];
  const credentials: PluginCredential[] = [];
  const settings: PluginSetting[] = [];
  const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value : undefined);
  for (const [name, item] of Object.entries(schema.properties)) {
    const title = text(item.title);
    if (!title) problems.push(`${name} 未填写名称（.meta({ title })）`);
    const desc = text(item.description);
    if (item.type === 'string') {
      credentials.push({
        name,
        title: title ?? name,
        ...(desc ? { desc } : {}),
        ...(item[metaKeys.secret] === true ? { secret: true } : {}),
        ...(item[metaKeys.multiline] === true ? { multiline: true } : {}),
        ...(typeof item[metaKeys.fileEnv] === 'string'
          ? { fileEnv: item[metaKeys.fileEnv] as string }
          : {}),
      });
    } else if (item.type === 'integer') {
      const { minimum, maximum } = item;
      if (typeof item.default !== 'number') problems.push(`${name} 未填写默认值（.default()）`);
      if (typeof minimum !== 'number' || typeof maximum !== 'number') {
        problems.push(`${name} 须写明范围（.min()、.max()）`);
      }
      settings.push({
        name,
        title: title ?? name,
        ...(desc ? { desc } : {}),
        kind: 'int',
        default: typeof item.default === 'number' ? item.default : 0,
        min: typeof minimum === 'number' ? minimum : 0,
        max: typeof maximum === 'number' ? maximum : 0,
        ...(typeof item[metaKeys.unit] === 'string' ? { unit: item[metaKeys.unit] as string } : {}),
        ...(typeof item[metaKeys.step] === 'number' ? { step: item[metaKeys.step] as number } : {}),
      });
    } else if (item.type === 'boolean') {
      if (typeof item.default !== 'boolean') problems.push(`${name} 未填写默认值（.default()）`);
      settings.push({
        name,
        title: title ?? name,
        ...(desc ? { desc } : {}),
        kind: 'switch',
        default: item.default === true,
      });
    } else {
      problems.push(`${name} 的类型须为字符串（凭据）、整数或布尔`);
    }
  }
  if (problems.length > 0) throw new ConfigSchemaError(problems);
  const title = text(schema.title);
  const summary = text(schema.description);
  return {
    ...(title ? { title } : {}),
    ...(summary ? { summary } : {}),
    credentials,
    settings,
    keys: Object.keys(schema.properties),
  };
}

/**
 * 当前的设置交给插件的 config：Config 里的每一项取设置此刻的值（凭据是字符串，没设置的不给；由文件给出的
 * 凭据不读文件，不给）。cordis 照 Config 校验它、补上默认值
 */
export function configFrom(
  keys: readonly string[],
  value: (name: string) => PluginValue,
): Record<string, string | number | boolean> {
  const config: Record<string, string | number | boolean> = {};
  for (const key of keys) {
    const current = value(key);
    if (current !== undefined) config[key] = current;
  }
  return config;
}
