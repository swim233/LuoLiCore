import { describe, expect, it } from 'vitest';
import type { TaskRow } from '../../model/types';
import { scheduleParts, sideOf, untilText } from './item-rules';

const MIN = 60_000;
const HOUR = 60 * MIN;
const NOW = Date.UTC(2026, 11, 2, 11, 39, 0);

describe('离下次触发还有多久', () => {
  it.each([
    [10_000, '1 分钟后'],
    [37 * MIN + 1, '38 分钟后'],
    [38 * MIN, '38 分钟后'],
    [59 * MIN + 1, '1 小时后'],
    [HOUR + 42 * MIN, '1 小时 42 分后'],
    [11 * HOUR + 59 * MIN, '11 小时 59 分后'],
    [12 * HOUR + 30 * MIN, '12 小时后'],
    [47 * HOUR + 59 * MIN, '47 小时后'],
    [48 * HOUR, '2 天后'],
    [80 * HOUR, '3 天后'],
  ])('%i 毫秒：%s', (ms, text) => {
    expect(untilText(NOW + ms, NOW)).toBe(text);
  });
  it('到点后等着核心服务处理的一分钟里写「1 分钟后」，再没有动静就不写', () => {
    expect(untilText(NOW, NOW + 59_000)).toBe('1 分钟后');
    expect(untilText(NOW, NOW + MIN)).toBe('');
  });
});

describe('周期那句拆成几段', () => {
  it('在分隔的地方切开，拼起来还是原句', () => {
    const line = '每 10 分钟执行一次 · 和风天气 · 天气预警';
    expect(scheduleParts(line)[0]).toBe('每 10 分钟执行一次');
    expect(scheduleParts(line)).toHaveLength(3);
    expect(scheduleParts(line).join('')).toBe(line);
    expect(scheduleParts('每个工作日 08:30，到 03-01 为止')[0]).toBe('每个工作日 08:30');
  });
});

describe('一行右边写什么', () => {
  const row = (over: Partial<TaskRow>) =>
    ({ id: 1, status: 'active', action: '提醒', ...over }) as TaskRow;
  const at = (ms: number) => new Date(NOW + ms).toISOString();
  it('定时任务写还有多久，今天的突出，悬停能看到时刻', () => {
    const task = row({ nextDueAt: at(HOUR) });
    expect(sideOf(task, 'Asia/Shanghai', NOW, true)).toMatchObject({
      text: '1 小时后',
      tone: 'accent',
      hint: expect.stringContaining('20:39'),
    });
    expect(sideOf(task, 'Asia/Shanghai', NOW, false).tone).toBeUndefined();
  });
  it('已结束的写怎么结束的和时间', () => {
    const { text } = sideOf(
      row({ status: 'cancelled', endedAt: at(-HOUR) }),
      'Asia/Shanghai',
      NOW,
      false,
    );
    expect(text).toMatch(/^已取消 · .*18:39$/);
  });
});
