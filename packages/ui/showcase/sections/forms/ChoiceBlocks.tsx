import { useState } from 'react';
import { Checkbox, CheckboxGroup, Radio, RadioGroup, Slider } from '../../../src/forms';
import { Group } from '../shared';
import { Force, SizeRows, StateGrid } from './shared';
import type { StateCell } from './shared';

/* 「复选框」「单选」「滑块」三块 */
const TOOLS = ['fetch', 'search', 'calc', 'clock'];

export function CheckBlock() {
  const [picked, setPicked] = useState<string[]>(['fetch']);
  const cell = (
    id: string,
    label: string,
    props: Record<string, unknown>,
    force?: 'hover' | 'focus',
  ): StateCell => {
    const node = <Checkbox {...props}>选项</Checkbox>;
    return {
      id,
      label,
      node:
        force === 'hover' ? (
          <Force hover=".ll-check">{node}</Force>
        ) : force === 'focus' ? (
          <Force focus=".ll-check-box">{node}</Force>
        ) : (
          node
        ),
    };
  };
  return (
    <Group id="fm-check">
      <StateGrid
        name="check-states"
        cells={[
          cell('rest', '平时', { 'aria-label': '平时' }),
          cell('hover', '悬停', { 'aria-label': '悬停' }, 'hover'),
          cell('focus', '焦点', { 'aria-label': '焦点' }, 'focus'),
          cell('checked', '选中', { 'aria-label': '选中', defaultChecked: true }),
          cell('indeterminate', '半选', { 'aria-label': '半选', indeterminate: true }),
          cell('disabled', '禁用', { 'aria-label': '禁用', disabled: true }),
          cell('disabled-on', '禁用且选中', {
            'aria-label': '禁用且选中',
            disabled: true,
            defaultChecked: true,
          }),
          cell('readonly', '只读', { 'aria-label': '只读', readOnly: true, defaultChecked: true }),
        ]}
      />
      <h4 className="sc-h4">复选组</h4>
      <StateGrid
        name="check-group"
        cells={[
          {
            id: 'group',
            label: '竖排',
            node: (
              <CheckboxGroup
                aria-label="启用的工具"
                value={picked}
                onValueChange={setPicked}
                allValues={TOOLS}
              >
                <Checkbox parent>全选</Checkbox>
                {TOOLS.map((t) => (
                  <Checkbox key={t} value={t}>
                    {t}
                  </Checkbox>
                ))}
              </CheckboxGroup>
            ),
          },
          {
            id: 'group-row',
            label: '横排',
            node: (
              <CheckboxGroup aria-label="一行" orientation="row" defaultValue={['calc']}>
                {TOOLS.map((t) => (
                  <Checkbox key={t} value={t}>
                    {t}
                  </Checkbox>
                ))}
              </CheckboxGroup>
            ),
          },
          {
            id: 'group-out',
            label: '选中项',
            node: (
              <span className="sc-fm-out" data-out="check">
                {JSON.stringify(picked)}
              </span>
            ),
          },
        ]}
      />
      <h4 className="sc-h4">尺寸</h4>
      <SizeRows
        name="check-sizes"
        withButton={false}
        render={(size) => (
          <div className="sc-fm-row">
            <Checkbox size={size} defaultChecked>
              选中
            </Checkbox>
            <Checkbox size={size} indeterminate>
              半选
            </Checkbox>
            <Checkbox size={size}>没选</Checkbox>
          </div>
        )}
      />
    </Group>
  );
}

export function RadioBlock() {
  const [v, setV] = useState('article');
  const radio = (
    id: string,
    label: string,
    props: Record<string, unknown>,
    force?: 'hover' | 'focus',
  ): StateCell => {
    const node = (
      <RadioGroup
        aria-label={label}
        defaultValue={id === 'rest' || id === 'hover' || id === 'focus' ? undefined : 'a'}
      >
        <Radio value="a" {...props}>
          选项
        </Radio>
      </RadioGroup>
    );
    return {
      id,
      label,
      node:
        force === 'hover' ? (
          <Force hover=".ll-check">{node}</Force>
        ) : force === 'focus' ? (
          <Force focus=".ll-check-box">{node}</Force>
        ) : (
          node
        ),
    };
  };
  return (
    <Group id="fm-radio">
      <StateGrid
        name="radio-states"
        cells={[
          radio('rest', '平时', {}),
          radio('hover', '悬停', {}, 'hover'),
          radio('focus', '焦点', {}, 'focus'),
          radio('checked', '选中', {}),
          radio('disabled', '禁用', { disabled: true }),
        ]}
      />
      <h4 className="sc-h4">单选组</h4>
      <StateGrid
        name="radio-live"
        cells={[
          {
            id: 'col',
            label: '竖排',
            node: (
              <RadioGroup aria-label="抓取方式" value={v} onValueChange={setV}>
                <Radio value="article">正文模式</Radio>
                <Radio value="page">整页模式</Radio>
                <Radio value="raw" disabled>
                  原始（尚未支持）
                </Radio>
              </RadioGroup>
            ),
          },
          {
            id: 'row',
            label: '横排',
            node: (
              <RadioGroup aria-label="一行" orientation="row" defaultValue="b">
                <Radio value="a">甲</Radio>
                <Radio value="b">乙</Radio>
                <Radio value="c">丙</Radio>
              </RadioGroup>
            ),
          },
          {
            id: 'out',
            label: '选中项',
            node: (
              <span className="sc-fm-out" data-out="radio">
                {v}
              </span>
            ),
          },
        ]}
      />
      <h4 className="sc-h4">尺寸</h4>
      <SizeRows
        name="radio-sizes"
        withButton={false}
        render={(size) => (
          <RadioGroup aria-label="尺寸" orientation="row" size={size} defaultValue="a">
            <Radio value="a">选中</Radio>
            <Radio value="b">没选</Radio>
          </RadioGroup>
        )}
      />
    </Group>
  );
}

export function SliderBlock() {
  const [days, setDays] = useState(30);
  const cell = (
    id: string,
    label: string,
    props: Record<string, unknown>,
    force?: 'hover' | 'focus',
  ): StateCell => {
    const node = <Slider aria-label={label} defaultValue={40} {...props} />;
    return {
      id,
      label,
      node:
        force === 'hover' ? (
          <Force hover=".ll-slider-thumb">{node}</Force>
        ) : force === 'focus' ? (
          <Force focus=".ll-slider-thumb input">{node}</Force>
        ) : (
          node
        ),
    };
  };
  return (
    <Group id="fm-slider">
      <StateGrid
        name="slider-states"
        cells={[
          cell('rest', '平时', {}),
          cell('hover', '悬停', {}, 'hover'),
          cell('focus', '焦点', {}, 'focus'),
          cell('min', '最小', { defaultValue: 0 }),
          cell('max', '最大', { defaultValue: 100 }),
          cell('disabled', '禁用', { disabled: true }),
        ]}
      />
      <h4 className="sc-h4">试用</h4>
      <StateGrid
        name="slider-live"
        cells={[
          {
            id: 'days',
            label: '自定义文字',
            node: (
              <Slider
                aria-label="保留天数"
                min={0}
                max={90}
                value={days}
                onValueChange={setDays}
                renderValue={(n) => (n === 0 ? '永久' : `${n} 天`)}
              />
            ),
          },
          {
            id: 'steps',
            label: '步长与单位',
            node: (
              <Slider aria-label="步长 10" min={0} max={100} step={10} defaultValue={50} unit="%" />
            ),
          },
          {
            id: 'out',
            label: '数值',
            node: (
              <span className="sc-fm-out" data-out="slider">
                {days}
              </span>
            ),
          },
        ]}
      />
      <h4 className="sc-h4">尺寸</h4>
      <SizeRows
        name="slider-sizes"
        render={(size) => <Slider size={size} aria-label="尺寸" defaultValue={40} />}
      />
    </Group>
  );
}
