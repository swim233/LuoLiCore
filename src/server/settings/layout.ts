// 设置文件的分块（ADR-0030）：核心服务自己的项在最外层，插件的项（凭据、设置项、服务自动有的三项、插件的工具
// 的开关）写在 plugins.<插件名> 那一块里。块里的键照旧是环境变量名、值照旧是字符串。内存里、接口里、环境变量
// 那一层都是平的（名字就是环境变量名），只有读写文件时在这里分块、合起来。
// 读的时候：最外层的插件的项（老的写法）照常认，记下要迁移；块的名字不是清单里的插件时整块原样留着；清单里的
// 插件的块里它没声明的键也留着。留着的写文件时原样写回，不校验、不进合并

import type { SettingCatalog } from './definitions.js';

/** 设置文件里放插件的项的那个键 */
export const pluginsKey = 'plugins';

/** 照定义表看一项属于哪个插件的块：插件声明的项、服务的三项、插件的工具的开关；核心服务自己的项是 undefined */
export function blockOfIn(catalog: SettingCatalog): (name: string) => string | undefined {
  return (name) => catalog.pluginOf(name)?.owner.plugin;
}

/** 定义表里出现的插件，照第一次出现的先后（没有另给插件清单时，块照它排） */
export function pluginOrderOf(catalog: SettingCatalog): string[] {
  const blockOf = blockOfIn(catalog);
  return [
    ...new Set(
      catalog.plugin.flatMap((definition) => {
        const block = blockOf(definition.name);
        return block === undefined ? [] : [block];
      }),
    ),
  ];
}

/** 原样留着的部分（启动时读到的，这次运行里不变） */
export type KeptSettings = {
  /** 不在清单里的插件的整块，照文件里的次序 */
  readonly blocks: ReadonlyArray<
    readonly [plugin: string, block: Readonly<Record<string, unknown>>]
  >;
  /** 清单里的插件的块里它没声明的键（插件名 → 这些键和值，照文件里的次序） */
  readonly keys: ReadonlyMap<string, Readonly<Record<string, unknown>>>;
};

export const noKept: KeptSettings = { blocks: [], keys: new Map() };

/** 写设置文件时怎么排 */
export type FileLayout = {
  /** 定义表的次序（最外层的键、块里的键都照它） */
  readonly order: readonly string[];
  /** 一项属于哪个插件的块；核心服务自己的项是 undefined */
  readonly blockOf: (name: string) => string | undefined;
  /** 插件清单的次序（块照它排） */
  readonly plugins: readonly string[];
  /** 原样写回的部分 */
  readonly kept?: KeptSettings;
};

/** 设置文件的结构有误（值的问题、不认识的键另由合并时查） */
export type LayoutIssue =
  | { kind: 'plugins-not-object' }
  | { kind: 'block-not-object'; block: string }
  /** 同一项最外层和它的块里都写了 */
  | { kind: 'duplicate'; name: string; block: string }
  /** 写在了别的插件的块里（belongs 是它所属的插件；核心服务的项是 undefined） */
  | { kind: 'wrong-block'; name: string; block: string; belongs?: string };

/** 读到的设置文件拆开以后 */
export type SplitSettings = {
  /** 平的一份（最外层的项和清单里的插件的块里它声明了的项）：交给合并、校验 */
  flat: Record<string, unknown>;
  kept: KeptSettings;
  /** 写在最外层的插件的项（老的写法），照文件里的次序：有的话要迁移 */
  legacy: string[];
  issues: LayoutIssue[];
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * 拆开读到的设置文件（启动时）。defined：这个名字在定义表里；blockOf：一项属于哪个插件（核心的项是
 * undefined）；plugins：清单里的插件；startupNames：启动项的名字（写在块里时交给合并，照旧报「是启动项」）
 */
export function splitSettingsFile(
  content: Readonly<Record<string, unknown>>,
  {
    defined,
    blockOf,
    plugins,
    startupNames = [],
  }: {
    defined: (name: string) => boolean;
    blockOf: (name: string) => string | undefined;
    plugins: readonly string[];
    startupNames?: readonly string[];
  },
): SplitSettings {
  // 先收成键值对、最后再拼成对象（拼对象用 Object.fromEntries：键是 __proto__ 时也是普通的键，照旧报不认识）
  const flat: Array<[string, unknown]> = [];
  const legacy: string[] = [];
  const issues: LayoutIssue[] = [];
  const blocks: Array<readonly [string, Readonly<Record<string, unknown>>]> = [];
  const keys = new Map<string, Array<[string, unknown]>>();

  for (const [key, value] of Object.entries(content)) {
    if (key === pluginsKey) continue;
    flat.push([key, value]);
    if (defined(key) && blockOf(key) !== undefined) legacy.push(key);
  }

  const section = content[pluginsKey];
  if (section !== undefined) {
    if (!isObject(section)) {
      issues.push({ kind: 'plugins-not-object' });
    } else {
      for (const [block, entries] of Object.entries(section)) {
        if (!isObject(entries)) {
          issues.push({ kind: 'block-not-object', block });
          continue;
        }
        if (!plugins.includes(block)) {
          // 空的块不留（下次写文件时就没了）
          if (Object.keys(entries).length > 0) blocks.push([block, { ...entries }]);
          continue;
        }
        for (const [name, value] of Object.entries(entries)) {
          if (startupNames.includes(name)) {
            // 交给合并：照旧报「是启动项」
            flat.push([name, value]);
            continue;
          }
          if (!defined(name)) {
            keys.set(block, [...(keys.get(block) ?? []), [name, value]]);
            continue;
          }
          const belongs = blockOf(name);
          if (belongs !== block) {
            issues.push({
              kind: 'wrong-block',
              name,
              block,
              ...(belongs !== undefined ? { belongs } : {}),
            });
            continue;
          }
          if (Object.hasOwn(content, name)) issues.push({ kind: 'duplicate', name, block });
          flat.push([name, value]);
        }
      }
    }
  }
  return {
    flat: Object.fromEntries(flat),
    kept: {
      blocks,
      keys: new Map([...keys].map(([block, entries]) => [block, Object.fromEntries(entries)])),
    },
    legacy,
    issues,
  };
}

/**
 * 照分块的写法排出要写进文件的对象：最外层的项照定义表的次序，plugins 放最后；块照插件清单的次序，块里的键
 * 照定义表的次序，后面接这个插件原样留着的键；不在清单里的插件的整块接在后面（照读到时的次序）。空的块去掉，
 * plugins 空了也去掉。values 里不在定义表里的键（不该有）接在最外层的最后、不丢
 */
export function layoutSettingsFile(
  values: Readonly<Partial<Record<string, string>>>,
  { order, blockOf, plugins, kept = noKept }: FileLayout,
): Record<string, unknown> {
  const top: Record<string, unknown> = {};
  const byBlock = new Map<string, Record<string, unknown>>();
  for (const name of [...order, ...Object.keys(values)]) {
    const value = values[name];
    if (value === undefined) continue;
    const block = blockOf(name);
    const target = block === undefined ? top : (byBlock.get(block) ?? {});
    if (Object.hasOwn(target, name)) continue;
    target[name] = value;
    if (block !== undefined) byBlock.set(block, target);
  }
  // 块先收成键值对、最后用 Object.fromEntries 拼（没装的插件的块名是 __proto__ 时也是普通的键，不丢）
  const section: Array<[string, unknown]> = [];
  const placed = new Set<string>();
  const blockNames = [
    ...plugins,
    ...[...byBlock.keys(), ...kept.keys.keys()].filter((name) => !plugins.includes(name)),
  ];
  for (const block of blockNames) {
    if (placed.has(block)) continue;
    placed.add(block);
    const entries = { ...byBlock.get(block), ...kept.keys.get(block) };
    if (Object.keys(entries).length > 0) section.push([block, entries]);
  }
  for (const [block, entries] of kept.blocks) {
    if (placed.has(block)) continue;
    placed.add(block);
    section.push([block, entries]);
  }
  return section.length > 0 ? { ...top, [pluginsKey]: Object.fromEntries(section) } : top;
}

/** 结构有误的一处写成一行（启动时打到终端，同设置文件里别的问题）；不带值 */
export function layoutIssueLine(issue: LayoutIssue): string {
  switch (issue.kind) {
    case 'plugins-not-object':
      return `${pluginsKey} 须为一个 JSON 对象`;
    case 'block-not-object':
      return `${pluginsKey}.${issue.block} 须为一个 JSON 对象`;
    case 'duplicate':
      return `${issue.name} 重复，须仅写在 ${pluginsKey}.${issue.block} 中`;
    case 'wrong-block':
      return issue.belongs === undefined
        ? `${issue.name} 不可写在 ${pluginsKey}.${issue.block} 中，须写在最外层`
        : `${issue.name} 不可写在 ${pluginsKey}.${issue.block} 中，须写在 ${pluginsKey}.${issue.belongs} 中`;
  }
}

/** 启动时打到终端的几行：每个未安装的插件留着的块一行，每个插件的块里它未定义的键一行（只说几项，不带键和值） */
export function keptNotices(kept: KeptSettings): string[] {
  return [
    ...kept.blocks.map(
      ([plugin, block]) =>
        `设置文件中保留了未安装插件 ${plugin} 的 ${Object.keys(block).length} 项设置`,
    ),
    ...[...kept.keys].map(
      ([plugin, keys]) =>
        `设置文件中保留了插件 ${plugin} 未定义的 ${Object.keys(keys).length} 项设置`,
    ),
  ];
}
