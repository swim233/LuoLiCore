import { useState } from 'react';
import { Select } from '../../../src/forms';
import type { SelectItems } from '../../../src/forms';
import { Group } from '../shared';
import { Force, SizeRows, StateGrid } from './shared';
import type { StateCell } from './shared';

/* 「下拉选择」一块：打开用「长开」（钮的底长成浮层的底）；当前项打勾；选项多了里面滚；能分组、能禁用某一项 */
const MODELS: SelectItems = [
  { value: 'demo-chat', label: 'demo-chat' },
  { value: 'demo-chat-fast', label: 'demo-chat-fast', hint: '快' },
  { value: 'demo-reason', label: 'demo-reason', hint: '推理' },
  { value: 'demo-old', label: 'demo-old', disabled: true },
  { value: 'demo-vision', label: 'demo-vision' },
];
const GROUPED: SelectItems = [
  {
    label: '对话',
    options: [
      { value: 'demo-chat', label: 'demo-chat' },
      { value: 'demo-chat-fast', label: 'demo-chat-fast' },
    ],
  },
  {
    label: '推理',
    options: [
      { value: 'demo-reason', label: 'demo-reason' },
      { value: 'demo-reason-pro', label: 'demo-reason-pro', disabled: true },
    ],
  },
  {
    label: '看图',
    options: [{ value: 'demo-vision', label: 'demo-vision' }],
  },
];
const LONG: SelectItems = Array.from({ length: 36 }, (_, i) => ({
  value: `item-${i + 1}`,
  label: `第 ${i + 1} 个选项`,
}));

export function SelectBlock() {
  const [v, setV] = useState<string | null>('demo-chat');
  const cells: StateCell[] = (
    [
      ['rest', '平时'],
      ['hover', '悬停'],
      ['focus', '焦点'],
      ['placeholder', '占位'],
      ['disabled', '禁用'],
      ['invalid', '出错'],
    ] as const
  ).map(([id, label]) => {
    const node = (
      <Select
        aria-label={id}
        options={MODELS}
        defaultValue={id === 'placeholder' ? null : 'demo-chat'}
        placeholder="选择模型"
        disabled={id === 'disabled'}
        invalid={id === 'invalid'}
      />
    );
    return {
      id,
      label,
      node:
        id === 'hover' ? (
          <Force hover=".ll-dd">{node}</Force>
        ) : id === 'focus' ? (
          <Force focus=".ll-dd">{node}</Force>
        ) : (
          node
        ),
    };
  });
  return (
    <Group id="fm-select">
      <StateGrid name="select-states" cells={cells} />
      <h4 className="sc-h4">试用</h4>
      <StateGrid
        name="select-live"
        cells={[
          {
            id: 'flat',
            label: '平常',
            node: (
              <Select
                aria-label="模型"
                options={MODELS}
                value={v}
                onValueChange={setV}
                placeholder="选择模型"
              />
            ),
          },
          {
            id: 'grouped',
            label: '分组',
            node: <Select aria-label="分组" options={GROUPED} placeholder="选择模型" />,
          },
          {
            id: 'long',
            label: '很多项',
            node: <Select aria-label="很多" options={LONG} defaultValue="item-3" />,
          },
        ]}
      />
      <p className="sc-fm-out" data-out="select">
        当前项：{v ?? '未选'}
      </p>
      <h4 className="sc-h4">尺寸</h4>
      <SizeRows
        name="select-sizes"
        render={(size) => (
          <Select size={size} aria-label="尺寸" options={MODELS} defaultValue="demo-chat" />
        )}
      />
    </Group>
  );
}
