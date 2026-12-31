import { useRef } from 'react';
import type { Ref } from 'react';
import { Spinner } from '@luoli/ui/controls';
import { IconX } from '@luoli/ui/icons';
import type { Att } from './chatState';
import { useAttsWheel } from './useAttsWheel';

/* 待发的图：一行，多了横着滚 */
export function Atts({
  atts,
  onRemove,
  ref,
}: {
  atts: readonly Att[];
  onRemove: (id: string) => void;
  ref?: Ref<HTMLDivElement>;
}) {
  const row = useRef<HTMLDivElement>(null);
  useAttsWheel(row, true);
  /* 移掉一张，后一张挪到鼠标下面：它的 × 直接亮着，不再淡入一次 */
  const remove = (id: string) => {
    const el = row.current!;
    el.dataset.calm = '';
    setTimeout(() => delete el.dataset.calm, 200);
    onRemove(id);
  };
  return (
    <div ref={ref}>
      <div className="ci-atts" ref={row} data-native-wheel="">
        {atts.map((a) => (
          <span
            className="ci-att"
            data-state={a.state}
            key={a.id}
            title={a.state === 'failed' ? `${a.name}：${a.error ?? '上传失败'}` : a.name}
          >
            <img src={a.url} alt={a.name || '图片'} draggable={false} />
            {a.state === 'uploading' && (
              <span className="ci-att-on" role="img" aria-label="上传中">
                <Spinner />
              </span>
            )}
            {a.state === 'failed' && (
              <span className="ci-att-on" role="img" aria-label="上传失败">
                <b>!</b>
              </span>
            )}
            <button
              type="button"
              className="ci-att-x"
              title="移除这张图片"
              aria-label={'移除图片 ' + a.name}
              onClick={() => remove(a.id)}
            >
              <IconX />
            </button>
          </span>
        ))}
      </div>
    </div>
  );
}
