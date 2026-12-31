import { describe, expect, it } from 'vitest';
import { DEFAULT_LABELS as L } from './labels';
import { segmentsOf, stepsFailed, stepsLine, stepsLive } from './segments';
import type { StepPart } from './segments';
import type { ChatPart } from './types';

const think = (sec?: number, streaming = false, text = '先看看'): StepPart => ({
  kind: 'think',
  text,
  sec,
  streaming,
});
const tool = (name: string, state: 'running' | 'ok' | 'error' = 'ok', label = ''): StepPart => ({
  kind: 'tool',
  name,
  label,
  state,
  input: {},
  images: [],
});
const text = (t: string): ChatPart => ({ kind: 'text', text: t });
const shape = (parts: ChatPart[]) => segmentsOf(parts).map((s) => `${s.kind}@${s.at}`);

describe('一条消息分成几段', () => {
  it('连着的思考和工具收成一段，正文把它们断开，次序不变', () => {
    expect(shape([think(1), tool('a'), text('好'), tool('b'), text('完')])).toEqual([
      'steps@0',
      'text@2',
      'steps@3',
      'text@4',
    ]);
  });
  it('没有字的文字块、想完却没有内容的思考不算，也不断开两边', () => {
    expect(shape([think(1), text(''), tool('a'), think(2, false, ' ')])).toEqual(['steps@0']);
    expect(segmentsOf([think(1), text(''), tool('a')])[0]).toMatchObject({
      items: [{ at: 0 }, { at: 2 }],
    });
  });
  it('还在想、字还没来的思考算', () => {
    expect(shape([think(undefined, true, '')])).toEqual(['steps@0']);
  });
  it('连着的图片一段，文件各自一段', () => {
    const img: ChatPart = { kind: 'image', info: null };
    const files: ChatPart = { kind: 'files', groups: [] };
    expect(shape([img, img, text('看'), files, files])).toEqual([
      'images@0',
      'text@2',
      'files@3',
      'files@4',
    ]);
  });
});

describe('收起来的那一行', () => {
  const done = { live: false, ended: null, L } as const;
  it('秒数相加，同名的工具计次', () => {
    const steps = [think(3), tool('在线搜索'), think(1), tool('在线搜索'), tool('抓取网页')];
    expect(stepsLine(steps, done)).toEqual({
      text: '思考了 4 秒 · 在线搜索 2 次 · 抓取网页',
      running: false,
    });
  });
  it('没有秒数的写思考过程，只有工具的不提思考', () => {
    expect(stepsLine([think()], done).text).toBe('思考过程');
    expect(stepsLine([tool('读文件')], done).text).toBe('读文件');
  });
  it('进行中写正在做的那一步', () => {
    const live = { live: true, ended: null, L } as const;
    expect(stepsLine([think(3), think(undefined, true)], live)).toEqual({
      text: '思考中…',
      running: true,
    });
    expect(stepsLine([think(3), tool('在线搜索', 'running', '月相')], live).text).toBe(
      '在线搜索 · 月相',
    );
  });
  it('想到一半断了的写明', () => {
    const steps = [think(2), tool('在线搜索'), think(undefined, true)];
    expect(stepsLine(steps, { live: false, ended: 'abort', L }).text).toBe(
      '思考了 2 秒 · 在线搜索 · 思考被中止',
    );
    expect(stepsLine([think(undefined, true)], { live: false, ended: 'fail', L }).text).toBe(
      '思考中断',
    );
  });
  it('出错的步数：没执行的不算', () => {
    const skipped = { ...tool('b', 'error'), skipped: true } as StepPart;
    expect(stepsFailed([think(1), tool('a'), tool('a', 'error'), skipped])).toBe(1);
  });
  it('消息在往下出，或这一段自己没完，就是进行中；结束了的不是', () => {
    expect(stepsLive([tool('a')], true, null)).toBe(true);
    expect(stepsLive([tool('a', 'running')], false, null)).toBe(true);
    expect(stepsLive([tool('a')], false, null)).toBe(false);
    expect(stepsLive([think(undefined, true)], false, 'abort')).toBe(false);
  });
});
