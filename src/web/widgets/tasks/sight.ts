import { useLayoutEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import type { TaskRow } from '../../model/types';
import { flyingOf } from './groups';
import type { Slot } from './groups';

/* 卡片滚到了哪：两头各淡出多高，哪几格从这里打开整页时飞过去 */

const FADE_TOP = 24;
const FADE_LOW = 32;
/** 不滚、不长高多久算停住了 */
const REST_MS = 100;

/** 一头淡出多高。beyond 是那一头外面还有多少内容，gap 是离露全了的那一行的字多远，held 是现在淡着多高（停住以后传 0）。
    停着时不淡到露全了的行；动着时只加高不减，免得每过一行闪一下 */
export const fadeOf = (full: number, beyond: number, gap: number, held: number): number =>
  beyond <= 1 ? 0 : Math.min(full, beyond, Math.max(gap, held));

let first: string | undefined;
/** 打开整页的那一刻，卡片里头一个飞的任务是哪一格 */
export const cardFlying = () => first;

/** 返回飞过去的格子：只有字整个露在淡出的两段之间的任务，日期跟着它下面那一行 */
export function useSight(box: RefObject<HTMLElement | null>, slots: readonly Slot<TaskRow>[]) {
  const [keys, setKeys] = useState('');
  const held = useRef([0, 0]);
  const look = useRef<(rest: boolean) => void>(() => {});
  look.current = (rest) => {
    const el = box.current!;
    const { top, bottom } = el.getBoundingClientRect();
    const textOf = (e: Element) => {
      const a = (e.firstElementChild ?? e).getBoundingClientRect();
      const b = (e.lastElementChild ?? e).getBoundingClientRect();
      return { top: a.top, bottom: b.bottom };
    };
    const seen = (list: string) =>
      [...el.querySelectorAll(list)]
        .filter((e) => !e.closest('[data-gone]'))
        .map(textOf)
        .filter((r) => r.bottom > r.top && r.top >= top - 0.5 && r.bottom <= bottom + 0.5);
    const rows = seen('.tk-row, .tk-box[data-open] .tk-more > *');
    /* 底下只剩一个日期、它下面的任务没露出来时，日期照样淡掉：那是下面还有的意思 */
    const heads = [...rows, ...seen('.tk-day')];
    const [start, end] = rest ? [0, 0] : held.current;
    const y = el.scrollTop;
    const up = fadeOf(FADE_TOP, y, Math.min(...heads.map((r) => r.top)) - top, start);
    const low = fadeOf(
      FADE_LOW,
      el.scrollHeight - el.clientHeight - y,
      bottom - Math.max(...rows.map((r) => r.bottom)),
      end,
    );
    held.current = [up, low];
    el.style.setProperty('--f0', `${up}px`);
    el.style.setProperty('--f1', `${low}px`);

    const whole = (key: string) => {
      const at = el.querySelector(`[data-slot="${key}"]:not([data-gone]) :is(.tk-row, .tk-day)`);
      const r = at && textOf(at);
      return !!r && r.top >= top + up - 0.5 && r.bottom <= bottom - low + 0.5;
    };
    const fly = flyingOf(slots.filter((s) => 'task' in s && whole(s.key))).map((s) => s.key);
    const days = slots.filter(
      (s, i) => 'label' in s && slots[i + 1] && fly.includes(slots[i + 1].key) && whole(s.key),
    );
    first = fly[0];
    setKeys([...days.map((s) => s.key), ...fly].join());
  };
  const move = useRef(() => {});
  useLayoutEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    move.current = () => {
      look.current(false);
      clearTimeout(timer);
      timer = setTimeout(() => look.current(true), REST_MS);
    };
    const el = box.current!;
    const on = () => move.current();
    el.addEventListener('scroll', on, { passive: true });
    const ro = new ResizeObserver(on);
    ro.observe(el);
    ro.observe(el.firstElementChild!);
    return () => {
      clearTimeout(timer);
      el.removeEventListener('scroll', on);
      ro.disconnect();
    };
  }, []);
  useLayoutEffect(() => move.current());
  return new Set(keys.split(','));
}
