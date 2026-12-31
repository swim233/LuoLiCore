import { describe, expect, it } from 'vitest';
import { telegramLine } from './info-rules';

/* 设置里「运行信息」的纯逻辑 */

describe('telegramLine', () => {
  it('没启动、连上了、离线（有无上次在线的时间）', () => {
    expect(telegramLine({ enabled: false, online: true, lastOnlineAt: null })).toEqual({
      tone: undefined,
      text: '未启动',
    });
    expect(
      telegramLine({ enabled: true, online: true, username: 'demo_bot', lastOnlineAt: null }),
    ).toEqual({ tone: 'ok', text: '已连接 · @demo_bot' });
    const at = new Date(2026, 10, 22, 9, 7).getTime();
    expect(telegramLine({ enabled: true, online: false, lastOnlineAt: at }).text).toBe(
      '离线 · 上次在线 09:07',
    );
    expect(telegramLine({ enabled: true, online: false, lastOnlineAt: null }).text).toBe('离线');
  });
});
