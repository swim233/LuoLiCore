import { fmtTime, pad2 } from '@luoli/ui/util';
import type { SettingItem, StartupItem } from '../../server/types';

/* 「运行信息」这个只读分组的纯逻辑：运行了多久、Telegram 那一行、启动项的表（「工具与服务」的在 tools-rules.ts）。
   不碰界面和网络；界面在 widgets/settings/Info.tsx。字照 .grill/settings/copy-final.json，定稿里没有的见第 9 步的回报。 */

/* ---------- 运行信息 ---------- */

/** 运行了多久（毫秒）：几天几小时、几小时几分钟、几分钟、不到 1 分钟；零的那一段不写（「3 天」「2 小时」） */
export function uptimeText(ms: number): string {
  const min = Math.floor(Math.max(0, ms) / 60_000);
  const d = Math.floor(min / 1440);
  const h = Math.floor((min % 1440) / 60);
  const m = min % 60;
  if (d > 0) return h > 0 ? `${d} 天 ${h} 小时` : `${d} 天`;
  if (h > 0) return m > 0 ? `${h} 小时 ${m} 分钟` : `${h} 小时`;
  if (m > 0) return `${m} 分钟`;
  return '不到 1 分钟';
}

/** 本机时区的 YYYY-MM-DD HH:mm */
export function dateTimeText(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${fmtTime(ms)}`;
}

/** 「状态」那一行的值：连不上核心服务时写「连接中断」（不带时长，上次的状态不能当现在的）；启动时间还不知道时只写「运行中」 */
export function stateText(startedAt: number | null, now: number, down = false): string {
  if (down) return '连接中断';
  return startedAt === null ? '运行中' : `运行中 · 已运行 ${uptimeText(now - startedAt)}`;
}

/** 「Telegram」那一行：没启动；启动了连不上（知道上次在线的时间时带上）；连上了（知道用户名时带上） */
export function telegramLine(t: {
  enabled: boolean;
  online: boolean;
  username?: string;
  lastOnlineAt: number | null;
}): { tone: 'ok' | undefined; text: string } {
  if (!t.enabled) return { tone: undefined, text: '未启动' };
  if (!t.online) {
    return {
      tone: undefined,
      text: t.lastOnlineAt ? `离线 · 上次在线 ${fmtTime(t.lastOnlineAt)}` : '离线',
    };
  }
  return { tone: 'ok', text: t.username ? `已连接 · @${t.username}` : '已连接' };
}

/* ---------- 启动项 ---------- */

/** 不在启动项那张表里的：Bot token（在「Telegram」里）、设置文件（在「核心服务」里） */
const SETTINGS_FILE = 'LUOLI_SETTINGS_FILE';
const NOT_IN_TABLE = new Set(['LUOLI_TELEGRAM_TOKEN', SETTINGS_FILE]);

interface StartupRow {
  name: string;
  label: string;
  value: string;
  /** value 是「已设置」「未设置」这样的状态字（不是接口给的值）：用界面的字体，别的值用等宽字 */
  status?: true;
}

/**
 * 启动项那张表：照接口的次序，名目照 labels，没有名目的写环境变量名。后面接指向凭据文件的环境变量（ADR-0023，也是启动项，只能在 .env 里改）：
 * 接口 items 里带 file 的每一项一行，名目「{凭据的名称}的文件」，值只写已设置、未设置（接口不给路径），环境变量名照 file.env
 */
export function startupRows(
  startup: readonly StartupItem[],
  labels: Readonly<Record<string, string>>,
  items: Readonly<Record<string, SettingItem>> = {},
): StartupRow[] {
  const rows: StartupRow[] = startup
    .filter((x) => !NOT_IN_TABLE.has(x.name))
    .map((x) => ({
      name: x.name,
      label: labels[x.name] ?? x.name,
      ...('value' in x
        ? { value: x.value }
        : { value: x.set ? '已设置' : '未设置', status: true as const }),
    }));
  for (const item of Object.values(items)) {
    if (!item.file || rows.some((r) => r.name === item.file!.env)) continue;
    rows.push({
      name: item.file.env,
      label: `${item.title ?? item.name}的文件`,
      value: item.file.set ? '已设置' : '未设置',
      status: true,
    });
  }
  return rows;
}

/** 设置文件的路径（「核心服务」里「面板的设置」那一行）；接口没给时是 undefined */
export function settingsFilePath(startup: readonly StartupItem[]): string | undefined {
  const x = startup.find((s) => s.name === SETTINGS_FILE);
  return x && 'value' in x ? x.value : undefined;
}
