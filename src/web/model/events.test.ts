import { describe, expect, it } from 'vitest';
import { eventLine, liveTaskLine } from './events';

/* 事件在面板上的说法：「此刻」里标出触发的任务，监听的两种事件点一下才展开正文 */
describe('「此刻」里标出触发的任务', () => {
  it('插件写的事件引起的回复写「插件 {插件名} · 正文第一句」，和时间线一致', () => {
    expect(liveTaskLine({ action: '请提醒大家喝水', event: 'plugin', plugin: 'qa9' })).toBe(
      '插件 qa9 · 请提醒大家喝水',
    );
    // action 是正文第一行，一行里有几句时只取第一句
    expect(
      liveTaskLine({
        action: '有新的预警：暴雨橙色。详情见链接。',
        event: 'plugin',
        plugin: 'qa9',
      }),
    ).toBe('插件 qa9 · 有新的预警：暴雨橙色');
  });
});

describe('事件的正文', () => {
  it('拼得出任务时，一行字是「标签 · 做什么」；周期任务超时的前面再加周期，一次性的没有', () => {
    const brief = (scheduleText: string) => ({
      id: 1,
      ref: '#a00001',
      action: '说说天气',
      scheduleText,
    });
    expect(eventLine('task', brief('每天 08:00'), '')).toBe('任务触发 · 说说天气');
    expect(eventLine('task-missed', brief('每天 08:00'), '')).toBe(
      '任务超时 · 每天 08:00 说说天气',
    );
    expect(eventLine('task-missed', brief('一次性'), '')).toBe('任务超时 · 说说天气');
  });
});
