import { useState } from 'react';
import { Button } from '../../../src/controls';
import { Form, FormField, Input, NumberInput, Select, Textarea } from '../../../src/forms';
import { Stage } from '../../components/Stage';
import { Group } from '../shared';

/* 「表单项与校验」一块：标签、控件、说明、错误信息摆在一起的壳（接 Base UI 的 Field），竖排和横排各摆几个；
   出错是红线、一点红底、下面一行带图标的红字；下面一张小表单，每一项离开时各自校验，点「校验」把没填的、填错的一起标出来；
   控件上不写原生的 required（表单项的 required 只画星号，读屏靠控件上的 aria-required），空着的提示由 validate 给，免得显示浏览器自己的「请填写此字段。」 */
const isUrl = (v: unknown) => {
  const s = String(v ?? '').trim();
  if (s === '') return '请填写接口地址';
  try {
    const u = new URL(s);
    return /^https?:$/.test(u.protocol) ? null : '地址须以 http:// 或 https:// 开头';
  } catch {
    return '不是合法的 URL';
  }
};

export function FieldBlock() {
  const [done, setDone] = useState(false);
  return (
    <Group id="fm-field">
      <div className="sc-fm-two">
        <Stage kind="lit">
          <p className="sc-fm-cap">竖排</p>
          <Form data-demo="field-column">
            <FormField label="模型 id" description="回复与摘要使用的模型 id。" required>
              <Input defaultValue="demo-chat" />
            </FormField>
            <FormField label="接口地址" error="地址须以 http:// 或 https:// 开头">
              <Input defaultValue="example" />
            </FormField>
            <FormField label="最多步数" error="须不小于 1">
              <NumberInput defaultValue={0} min={1} max={200} />
            </FormField>
            <FormField label="模型" nativeLabel={false} error="请选择模型">
              <Select
                aria-label="模型"
                options={[{ value: 'demo-chat', label: 'demo-chat' }]}
                placeholder="选择模型"
              />
            </FormField>
          </Form>
        </Stage>
        <Stage kind="lit">
          <p className="sc-fm-cap">横排</p>
          <Form layout="row" data-demo="field-row">
            <FormField label="模型 id" description="回复与摘要使用的模型 id。" required>
              <Input defaultValue="demo-chat" />
            </FormField>
            <FormField label="接口地址" error="地址须以 http:// 或 https:// 开头">
              <Input defaultValue="example" />
            </FormField>
            <FormField label="最多步数" description="1 到 200" error="须不小于 1">
              <NumberInput defaultValue={0} min={1} max={200} />
            </FormField>
            <FormField label="人设" description="位于 system 的最前面。">
              <Textarea minRows={2} placeholder="输入内容" />
            </FormField>
          </Form>
        </Stage>
      </div>
      <h4 className="sc-h4">试用</h4>
      <Stage kind="lit">
        <Form
          data-demo="field-live"
          onFormSubmit={() => setDone(true)}
          onChange={() => setDone(false)}
        >
          <FormField
            name="model"
            label="模型 id"
            required
            validate={(v) => (String(v ?? '').trim().length < 3 ? '须至少 3 个字符' : null)}
          >
            <Input name="model" aria-required placeholder="demo-chat" />
          </FormField>
          <FormField name="url" label="接口地址" required validate={isUrl}>
            <Input name="url" aria-required placeholder="https://example.invalid/v1" />
          </FormField>
          <div className="sc-fm-actions">
            <Button size="lg" variant="primary" type="submit">
              校验
            </Button>
            {done && <span className="sc-fm-saved">校验通过</span>}
          </div>
        </Form>
      </Stage>
    </Group>
  );
}
