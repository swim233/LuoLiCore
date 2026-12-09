import { describe, expect, it } from 'vitest';
import type { SettingItem, StartupItem } from '../../server/types';
import {
  dateTimeText,
  settingsFilePath,
  startupRows,
  stateText,
  telegramLine,
  uptimeText,
} from './info-rules';

/* 「运行信息」的纯逻辑：运行了多久、Telegram 那一行、启动项的表 */

describe('运行了多久', () => {
  const MIN = 60_000;
  it('几天几小时、几小时几分钟、几分钟、不到 1 分钟', () => {
    expect(uptimeText(3 * 1440 * MIN + 4 * 60 * MIN + 12 * MIN)).toBe('3 天 4 小时');
    expect(uptimeText(1440 * MIN)).toBe('1 天');
    expect(uptimeText(5 * 60 * MIN + 7 * MIN)).toBe('5 小时 7 分钟');
    expect(uptimeText(60 * MIN)).toBe('1 小时');
    expect(uptimeText(3 * 1440 * MIN + 12 * MIN)).toBe('3 天');
    expect(uptimeText(2 * 60 * MIN)).toBe('2 小时');
    expect(uptimeText(42 * MIN + 30_000)).toBe('42 分钟');
    expect(uptimeText(59_999)).toBe('不到 1 分钟');
    expect(uptimeText(-5)).toBe('不到 1 分钟');
  });
  it('状态那一行：启动时间还不知道时只写运行中', () => {
    expect(stateText(null, 1000)).toBe('运行中');
    expect(stateText(0, 90 * 60_000)).toBe('运行中 · 已运行 1 小时 30 分钟');
    expect(stateText(0, 3 * 60 * MIN)).toBe('运行中 · 已运行 3 小时');
  });
  it('连接中断时只写连接中断，不带时长', () => {
    expect(stateText(0, 90 * 60_000, true)).toBe('连接中断');
    expect(stateText(null, 1000, true)).toBe('连接中断');
  });
  it('启动时间写本机时区的年月日时分', () => {
    const at = new Date(2026, 10, 22, 6, 5).getTime();
    expect(dateTimeText(at)).toBe('2026-11-22 06:05');
  });
});

describe('telegramLine', () => {
  it('没启动、连上了（有无用户名）、离线（有无上次在线的时间）', () => {
    expect(telegramLine({ enabled: false, online: true, lastOnlineAt: null })).toEqual({
      tone: undefined,
      text: '未启动',
    });
    expect(
      telegramLine({ enabled: true, online: true, username: 'demo_bot', lastOnlineAt: null }),
    ).toEqual({ tone: 'ok', text: '已连接 · @demo_bot' });
    expect(telegramLine({ enabled: true, online: true, lastOnlineAt: null }).text).toBe('已连接');
    const at = new Date(2026, 10, 22, 9, 7).getTime();
    expect(telegramLine({ enabled: true, online: false, lastOnlineAt: at }).text).toBe(
      '离线 · 上次在线 09:07',
    );
    expect(telegramLine({ enabled: true, online: false, lastOnlineAt: null }).text).toBe('离线');
  });
});

describe('启动项', () => {
  const startup: StartupItem[] = [
    { name: 'LUOLI_WEB_PORT', value: '127.0.0.1:7777' },
    { name: 'LUOLI_TELEGRAM_TOKEN', secret: true, set: true },
    { name: 'LUOLI_DB', value: '/srv/data/luoli.db' },
    { name: 'LUOLI_NEW_THING', value: 'x' },
    { name: 'LUOLI_SETTINGS_FILE', value: '/srv/data/settings.json' },
  ];
  it('照接口的次序，不含 Bot token 和设置文件；名目照 labels，没有的写环境变量名', () => {
    expect(startupRows(startup, { LUOLI_WEB_PORT: '监听地址', LUOLI_DB: '主库' })).toEqual([
      { name: 'LUOLI_WEB_PORT', label: '监听地址', value: '127.0.0.1:7777' },
      { name: 'LUOLI_DB', label: '主库', value: '/srv/data/luoli.db' },
      { name: 'LUOLI_NEW_THING', label: 'LUOLI_NEW_THING', value: 'x' },
    ]);
  });
  it('后面接指向凭据文件的环境变量：items 里带 file 的每一项一行，名目「{名称}的文件」，值只写已设置、未设置，名字照 file.env', () => {
    const cred = (name: string, title: string, file?: { env: string; set: boolean }) =>
      ({
        name,
        group: 'tools',
        kind: 'secret',
        source: 'default',
        required: false,
        set: false,
        title,
        ...(file ? { file } : {}),
      }) as SettingItem;
    const items = Object.fromEntries(
      [
        cred('PK', '私钥', { env: 'PK_FILE', set: true }),
        cred('KEY', 'API key'),
        cred('OTHER', '证书', { env: 'CERT_FILE', set: false }),
      ].map((i) => [i.name, i]),
    );
    expect(startupRows(startup, { LUOLI_WEB_PORT: '监听地址' }, items).slice(-2)).toEqual([
      { name: 'PK_FILE', label: '私钥的文件', value: '已设置', status: true },
      { name: 'CERT_FILE', label: '证书的文件', value: '未设置', status: true },
    ]);
    // 没有这样的项时和以前一样
    expect(startupRows(startup, {}, { KEY: items.KEY })).toHaveLength(
      startupRows(startup, {}).length,
    );
    // 已经在启动项里的同名变量不重复
    expect(
      startupRows([{ name: 'PK_FILE', value: '/x' }], {}, items).filter(
        (r) => r.name === 'PK_FILE',
      ),
    ).toHaveLength(1);
  });
  it('接口只给了「设了没有」的（Bot token 这样的密钥）：值写已设置、未设置，标成状态字（界面的字体，别的值是等宽字）', () => {
    const rows = startupRows(
      [
        { name: 'LUOLI_API_KEY', secret: true, set: true },
        { name: 'LUOLI_SEARCH_KEY', secret: true, set: false },
        { name: 'LUOLI_DB', value: '/srv/data/luoli.db' },
      ],
      {},
    );
    expect(rows).toEqual([
      { name: 'LUOLI_API_KEY', label: 'LUOLI_API_KEY', value: '已设置', status: true },
      { name: 'LUOLI_SEARCH_KEY', label: 'LUOLI_SEARCH_KEY', value: '未设置', status: true },
      { name: 'LUOLI_DB', label: 'LUOLI_DB', value: '/srv/data/luoli.db' },
    ]);
  });
  it('设置文件的路径单独取', () => {
    expect(settingsFilePath(startup)).toBe('/srv/data/settings.json');
    expect(settingsFilePath([])).toBeUndefined();
  });
});
