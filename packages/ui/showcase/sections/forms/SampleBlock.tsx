import { useState } from 'react';
import { Button } from '../../../src/controls';
import {
  CheckboxGroup,
  Checkbox,
  Form,
  FormField,
  Input,
  ListEdit,
  NumberInput,
  PasswordInput,
  Radio,
  RadioGroup,
  Select,
  Slider,
  Textarea,
} from '../../../src/forms';
import type { FormLayout } from '../../../src/forms';
import { Stage } from '../../components/Stage';
import { Block } from './shared';

/* 「设置表单」样例：照面板里设置的样子拼一张表单（名称、说明、报错取自面板），让控件放在真实的场景里看。夜空窗口的底（Stage sky），半透明面板（.ll-inset）分组，
   竖排和横排各摆一份。数据都是假的（没有真的 key、地址）。每一项离开时各自校验，底下的「保存」会把必填没填的、填错的一起标出来（Base UI 的 Form）。
   控件上不写原生的 required（表单项的 required 只画星号，读屏靠 Input、PasswordInput 上的 aria-required；Select、NumberInput 不收这个属性，没写）：
   写了原生 required 的话，空着时 Base UI 显示的是浏览器自己的「请填写此字段。」，不是 validate 里写的那句。 */
const MODELS = [
  { value: 'demo-chat', label: 'demo-chat' },
  { value: 'demo-chat-fast', label: 'demo-chat-fast' },
  { value: 'demo-reason', label: 'demo-reason' },
  { value: 'demo-vision', label: 'demo-vision' },
];
const TOOLS = [
  ['fetch', '抓取网页'],
  ['tasks', '任务'],
  ['services', '外部服务'],
] as const;

const need = (msg: string) => (v: unknown) => (v == null || String(v).trim() === '' ? msg : null);
const checkUrl = (v: unknown) => {
  const s = String(v ?? '').trim();
  if (s === '') return '请填写接口地址';
  try {
    const u = new URL(s);
    return /^https?:$/.test(u.protocol) ? null : '地址须以 http:// 或 https:// 开头';
  } catch {
    return '不是合法的 URL';
  }
};

function SettingsForm({ layout }: { layout?: FormLayout }) {
  const [saved, setSaved] = useState(false);
  /* 重置：换一个 key，整张表单重新挂上，回到初始值 */
  const [round, setRound] = useState(0);
  return (
    <Form
      key={round}
      layout={layout}
      onFormSubmit={() => setSaved(true)}
      onChange={() => setSaved(false)}
      data-demo={layout === 'row' ? 'settings-row' : 'settings-column'}
    >
      <div className="ll-inset sc-fm-group">
        <p className="sc-fm-group-title">模型</p>
        <FormField name="model" label="模型 id" required validate={need('请填写模型 id')}>
          <Input name="model" aria-required defaultValue="demo-chat" placeholder="demo-chat" />
        </FormField>
        <FormField
          name="baseUrl"
          label="接口地址"
          description="OpenAI 兼容接口的地址。"
          required
          validate={checkUrl}
        >
          <Input name="baseUrl" aria-required placeholder="https://example.invalid/v1" />
        </FormField>
        <FormField name="apiKey" label="API key" required validate={need('请填写 API key')}>
          <PasswordInput name="apiKey" aria-required placeholder="粘贴 key" />
        </FormField>
        <FormField
          name="pick"
          label="模型"
          nativeLabel={false}
          required
          validate={need('请选择模型')}
        >
          <Select name="pick" aria-label="模型" options={MODELS} placeholder="选择模型" />
        </FormField>
      </div>
      <div className="ll-inset sc-fm-group">
        <p className="sc-fm-group-title">回复</p>
        <FormField
          name="steps"
          label="最多步数"
          description="一次回复中请求模型的次数上限。"
          required
          validate={(x) => (x == null ? '请填写最多步数' : null)}
        >
          <NumberInput name="steps" defaultValue={50} min={1} max={200} />
        </FormField>
        <FormField name="timeout" label="回复时间限制" description="一次回复的总时长上限。">
          <NumberInput name="timeout" defaultValue={600} min={10} max={3600} step={10} unit="秒" />
        </FormField>
        <FormField name="fetchMode" label="抓取方式" group>
          <RadioGroup name="fetchMode" aria-label="抓取方式" defaultValue="article">
            <Radio value="article">正文模式</Radio>
            <Radio value="page">整页模式</Radio>
          </RadioGroup>
        </FormField>
        <FormField name="tools" label="启用的工具" group>
          <CheckboxGroup aria-label="启用的工具" defaultValue={['fetch', 'tasks']}>
            {TOOLS.map(([id, label]) => (
              <Checkbox key={id} value={id}>
                {label}
              </Checkbox>
            ))}
          </CheckboxGroup>
        </FormField>
        <FormField name="keepDays" label="保留天数" group>
          <Slider
            aria-label="保留天数"
            name="keepDays"
            min={0}
            max={90}
            defaultValue={30}
            renderValue={(n) => (n === 0 ? '永久' : `${n} 天`)}
          />
        </FormField>
      </div>
      <div className="ll-inset sc-fm-group">
        <p className="sc-fm-group-title">对话</p>
        <FormField label="唤醒词" description="群消息中出现任一唤醒词时触发回复。" group>
          <ListEdit aria-label="唤醒词" defaultValue={['nori', '洛璃']} placeholder="唤醒词" />
        </FormField>
        <FormField label="允许的群" description="仅在列出的群中工作。" group>
          <ListEdit aria-label="允许的群" defaultValue={['-100000000001']} placeholder="群 id" />
        </FormField>
        <FormField name="persona" label="人设" description="位于 system 的最前面。">
          <Textarea
            name="persona"
            count
            maxLength={2000}
            minRows={4}
            defaultValue="你是一个温和、爱开玩笑的群聊助手。"
          />
        </FormField>
      </div>
      <div className="sc-fm-actions">
        <Button size="lg" variant="primary" type="submit">
          保存
        </Button>
        <Button
          size="lg"
          type="button"
          onClick={() => {
            setSaved(false);
            setRound((n) => n + 1);
          }}
        >
          重置
        </Button>
        {saved && <span className="sc-fm-saved">已保存</span>}
      </div>
    </Form>
  );
}

export function SampleBlock() {
  return (
    <Block id="fm-sample">
      <div className="sc-fm-two">
        <Stage kind="lit">
          <div className="sc-fm-win">
            <p className="sc-fm-win-title">竖排</p>
            <SettingsForm />
          </div>
        </Stage>
        <Stage kind="lit">
          <div className="sc-fm-win">
            <p className="sc-fm-win-title">横排</p>
            <SettingsForm layout="row" />
          </div>
        </Stage>
      </div>
    </Block>
  );
}
