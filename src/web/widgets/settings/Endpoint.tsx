import { useEffect } from 'react';
import { Button, ConfirmButton, Dot, Spinner, Tag } from '@luoli/ui/controls';
import { Input, PasswordInput } from '@luoli/ui/forms';
import { useLinkPhase } from '../../model/link';
import {
  applyEndpoint,
  blurEndpoint,
  dropEndpointDrafts,
  dropKeyDraft,
  endpoint,
  focusEndpoint,
  probeEndpoint,
  setEndpointDraft,
  startKeyEdit,
  useEndpoint,
} from '../../model/endpoint';
import { API_KEY, endpointDrafted, isEndpointDraft, keyIsSet } from '../../model/endpoint-rules';
import type { EndpointName } from '../../model/endpoint-rules';
import { useSettings } from '../../model/settings';
import { problemText } from '../../model/settings-rules';
import { toast } from '../../state/ui';
import { usePick } from './pick';
import { ErrLine, RowShell } from './rows';
import type { FieldDef, SectionDef } from './schema';

/* 模型的接口三项（地址、API key、模型）：一张卡，三行加底下的一条。
   三项不逐项保存：改了的先是草稿（那一行标「尚未应用」），底下一条的「应用」把有草稿的几项一次存下、一起生效；
   「测试连接」用有草稿的几项（没改的用当前的）请求一次，不保存；「取消」丢掉三项的草稿。
   API key 只显示已设置、未设置；「替换」展开密码框（粘贴的值进草稿），「清除」要再点一次，点了以后这一行写「应用后清除」。
   存下以后任何地方都不显示它。草稿和请求的状态在 model/endpoint.ts。 */

/** 点完「取消」「撤销」以后，焦点回到那一行的钮（不然键盘用户的焦点落到页面上） */
const refocus = (id: string) => window.setTimeout(() => document.getElementById(id)?.focus(), 0);

/** 地址、模型：输入框里是草稿（没有草稿是存着的值） */
function TextRow({ f, name }: { f: FieldDef; name: EndpointName }) {
  const s = useSettings();
  const e = useEndpoint();
  const disabled = useLinkPhase() === 'down' || e.applying;
  const item = s.items[name];
  const stored = item && item.kind !== 'secret' && typeof item.value === 'string' ? item.value : '';
  const text = name in e.drafts ? ((e.drafts[name] as string | undefined) ?? '') : stored;
  const dirty = isEndpointDraft(name, e.drafts, s.items);
  const problem = e.errors[name];
  const id = 'st-' + name;
  const pick = usePick({ t: 'about', name }, f.label);
  // 输入框带着焦点被拿掉（切分组、关全屏）时不会有失焦事件：补上，不然「正在输入」的标记留着
  useEffect(
    () => () => {
      if (endpoint.get().focused === name) blurEndpoint(name);
    },
    [name],
  );
  return (
    <RowShell
      id={id}
      dataKey={name}
      label={f.label}
      desc={f.desc}
      pick={pick}
      state={
        dirty ? (
          <span className="st-state" data-tone="accent">
            尚未应用
          </span>
        ) : null
      }
      error={problem ? problemText(problem, f.label) : undefined}
    >
      <Input
        id={id}
        aria-label={f.label}
        className="st-text"
        inputClassName={f.mono ? 'st-mono' : undefined}
        value={text}
        disabled={disabled}
        placeholder={f.placeholder}
        invalid={!!problem}
        spellCheck={false}
        onValueChange={(t) => setEndpointDraft(name, t)}
        onFocus={() => focusEndpoint(name)}
        onBlur={() => blurEndpoint(name)}
      />
    </RowShell>
  );
}

/** API key：只显示有没有设置；替换（粘贴后进草稿）、清除（点两次，应用后清除，能撤销） */
function KeyRow({ f }: { f: FieldDef }) {
  const s = useSettings();
  const e = useEndpoint();
  const disabled = useLinkPhase() === 'down' || e.applying;
  const set = keyIsSet(s.items[API_KEY]);
  const draft = e.drafts[API_KEY];
  const id = 'st-' + API_KEY;
  // 核心服务不收这一项（400）的原因：画在这一行下面，和地址、模型两行一样（替换、清除两种草稿都可能被拒）
  const problem = e.errors[API_KEY];
  const pick = usePick({ t: 'about', name: API_KEY }, f.label);
  let body;
  if (draft === null) {
    body = (
      <div className="st-secret">
        <span className="st-secret-note">应用后清除</span>
        <Button
          size="sm"
          variant="ghost"
          disabled={disabled}
          onClick={() => {
            dropKeyDraft();
            refocus(id);
          }}
        >
          撤销
        </Button>
      </div>
    );
  } else if (draft !== undefined) {
    const cancel = () => {
      dropKeyDraft();
      refocus(id);
    };
    body = (
      <div className="st-secret" data-editing="">
        <PasswordInput
          id={id}
          autoFocus
          className="st-grow"
          value={draft}
          disabled={disabled}
          placeholder="粘贴新的值"
          invalid={!!problem}
          aria-label={f.label}
          onValueChange={(t) => setEndpointDraft(API_KEY, t)}
          onKeyDown={(ev) => {
            if (ev.key === 'Escape') {
              ev.stopPropagation();
              cancel();
            }
          }}
        />
        <Button variant="ghost" size="lg" disabled={disabled} onClick={cancel}>
          取消
        </Button>
      </div>
    );
  } else {
    body = (
      <div className="st-secret">
        {set && (
          <span className="st-mask" aria-hidden="true">
            ••••••••••••
          </span>
        )}
        {set ? <Tag variant="soft">已设置</Tag> : <Tag>未设置</Tag>}
        {/* 钮不接行上的 <label for>（会把钮的名字换成「API key」）：名字自己写成「替换 API key」 */}
        <Button
          size="sm"
          id={id}
          aria-label={`${set ? '替换' : '设置'} ${f.label}`}
          disabled={disabled}
          onClick={startKeyEdit}
        >
          {set ? '替换' : '设置'}
        </Button>
        {set && (
          <ConfirmButton
            size="sm"
            variant="ghost"
            armedLabel="再点一次清除"
            disabled={disabled}
            onConfirm={() => setEndpointDraft(API_KEY, null)}
          >
            清除
          </ConfirmButton>
        )}
      </div>
    );
  }
  return (
    <RowShell
      id={typeof draft === 'string' ? id : undefined}
      dataKey={API_KEY}
      label={f.label}
      desc={f.desc}
      pick={pick}
      error={problem ? problemText(problem, f.label) : undefined}
    >
      {body}
    </RowShell>
  );
}

/** 测试连接旁边的说明：没测过时写一句提示，请求中、通了、不通写结果 */
function ProbeNote({ drafted }: { drafted: boolean }) {
  const { probe } = useEndpoint();
  switch (probe.phase) {
    case 'busy':
      return (
        <>
          <Spinner tone="accent" /> 正在请求…
        </>
      );
    case 'ok':
      return (
        <>
          <Dot tone="ok" /> 连接正常 · {probe.model} · {probe.seconds} 秒
        </>
      );
    case 'fail':
      return (
        <>
          <Dot tone="danger" /> 连接失败：{probe.error}
        </>
      );
    default:
      return (
        <>{drafted ? '以当前填写的值请求一次，不保存。' : '请求一次，确认接口、key 与模型可用。'}</>
      );
  }
}

/** 把焦点放到某一项的输入框（自己先查不过时，带用户去改）；名称那个选中的按钮不算 */
const focusField = (name: EndpointName) =>
  document.querySelector<HTMLElement>(`[data-key="${name}"] .st-row-r :is(input, button)`)?.focus();

/** 应用：成功后底部的提示（密钥替换、清除另有一句） */
export async function applyDrafts() {
  const out = await applyEndpoint();
  if (!out) return;
  if (!out.ok) {
    if (out.focus) focusField(out.focus);
    return;
  }
  toast('已应用，自下一次回复起生效');
  if (out.key) toast(out.key === 'replaced' ? 'API key 已替换' : 'API key 已清除');
}

/** 接口三项这一节（卡片、底下一条） */
export function EndpointSection({ sec }: { sec: SectionDef }) {
  const s = useSettings();
  const e = useEndpoint();
  const down = useLinkPhase() === 'down';
  const drafted = endpointDrafted(e.drafts, s.items);
  const n = drafted.length;
  const fields = sec.fields.filter((f) => f.name in s.items);
  if (!fields.length) return null;
  return (
    <section className="st-sec">
      <header className="st-sec-h">
        <h4>{sec.title}</h4>
        {sec.note && <span>{sec.note}</span>}
      </header>
      <div className="st-card">
        {fields.map((f) =>
          f.name === API_KEY ? (
            <KeyRow key={f.name} f={f} />
          ) : (
            <TextRow key={f.name} f={f} name={f.name as EndpointName} />
          ),
        )}
        <div className="st-cardfoot">
          <Button
            size="sm"
            disabled={e.probe.phase === 'busy' || e.applying || down}
            onClick={() => void probeEndpoint().then((bad) => bad && focusField(bad))}
          >
            测试连接
          </Button>
          <span
            className="st-probe-note"
            data-tone={e.probe.phase === 'fail' ? 'danger' : undefined}
            role="status"
          >
            <ProbeNote drafted={n > 0} />
          </span>
          {n > 0 && (
            <>
              <span className="st-bar-sp" />
              <Button variant="ghost" disabled={e.applying} onClick={dropEndpointDrafts}>
                取消
              </Button>
              <Button
                variant="primary"
                disabled={e.applying || down}
                title="Ctrl+S"
                onClick={() => void applyDrafts()}
              >
                {e.applying ? '应用中…' : `应用 ${n} 项修改`}
              </Button>
            </>
          )}
        </div>
        {e.footError && (
          <div className="st-footerr">
            <ErrLine>{problemText(e.footError, '')}</ErrLine>
          </div>
        )}
      </div>
    </section>
  );
}
