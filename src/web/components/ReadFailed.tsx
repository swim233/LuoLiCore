import { useLayoutEffect, useRef } from 'react';
import { Button, Empty } from '@luoli/ui/controls';
import { beginRetry, useRetrying } from '../model/link';
import { getSource } from '../model/source';

/* 连上以后这个钮就没了，焦点还在它上面的，交给旁边一直在的：所在卡片的名字，整页、对话、小面板自己，左列是选中的那一行（一个会话都没有就给「新对话」） */
function handOver(btn: HTMLElement) {
  if (document.activeElement !== btn) return;
  const card = btn.closest('.card')?.querySelector<HTMLElement>('.card-open');
  const list = btn.closest('#list');
  const near = btn.closest<HTMLElement>('[tabindex="-1"]');
  requestAnimationFrame(() => {
    if (document.activeElement !== document.body) return;
    const row =
      list?.querySelector<HTMLElement>(
        '.li-wrap:not([data-hide]) > .conv-row[aria-current="true"]',
      ) ?? list?.querySelector<HTMLElement>('.li-wrap:not([data-hide]) > .conv-row, .dock-add');
    (card ?? row ?? near)?.focus({ preventScroll: true });
  });
}

/** 「重试」：等于左列的「立即重连」；这一次重连还没有结果时不能再点 */
export function RetryButton() {
  const retrying = useRetrying();
  const ref = useRef<HTMLButtonElement>(null);
  /* 清理函数跑的时候钮还在页面上，拿得到焦点在不在它上面 */
  useLayoutEffect(() => {
    const btn = ref.current;
    return () => {
      if (btn) handOver(btn);
    };
  }, []);
  return (
    <Button
      ref={ref}
      aria-disabled={retrying}
      onClick={() => {
        if (beginRetry()) getSource().reconnect();
      }}
    >
      重试
    </Button>
  );
}

/* 第一次取就连不上、手上什么都没有时的一块：「xx 读取失败」加「重试」（会话的列表、数据统计、任务用这一块）。
   取到过以后连不上不用它：内容留着，左上角说过了。 */
export function ReadFailed({ title, flat }: { title: string; flat?: boolean }) {
  return <Empty flat={flat} title={title} action={<RetryButton />} />;
}
