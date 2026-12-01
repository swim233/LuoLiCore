import { Form, FormField, Input, NumberInput, PasswordInput, Select } from '../../src/forms';
import type { SelectItems } from '../../src/forms';
import { formSize, sizeAttr, sizeControl } from './form-common';
import { jsx, jsxOpen } from './jsx';
import { definePage } from './types';
import type { Control, ValuesOf } from './types';

/* 表单样例的页面定义（没有组件，没有属性表）：舞台里是面板设置「模型」里接口那几项拼成的一张小表单，
   整张表单摆在半透明面板（ll-inset）里；排法、尺寸给 Form 一次，里面的表单项和控件都跟着。
   自动演示只换值：排法换成 row、尺寸换成 sm，再回来。「全部状态」里是整张设置表单（竖排、横排各一份，带校验） */

const controls = [
  {
    key: 'layout',
    label: '排法',
    kind: 'seg',
    options: [
      ['column', '竖排'],
      ['row', 'row'],
    ],
    init: 'column',
  },
  sizeControl,
] as const satisfies readonly Control[];
export type FormSampleValues = ValuesOf<typeof controls>;

const MODELS: SelectItems = [
  { value: 'demo-chat', label: 'demo-chat' },
  { value: 'demo-vision', label: 'demo-vision' },
];

/** 一个表单项（缩进两格）：开头标签、里面的一行控件（缩进四格）、结尾标签 */
const fieldLines = (attrs: string[], inner: string): string[] => [
  ...jsxOpen('FormField', attrs, 2),
  inner,
  '  </FormField>',
];

/** 用法的几行：排法、尺寸给 Form 一次，和默认值（竖排、lg）一样的不写 */
export function formSampleUsage(v: FormSampleValues): string {
  return [
    'const MODELS = [',
    `  { value: 'demo-chat',`,
    `    label: 'demo-chat' },`,
    `  { value: 'demo-vision',`,
    `    label: 'demo-vision' },`,
    '];',
    '',
    ...jsxOpen('Form', [
      ...(v.layout === 'row' ? ['layout="row"'] : []),
      ...(sizeAttr(v.size) ? [sizeAttr(v.size)!] : []),
    ]),
    ...fieldLines(['label="接口地址"'], jsx('Input', [], undefined, 4)),
    ...fieldLines(['label="API key"'], jsx('PasswordInput', [], undefined, 4)),
    ...fieldLines(
      ['label="模型"', 'nativeLabel={false}'],
      jsx(
        'Select',
        ['aria-label="模型"', 'options={MODELS}', 'placeholder="选择模型"'],
        undefined,
        4,
      ),
    ),
    ...fieldLines(
      ['label="最多步数"'],
      jsx('NumberInput', ['defaultValue={50}', 'min={1}', 'max={200}'], undefined, 4),
    ),
    '</Form>',
  ].join('\n');
}

export const formSamplePage = definePage({
  zoom: 1.2,
  blurb: '表单控件拼成的设置表单',
  controls,
  stageHeight: 520,
  preset: 'layout',
  related: ['form-field', 'input', 'select'],
  spot: () => 'rgba(138, 156, 240, 0.3)',
  script: [
    { wait: 2000, set: { layout: 'row' } },
    { wait: 2500, set: { size: 'sm' } },
    { wait: 2500, set: { layout: 'column' } },
    { wait: 2500, set: { size: 'lg' } },
    { wait: 1500 },
  ],
  Stage: ({ v }) => (
    <div className="sp-fm-form ll-inset sp-fm-sample">
      <Form layout={v.layout === 'row' ? 'row' : undefined} size={formSize(v.size)}>
        <FormField label="接口地址">
          <Input />
        </FormField>
        <FormField label="API key">
          <PasswordInput />
        </FormField>
        <FormField label="模型" nativeLabel={false}>
          <Select aria-label="模型" options={MODELS} placeholder="选择模型" />
        </FormField>
        <FormField label="最多步数">
          <NumberInput defaultValue={50} min={1} max={200} />
        </FormField>
      </Form>
    </div>
  ),
  imports: () =>
    [
      `import {`,
      `  Form,`,
      `  FormField,`,
      `  Input,`,
      `  NumberInput,`,
      `  PasswordInput,`,
      `  Select,`,
      `} from '@luoli/ui/forms';`,
    ].join('\n'),
  usage: formSampleUsage,
});
