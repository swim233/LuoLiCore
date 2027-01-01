import { describe, expect, it } from 'vitest';
import { eventLine } from './events';

/* 事件在面板上的说法 */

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
