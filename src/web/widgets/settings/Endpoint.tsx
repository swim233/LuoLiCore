import { useEffect } from 'react';
import { Button, ConfirmButton, Dot, Spinner, Tag } from '@luoli/ui/controls';
import { Input, PasswordInput, Textarea } from '@luoli/ui/forms';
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
import {
  endpointDrafted,
  isEndpointDraft,
  isEndpointSecret,
  keyIsSet,
} from '../../model/endpoint-rules';
import type { EndpointName, EndpointSecret } from '../../model/endpoint-rules';
import { useSettings } from '../../model/settings';
import { problemText } from '../../model/settings-rules';
import { toast } from '../../state/ui';
import { usePick } from './pick';
import { SecBlock } from './parts';
import { ErrLine, RowShell } from './rows';
import type { FieldDef, SectionDef } from './schema';

/* 模型的接口四项（地址、API key、附加请求头、模型）：一节，四行加底下的一条。
   四项不逐项保存：改了的先是草稿（那一行标「未保存」），底下一条的「保存 n 项修改」把有草稿的几项一次存下、一起生效；
   「测试连接」用有草稿的几项（没改的用当前的）请求一次，不保存；「放弃」丢掉四项的草稿。
   两项密钥（API key、附加请求头）只显示已设置、未设置；「替换」展开输入框（API key 是密码框，附加请求头是多行的，这一行
   改成控件占满名称下面一整行），输入的值进草稿；「清除」要再点一次，点了以后这一行写「保存后清除」。
   存下以后任何地方都不显示它们。草稿和请求的状态在 model/endpoint.ts。 */

/** 点完「放弃」「撤销」以后，焦点回到那一行的钮（不然键盘用户的焦点落到页面上） */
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
      dataKey={name}
      changed={item?.source === 'file'}
      label={f.label}
      desc={f.desc}
      pick={pick}
      state={dirty ? <Tag tone="accent">未保存</Tag> : null}
      error={problem ? problemText(problem, f.label) : undefined}
    >
      <Input
        id={id}
        aria-label={f.label}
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

/**
 * 两项密钥（API key、附加请求头）：只显示有没有设置；替换（输入后进草稿）、清除（点两次，点了以后这一行写「保存后清除」，
 * 保存时才清除，能撤销）。多行的（附加请求头）替换时是多行的输入框，控件占满名称下面一整行
 */
function SecretRow({ f, name }: { f: FieldDef; name: EndpointSecret }) {
  const s = useSettings();
  const e = useEndpoint();
  const disabled = useLinkPhase() === 'down' || e.applying;
  const item = s.items[name];
  const set = keyIsSet(item);
  const multiline = !!item?.multiline;
  const draft = e.drafts[name];
  const id = 'st-' + name;
  // 核心服务不收这一项（400）的原因：画在这一行下面，和地址、模型两行一样（替换、清除两种草稿都可能被拒）
  const problem = e.errors[name];
  const pick = usePick({ t: 'about', name }, f.label);
  const editing = typeof draft === 'string';
  let body;
  if (draft === null) {
    body = (
      <>
        <span className="set-note">保存后清除</span>
        <Button
          size="sm"
          variant="ghost"
          disabled={disabled}
          onClick={() => {
            dropKeyDraft(name);
            refocus(id);
          }}
        >
          撤销
        </Button>
      </>
    );
  } else if (draft !== undefined) {
    const cancel = () => {
      dropKeyDraft(name);
      refocus(id);
    };
    const onKeyDown = (ev: { key: string; stopPropagation: () => void }) => {
      if (ev.key === 'Escape') {
        ev.stopPropagation();
        cancel();
      }
    };
    body = multiline ? (
      <div className="st-credbox st-grow">
        <Textarea
          id={id}
          autoFocus
          className="st-pk"
          aria-label={f.label}
          value={draft}
          minRows={4}
          maxRows={8}
          spellCheck={false}
          disabled={disabled}
          invalid={!!problem}
          placeholder="粘贴内容"
          onChange={(ev) => setEndpointDraft(name, ev.target.value)}
          onKeyDown={onKeyDown}
        />
        <Button variant="ghost" size="sm" disabled={disabled} onClick={cancel}>
          放弃
        </Button>
      </div>
    ) : (
      <>
        <PasswordInput
          id={id}
          autoFocus
          value={draft}
          disabled={disabled}
          placeholder="粘贴新的值"
          invalid={!!problem}
          aria-label={f.label}
          onValueChange={(t) => setEndpointDraft(name, t)}
          onKeyDown={onKeyDown}
        />
        <Button variant="ghost" size="lg" disabled={disabled} onClick={cancel}>
          放弃
        </Button>
      </>
    );
  } else {
    body = (
      <>
        {set && (
          <span className="set-mask" aria-hidden="true">
            ••••••••••••
          </span>
        )}
        {set ? <Tag>已设置</Tag> : <Tag>未设置</Tag>}
        {/* 钮不接行上的 <label for>（会把钮的名字换成「API key」）：名字自己写成「替换 API key」 */}
        <Button
          size="sm"
          id={id}
          aria-label={`${set ? '替换' : '设置'} ${f.label}`}
          disabled={disabled}
          onClick={() => startKeyEdit(name)}
        >
          {set ? '替换' : '设置'}
        </Button>
        {set && (
          <ConfirmButton
            size="sm"
            armedLabel="再点一次清除"
            disabled={disabled}
            onConfirm={() => setEndpointDraft(name, null)}
          >
            清除
          </ConfirmButton>
        )}
      </>
    );
  }
  return (
    <RowShell
      dataKey={name}
      changed={item?.source === 'file'}
      label={f.label}
      desc={f.desc}
      pick={pick}
      wide={multiline && editing}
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
          <Dot tone="ok" /> 连接成功 · {probe.model} · {probe.seconds} 秒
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
  document
    .querySelector<HTMLElement>(`[data-key="${name}"] .ll-setrow-ctl :is(input, textarea, button)`)
    ?.focus();

/** 保存：成功后底部的提示（密钥替换、清除另有一句） */
export async function applyDrafts() {
  const out = await applyEndpoint();
  if (!out) return;
  if (!out.ok) {
    if (out.focus) focusField(out.focus);
    return;
  }
  toast('已保存，自下一次回复起生效');
  if (out.key) toast(out.key === 'replaced' ? '已替换：API key' : '已清除：API key');
  if (out.headers) {
    toast(out.headers === 'replaced' ? '已替换：附加请求头' : '已清除：附加请求头');
  }
}

/** 接口四项这一节（四行、底下一条） */
export function EndpointSection({ sec }: { sec: SectionDef }) {
  const s = useSettings();
  const e = useEndpoint();
  const down = useLinkPhase() === 'down';
  const drafted = endpointDrafted(e.drafts, s.items);
  const n = drafted.length;
  const fields = sec.fields.filter((f) => f.name in s.items);
  if (!fields.length) return null;
  return (
    <SecBlock title={sec.title} note={sec.note}>
      <div className="set-rows">
        {fields.map((f) => {
          const name = f.name as EndpointName;
          return isEndpointSecret(name) ? (
            <SecretRow key={name} f={f} name={name} />
          ) : (
            <TextRow key={name} f={f} name={name} />
          );
        })}
      </div>
      <div className="set-actions">
        <div className="set-actions-side">
          <Button
            aria-disabled={e.probe.phase === 'busy' || e.applying || down || undefined}
            onClick={() => void probeEndpoint().then((bad) => bad && focusField(bad))}
          >
            测试连接
          </Button>
          <span
            className="set-probe-note"
            data-tone={e.probe.phase === 'fail' ? 'danger' : undefined}
            role="status"
          >
            <ProbeNote drafted={n > 0} />
          </span>
        </div>
        {n > 0 && (
          <div className="set-actions-side">
            <Button
              variant="ghost"
              aria-disabled={e.applying || undefined}
              onClick={dropEndpointDrafts}
            >
              放弃
            </Button>
            <Button
              variant="primary"
              aria-disabled={e.applying || down || undefined}
              title="Ctrl+S"
              onClick={() => void applyDrafts()}
            >
              {e.applying ? '保存中…' : `保存 ${n} 项修改`}
            </Button>
          </div>
        )}
      </div>
      {e.footError && (
        <div className="set-footerr">
          <ErrLine>{problemText(e.footError, '')}</ErrLine>
        </div>
      )}
    </SecBlock>
  );
}
