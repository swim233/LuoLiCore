import type {
  PromptItem,
  SettingItem,
  SettingValue,
  SettingsService,
  SettingsTool,
  SettingsToolGroup,
} from '../../server/types';

/* 「运行信息」里「在面板中修改过的项」那张表的纯逻辑：哪些项列出来、当前的值和「恢复为」怎么写、行的先后。
   不碰界面和网络；恢复和撤销在 restore.ts，界面在 widgets/settings/Info.tsx。字照 .grill/settings/copy-final.json。
   密钥任何时候不显示值，只写「已替换」「已清除」「.env 中的值」「{变量名} 指向的文件」「未设置」。
   插件的项（凭据、设置项、服务的三项、工具的开关，ADR-0023）由接口的 owner 认出属于谁，排在「工具与服务」那一组里（记忆的总开关后面），不写在 CHANGED_LAYOUT 里。 */

/** 面板里写的一个分组：名字、里面各项的名称和单位（次序照界面上的先后）；prompts 是提示词那一组，里面列的是改过的提示词 */
export interface GroupMeta {
  id: string;
  name: string;
  /** group：这一项的「项」那一栏前缀不是分组名时写（记忆那一组的设置项写「记忆」，不写「工具与服务」） */
  fields: Array<{ name: string; label: string; unit?: string; group?: string }>;
  prompts?: boolean;
  /** 这一组里还列出插件的项（来历是设置文件的）：「工具与服务」 */
  plugins?: boolean;
}

/** 认插件的项属于谁要用的：服务的名称、工具的显示名、工具的组（插件的名称）。都取自接口 */
interface PluginCtx {
  services: readonly SettingsService[];
  tools: readonly SettingsTool[];
  toolGroups: readonly SettingsToolGroup[];
}

export interface ChangedRow {
  /** 这一行的身份：设置的名字，提示词是 prompt:{id} */
  key: string;
  kind: 'setting' | 'prompt';
  /** 设置的名字、提示词的 id */
  id: string;
  /** 分组名 */
  group: string;
  /** 这一项的名称（设置的名称、提示词的名称） */
  label: string;
  /** 当前的值 */
  now: string;
  /** 恢复为 */
  to: string;
  secret: boolean;
  /** 插件的项（凭据、设置项、服务的三项、工具的开关）：有几个服务、插件时只写名称分不出是哪一个，提示里要带上归属 */
  plugin?: true;
}

/** 这一行给人看的全名：插件的项写「归属 名称」（和表里「项」那一栏一样，中间一个空格），别的只写名称。恢复成功的提示、钮的读屏名用 */
export const rowName = (row: Pick<ChangedRow, 'group' | 'label' | 'plugin'>): string =>
  row.plugin ? `${row.group} ${row.label}` : row.label;

/** 恢复成功后底部的提示 */
export const restoredText = (row: Pick<ChangedRow, 'group' | 'label' | 'plugin'>): string =>
  `已恢复：${rowName(row)}`;

/** 值写成人话：数字带单位；开关写开、关；列表用顿号连起来；空的文字、空的列表写「空」 */
export function showValue(v: SettingValue | undefined, unit?: string): string {
  if (v === undefined) return '空';
  if (typeof v === 'boolean') return v ? '开' : '关';
  if (Array.isArray(v)) return v.length ? v.join('、') : '空';
  if (typeof v === 'number') return unit ? `${v} ${unit}` : String(v);
  return v === '' ? '空' : v;
}

/** 「恢复为」怎么写：值带来源（「120 秒（默认）」「nori（.env）」），没有值是「未设置」；密钥不显示值（「.env 中的值」「未设置」）。运行信息的表和 Telegram 四项右栏的表共用 */
export function restoreTo(item: SettingItem, unit?: string): string {
  if (item.kind === 'secret') {
    if (item.fallback?.set) return '.env 中的值';
    // 能由文件给出的密钥：拿掉设置文件里的值以后，指向文件的环境变量设了就读那个文件
    return item.file?.set ? `${item.file.env} 指向的文件` : '未设置';
  }
  const fb = item.fallback;
  return !fb || fb.value === undefined
    ? '未设置'
    : `${showValue(fb.value, unit)}（${fb.source === 'env' ? '.env' : '默认'}）`;
}

/** 「当前的值」「恢复为」两栏 */
function texts(item: SettingItem, unit?: string): { now: string; to: string } {
  if (item.kind === 'secret') return { now: item.set ? '已替换' : '已清除', to: restoreTo(item) };
  return { now: showValue(item.value, unit), to: restoreTo(item, unit) };
}

export const promptKey = (id: string) => `prompt:${id}`;

/** 插件的项在「项」那一栏里的前缀：服务的项（凭据、服务的三项）写服务的名称，工具插件的项写它的工具组的名称，工具的开关写「工具」；认不出时写服务名、插件名 */
function ownerName(item: SettingItem, ctx: PluginCtx): string {
  const o = item.owner;
  if (!o) return '';
  if (o.role === 'tool') return '工具';
  if (o.service) return ctx.services.find((s) => s.name === o.service)?.title ?? o.service;
  return ctx.toolGroups.find((g) => g.plugin === o.plugin)?.title ?? o.plugin;
}

/** 插件的项的名称：接口给的（工具的开关是工具的显示名）；没有时写变量名 */
function ownTitle(item: SettingItem, ctx: PluginCtx): string {
  const o = item.owner;
  if (o?.role === 'tool') {
    return ctx.tools.find((t) => t.name === o.tool)?.title ?? item.title ?? item.name;
  }
  return item.title ?? item.name;
}

/** 来历是设置文件的插件的项（照接口 items 的次序）；核心服务原有的项没有 owner，由 layout 列 */
function pluginRows(items: Readonly<Record<string, SettingItem>>, ctx: PluginCtx): ChangedRow[] {
  const rows: ChangedRow[] = [];
  for (const item of Object.values(items)) {
    if (!item.owner || item.source !== 'file') continue;
    rows.push({
      key: item.name,
      kind: 'setting',
      id: item.name,
      group: ownerName(item, ctx),
      label: ownTitle(item, ctx),
      ...texts(item, item.unit),
      secret: item.kind === 'secret',
      plugin: true,
    });
  }
  return rows;
}

/**
 * 表里的行：来历是设置文件的各项，加改过、能恢复的提示词；次序照分组的先后、组里照界面上的先后（提示词照接口的次序）。
 * 提示词还没读到（prompts 是空的）时只有设置的项
 */
export function changedRows(
  layout: readonly GroupMeta[],
  items: Readonly<Record<string, SettingItem>>,
  prompts: readonly PromptItem[],
  promptName: (id: string) => string,
  plugins?: PluginCtx,
): ChangedRow[] {
  const rows: ChangedRow[] = [];
  for (const g of layout) {
    if (g.prompts) {
      for (const p of prompts) {
        if (!p.modified || !p.restorable) continue;
        rows.push({
          key: promptKey(p.id),
          kind: 'prompt',
          id: p.id,
          group: g.name,
          label: promptName(p.id),
          now: '已修改',
          to: '默认内容',
          secret: false,
        });
      }
      continue;
    }
    for (const f of g.fields) {
      const item = items[f.name];
      if (!item || item.source !== 'file') continue;
      rows.push({
        key: f.name,
        kind: 'setting',
        id: f.name,
        group: f.group ?? g.name,
        label: f.label,
        ...texts(item, f.unit),
        secret: item.kind === 'secret',
      });
    }
    if (g.plugins && plugins) rows.push(...pluginRows(items, plugins));
  }
  return rows;
}

/** 恢复之前这一项的值，「撤销」存回去用；密钥没有（面板不知道原来的值）。数组复制一份 */
export function valueBefore(item: SettingItem | undefined): SettingValue | undefined {
  if (!item || item.kind === 'secret' || item.value === undefined) return undefined;
  return Array.isArray(item.value) ? [...item.value] : item.value;
}

/**
 * 恢复没成功时那一行下面的红字：核心服务没收（400、别的 4xx）写「未恢复：」加它给的那一句，没响应（连不上、5xx）写「未恢复：核心服务未响应」
 */
export function restoreProblemText(problem: { code: string; detail?: string }): string {
  return problem.code === 'rejected' && problem.detail
    ? `未恢复：${problem.detail}`
    : '未恢复：核心服务未响应';
}
