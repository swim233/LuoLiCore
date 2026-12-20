import { useMemo } from 'react';
import { mergeLabels } from '../../merge-labels';
import type { ViewerLabels } from './types';

/* 看图层里写死的话：中文默认值，用的项目可以按需换（同聊天内容的 labels，只写要换的几条）。
   能点的东西的读屏名字和悬停说明（复制图片、下载原图、关闭、上一张、下一张）也在这里。 */
export const DEFAULT_VIEWER_LABELS: ViewerLabels = {
  dialog: '查看图片',
  copyImage: '复制图片',
  downloadImage: '下载原图',
  close: '关闭',
  prev: '上一张',
  next: '下一张',
  counter: (index, total) => `${index} / ${total}`,
  description: '描述',
  descriptionPending: '描述生成中',
  descriptionFailed: '无法生成描述',
  expand: '展开',
  collapse: '收起',
  copied: '已复制图片',
  copyFailed: '复制失败',
  imageLost: '图片已丢失',
};

export function useViewerLabels(over?: Partial<ViewerLabels>): ViewerLabels {
  return useMemo(() => mergeLabels(DEFAULT_VIEWER_LABELS, over), [over]);
}
