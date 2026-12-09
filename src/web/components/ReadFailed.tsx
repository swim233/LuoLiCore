import { Button, Empty } from '@luoli/ui/controls';
import { beginRetry, useRetrying } from '../model/link';
import { getSource } from '../model/source';

/** 「重试」：等于顶栏的「立即重连」；这一次重连还没有结果时不能再点 */
export function RetryButton() {
  const retrying = useRetrying();
  return (
    <Button
      size="sm"
      aria-disabled={retrying}
      onClick={() => {
        if (beginRetry()) getSource().reconnect();
      }}
    >
      重试
    </Button>
  );
}

/* 第一次取就连不上、手上什么都没有时的一块：「xx 读取失败」加「重试」（会话的列表、今日概况、任务用这一块）。
   取到过以后连不上不用它：内容留着，顶栏说过了。 */
export function ReadFailed({ title, flat }: { title: string; flat?: boolean }) {
  return <Empty flat={flat} title={title} action={<RetryButton />} />;
}
