import { FormField, Input } from '../../src/forms';
import type { FormFieldProps, FormProps } from '../../src/forms';
import { disabledControl, formSize, sizeAttr, sizeControl } from './form-common';
import { jsxOpen, strAttr } from './jsx';
import { definePage, named, propsTable } from './types';
import type { Control, ValuesOf } from './types';

/* 表单项与校验（FormField、Form）的页面定义：舞台里是一个表单项包着一个输入框（面板设置里「接口地址」那样），
   输入框真的接着校验：什么都没填就离开，下面出一行红字。「出错」是外面给的错误文字（error）。
   尺寸要给表单项和里面的输入框各给一次（Form 里统一给的写法在「表单样例」那一页）；校验不用写 validationMode：库的默认就是输入框失焦时做；必填时表单项的 required 只画星号，读屏靠输入框上的 aria-required（不写原生的 required：原生的先于 validate，空着时显示的是浏览器自己的话）。
   自动演示只换值：平常、出错、横排、横排加出错、回到平常 */

const controls = [
  { key: 'label', label: '名称', kind: 'text', init: '接口地址' },
  { key: 'description', label: '说明', kind: 'text', init: '服务商提供的地址' },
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
  { key: 'required', label: '必填', kind: 'switch', init: false },
  { key: 'error', label: '出错', kind: 'switch', init: false },
  sizeControl,
  disabledControl,
] as const satisfies readonly Control[];
export type FormFieldValues = ValuesOf<typeof controls>;

/** 没填时的错误文字：校验和「出错」是同一句 */
const EMPTY = '请填写接口地址';
const validate = (value: unknown) => (value ? null : EMPTY);

/** 用法的几行：校验用最短的写法；出错时多一个 error；必填时输入框写 aria-required（表单项的 required 只画星号）；尺寸不是默认的 lg 时表单项和里面的输入框各写一次；和默认值一样的属性不写 */
export function formFieldUsage(v: FormFieldValues): string {
  const size = sizeAttr(v.size);
  return [
    ...jsxOpen('FormField', [
      strAttr('label', v.label || '名称'),
      ...(v.description ? [strAttr('description', v.description)] : []),
      ...(v.layout === 'row' ? ['layout="row"'] : []),
      ...(v.required ? ['required'] : []),
      'validate={(v) =>',
      `  v ? null : '${EMPTY}'}`,
      ...(v.error ? [strAttr('error', EMPTY)] : []),
      ...(size ? [size] : []),
      ...(v.disabled ? ['disabled'] : []),
    ]),
    `  <Input${v.required ? ' aria-required' : ''}${size ? ` ${size}` : ''} />`,
    '</FormField>',
  ].join('\n');
}

export const formFieldPage = definePage({
  zoom: 1.6,
  blurb: '带校验与错误提示',
  controls,
  preset: 'layout',
  related: ['field', 'input', 'form-sample'],
  spot: (v) => (v.error ? 'rgba(230, 120, 120, 0.26)' : 'rgba(138, 156, 240, 0.3)'),
  script: [
    { wait: 1800, set: { error: true } },
    { wait: 2200, set: { error: false } },
    { wait: 1800, set: { layout: 'row' } },
    { wait: 2200, set: { error: true } },
    { wait: 2200, set: { error: false, layout: 'column' } },
    { wait: 1400 },
  ],
  Stage: ({ v }) => (
    <div className="sp-fm-form">
      <FormField
        label={v.label || '名称'}
        description={v.description || undefined}
        layout={v.layout === 'row' ? 'row' : undefined}
        required={v.required}
        error={v.error ? EMPTY : undefined}
        size={formSize(v.size)}
        disabled={v.disabled}
        validate={validate}
      >
        <Input aria-required={v.required || undefined} size={formSize(v.size)} />
      </FormField>
    </div>
  ),
  imports: () => `import { FormField, Input } from '@luoli/ui/forms';`,
  usage: formFieldUsage,
  tables: [
    named(
      'FormField',
      propsTable<FormFieldProps>([
        { name: 'name', type: 'string' },
        { name: 'label', type: 'ReactNode' },
        { name: 'description', type: 'ReactNode' },
        { name: 'layout', type: `'row'` },
        { name: 'size', type: `'sm' | 'md' | 'lg'`, def: `'lg'` },
        { name: 'required', type: 'boolean' },
        { name: 'invalid', type: 'boolean' },
        { name: 'error', type: 'ReactNode' },
        { name: 'disabled', type: 'boolean' },
        { name: 'validate', type: '(value, formValues) => string | string[] | null' },
        { name: 'validationMode', type: `'onBlur' | 'onChange' | 'onSubmit'`, def: `'onBlur'` },
        { name: 'group', type: 'boolean' },
        { name: 'nativeLabel', type: 'boolean' },
        { name: 'className', type: 'string' },
        { name: 'children', type: 'ReactNode' },
      ]),
    ),
    named(
      'Form',
      propsTable<FormProps>(
        [
          { name: 'size', type: `'sm' | 'md' | 'lg'`, def: `'lg'` },
          { name: 'layout', type: `'row'` },
          { name: 'errors', type: 'Record<string, string | string[]>' },
          { name: 'onFormSubmit', type: '(formValues, eventDetails) => void' },
          { name: 'validationMode', type: `'onBlur' | 'onChange' | 'onSubmit'`, def: `'onBlur'` },
          { name: 'className', type: 'string' },
        ],
        `Omit<FormHTMLAttributes<HTMLFormElement>, 'onSubmit'>`,
      ),
    ),
  ],
});
