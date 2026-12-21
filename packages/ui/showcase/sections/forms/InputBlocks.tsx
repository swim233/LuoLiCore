import { useState } from 'react';
import { Checkbox, Input, NumberInput, PasswordInput, Textarea } from '../../../src/forms';
import { IconSearch } from '../../../src/icons';
import { Group } from '../shared';
import { Force, SizeRows, StateGrid } from './shared';
import type { StateCell } from './shared';

/* 「单行输入」「密码输入」「数字输入」「多行输入」四块：各状态摆一排、三档尺寸摆三行，加几个能试用的 */

/** 平时、悬停、焦点这三个格子要强制样子，别的格子是真的状态 */
function cells(
  make: (kind: string) => React.ReactNode,
  ids: readonly (readonly [string, string])[],
) {
  return ids.map(([id, label]): StateCell => {
    const node = make(id);
    return {
      id,
      label,
      node:
        id === 'hover' ? (
          <Force hover=".ll-input, .ll-dd">{node}</Force>
        ) : id === 'focus' ? (
          <Force focus=".ll-input-el, .ll-dd">{node}</Force>
        ) : (
          node
        ),
    };
  });
}

const STATES = [
  ['rest', '平时'],
  ['hover', '悬停'],
  ['focus', '焦点'],
  ['filled', '有值'],
  ['placeholder', '占位'],
  ['disabled', '禁用'],
  ['readonly', '只读'],
  ['invalid', '出错'],
] as const;

export function InputBlock() {
  const [v, setV] = useState('星空观测站');
  return (
    <Group id="fm-input">
      <StateGrid
        name="input-states"
        cells={cells(
          (id) => (
            <Input
              aria-label={id}
              value={
                id === 'filled' || id === 'readonly' || id === 'invalid' || id === 'disabled'
                  ? '一段文字'
                  : undefined
              }
              onValueChange={() => {}}
              placeholder={id === 'placeholder' ? '占位文字' : undefined}
              disabled={id === 'disabled'}
              readOnly={id === 'readonly'}
              invalid={id === 'invalid'}
            />
          ),
          STATES,
        )}
      />
      <h4 className="sc-h4">前后缀、清除</h4>
      <StateGrid
        name="input-affix"
        cells={[
          {
            id: 'lead',
            label: '前缀：图标',
            node: <Input aria-label="搜索" leading={<IconSearch />} placeholder="搜索" />,
          },
          {
            id: 'unit',
            label: '后缀：单位',
            node: <Input aria-label="超时" defaultValue="30" trailing="秒" />,
          },
          {
            id: 'clear',
            label: '可清除',
            node: (
              <Input
                aria-label="可清除"
                clearable
                value={v}
                onValueChange={setV}
                placeholder="输入内容"
              />
            ),
          },
          {
            id: 'both',
            label: '前缀加可清除',
            node: (
              <Input
                aria-label="前缀加清除"
                leading={<IconSearch />}
                clearable
                defaultValue="读书会"
              />
            ),
          },
        ]}
      />
      <h4 className="sc-h4">尺寸</h4>
      <SizeRows
        name="input-sizes"
        render={(size) => <Input size={size} aria-label="尺寸" defaultValue="一段文字" />}
      />
    </Group>
  );
}

export function PasswordBlock() {
  return (
    <Group id="fm-password">
      <StateGrid
        name="password-states"
        cells={cells(
          (id) => (
            <PasswordInput
              aria-label={id}
              defaultValue={
                id === 'filled' || id === 'invalid' || id === 'disabled' || id === 'readonly'
                  ? 'demo-key-0000'
                  : undefined
              }
              placeholder={id === 'placeholder' ? '粘贴 API key' : undefined}
              disabled={id === 'disabled'}
              readOnly={id === 'readonly'}
              invalid={id === 'invalid'}
            />
          ),
          STATES,
        )}
      />
      <h4 className="sc-h4">尺寸</h4>
      <SizeRows
        name="password-sizes"
        render={(size) => (
          <PasswordInput size={size} aria-label="尺寸" defaultValue="demo-key-0000" />
        )}
      />
    </Group>
  );
}

export function NumberBlock() {
  const [scrub, setScrub] = useState(false);
  const [wheel, setWheel] = useState(false);
  const [val, setVal] = useState<number | null>(50);
  return (
    <Group id="fm-number">
      <StateGrid
        name="number-states"
        cells={cells(
          (id) => (
            <NumberInput
              aria-label={id}
              defaultValue={
                id === 'rest' || id === 'hover' || id === 'focus' || id === 'placeholder'
                  ? undefined
                  : 50
              }
              placeholder={id === 'placeholder' ? '1 到 200' : undefined}
              min={1}
              max={200}
              disabled={id === 'disabled'}
              readOnly={id === 'readonly'}
              invalid={id === 'invalid'}
            />
          ),
          STATES,
        )}
      />
      <h4 className="sc-h4">试用</h4>
      <div className="sc-fm-row" style={{ marginBottom: 10 }}>
        <Checkbox checked={scrub} onCheckedChange={setScrub}>
          拖动改值
        </Checkbox>
        <Checkbox checked={wheel} onCheckedChange={setWheel}>
          滚轮改值
        </Checkbox>
        <span className="sc-fm-out" data-out="number">
          数值：{val === null ? '空' : val}
        </span>
      </div>
      <StateGrid
        name="number-live"
        cells={[
          {
            id: 'steps',
            label: '最多步数',
            node: (
              <NumberInput
                aria-label="最多步数"
                value={val}
                onValueChange={setVal}
                min={1}
                max={200}
                scrub={scrub}
                wheel={wheel}
              />
            ),
          },
          {
            id: 'timeout',
            label: '回复时间限制',
            node: (
              <NumberInput
                aria-label="回复时间限制"
                defaultValue={600}
                min={10}
                max={3600}
                step={10}
                unit="秒"
                scrub={scrub}
                wheel={wheel}
              />
            ),
          },
          {
            id: 'decimal',
            label: '小数',
            node: (
              <NumberInput
                aria-label="温度"
                defaultValue={0.7}
                min={0}
                max={2}
                step={0.1}
                format={{ minimumFractionDigits: 1, maximumFractionDigits: 1 }}
                scrub={scrub}
                wheel={wheel}
              />
            ),
          },
        ]}
      />
      <h4 className="sc-h4">尺寸</h4>
      <SizeRows
        name="number-sizes"
        render={(size) => (
          <NumberInput size={size} aria-label="尺寸" defaultValue={12} unit="秒" min={0} max={99} />
        )}
      />
    </Group>
  );
}

export function TextareaBlock() {
  const [text, setText] = useState('');
  return (
    <Group id="fm-textarea">
      <StateGrid
        name="textarea-states"
        cells={cells(
          (id) => (
            <Textarea
              aria-label={id}
              minRows={2}
              defaultValue={
                id === 'filled' || id === 'invalid' || id === 'disabled' || id === 'readonly'
                  ? '第一行\n第二行'
                  : undefined
              }
              placeholder={id === 'placeholder' ? '输入内容' : undefined}
              disabled={id === 'disabled'}
              readOnly={id === 'readonly'}
              invalid={id === 'invalid'}
            />
          ),
          STATES,
        )}
      />
      <h4 className="sc-h4">试用</h4>
      <StateGrid
        name="textarea-live"
        cells={[
          {
            id: 'auto',
            label: '带字数',
            node: (
              <Textarea
                aria-label="自动长高"
                value={text}
                onChange={(e) => setText(e.target.value)}
                count
                maxLength={200}
                placeholder="输入内容"
              />
            ),
          },
          {
            id: 'fixed',
            label: '固定高度',
            node: (
              <Textarea
                aria-label="固定高度"
                autosize={false}
                minRows={3}
                defaultValue={'一\n二\n三\n四\n五'}
              />
            ),
          },
        ]}
      />
      <h4 className="sc-h4">尺寸</h4>
      <SizeRows
        name="textarea-sizes"
        withButton={false}
        render={(size) => (
          <Textarea size={size} aria-label="尺寸" minRows={2} defaultValue={'两行字\n第二行'} />
        )}
      />
    </Group>
  );
}
