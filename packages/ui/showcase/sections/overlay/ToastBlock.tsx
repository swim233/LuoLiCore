import { useRef } from 'react';
import { Button } from '../../../src/controls';
import { toast } from '../../../src/overlay';
import { Seg } from '../../components/Seg';
import { Stage } from '../../components/Stage';
import {
  TOAST_DURATIONS,
  chooseToastDuration,
  setToasterOn,
  useToastDuration,
} from '../../lib/overlay-prefs';
import { Group } from '../controls/shared';

/* 「toast」一块：停留时间的试用、各种 toast、连发五条、原地更新、全部关掉、Toaster 挂上之前发的补得出来 */
export function ToastBlock() {
  const duration = useToastDuration();
  const n = useRef(0);
  const pre = () => {
    /* 卸掉 Toaster，在它不在的时候连发两条，再挂回去：这两条要补得出来 */
    setToasterOn(false);
    setTimeout(() => {
      toast('Toaster 挂载前发送的第 1 条');
      toast('Toaster 挂载前发送的第 2 条', { tone: 'danger' });
      setTimeout(() => setToasterOn(true), 500);
    }, 100);
  };
  return (
    <Group id="ov-toast">
      <div className="sc-ov-lookbar">
        <b>停留时间</b>
        <Seg<number>
          label="toast 的停留时间"
          value={duration}
          items={TOAST_DURATIONS.map((d) => [d, `${d / 1000} 秒`] as const)}
          onPick={chooseToastDuration}
        />
        <span className="sc-ov-cap">面板 2.6 秒 · 默认 4 秒</span>
      </div>
      <Stage kind="page">
        <div className="sc-ov-row-demo" data-demo="toast-buttons">
          <Button onClick={() => toast('已恢复默认布局')} data-toast="short">
            一句话
          </Button>
          <Button
            onClick={() =>
              toast(
                '请求失败（429），已重试 2 次，请稍后再试；如果问题持续出现，请检查接口地址和密钥是否正确。',
              )
            }
            data-toast="long"
          >
            长句
          </Button>
          <Button
            onClick={() => toast('请求失败（429），已重试 2 次', { tone: 'danger' })}
            data-toast="danger"
          >
            出错
          </Button>
          <Button
            onClick={() =>
              toast('已删除此会话', {
                action: { label: '撤销', onClick: () => toast('已撤销') },
              })
            }
            data-toast="action"
          >
            带按钮
          </Button>
          <Button
            onClick={() => toast('部件的位置和大小已回到默认。', { title: '布局已恢复' })}
            data-toast="title"
          >
            带标题
          </Button>
          <Button
            onClick={() => {
              for (let i = 1; i <= 5; i++) toast(`连发的第 ${i} 条`);
            }}
            data-toast="five"
          >
            连发五条
          </Button>
          <Button
            onClick={() => {
              for (let i = 1; i <= 5; i++) setTimeout(() => toast(`陆续发送的第 ${i} 条`), i * 450);
            }}
            data-toast="five-slow"
          >
            陆续五条
          </Button>
          <Button
            onClick={() => {
              n.current += 1;
              toast(`已更新 ${n.current} 次`, { id: 'demo-update', duration: 0 });
            }}
            data-toast="update"
          >
            原地更新
          </Button>
          <Button onClick={() => toast.dismiss()} data-toast="dismiss">
            关闭全部
          </Button>
          <Button onClick={pre} data-toast="pre">
            挂载前发送
          </Button>
        </div>
      </Stage>
    </Group>
  );
}
