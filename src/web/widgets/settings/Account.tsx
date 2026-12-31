import { useEffect, useRef, useState } from 'react';
import type { FormEvent, Ref } from 'react';
import { Button, Spinner } from '@luoli/ui/controls';
import { PasswordInput } from '@luoli/ui/forms';
import { toast } from '@luoli/ui/overlay';
import { changePassword, loadPasskeys } from '../../model/account';
import { NEW_PASSWORD_TEXT, newPasswordProblem } from '../../model/auth-rules';
import { useLinkPhase } from '../../model/link';
import { logout } from '../../model/session';
import { ActionRow, ErrText, Row, SecBlock, useLate } from './parts';
import { PasskeySection } from './Passkeys';
import { groupOf } from './schema';
import { TgRow } from './TgRow';

/* 设置里的「账号」一组：一个账号，密码和通行密钥任选一种登录（ADR-0034）。修改密码是表单，不算设置的草稿，离开这一组就没了 */

type Field = 'current' | 'next' | 'again';
const EMPTY = { current: '', next: '', again: '' };

function PasswordSection() {
  const down = useLinkPhase() === 'down';
  const [text, setText] = useState(EMPTY);
  const [busy, setBusy] = useState(false);
  const late = useLate(busy);
  const [problem, setProblem] = useState<{ field: Field; text: string } | null>(null);
  const currentRef = useRef<HTMLInputElement>(null);
  const filled = text.current !== '' && text.next !== '' && text.again !== '';
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || down || !filled) return;
    // 新密码够不够长、两次写得一样不一样：面板里就查，不发请求
    const bad = newPasswordProblem(text.next, text.again);
    if (bad) {
      setProblem({ field: bad === 'short' ? 'next' : 'again', text: NEW_PASSWORD_TEXT[bad] });
      return;
    }
    setBusy(true);
    setProblem(null);
    const out = await changePassword(text.current, text.next);
    setBusy(false);
    if (out.ok) {
      setText(EMPTY);
      toast('密码已修改，其他设备已退出登录');
      return;
    }
    setProblem({ field: 'current', text: out.text });
    if (out.wrong) {
      setText((t) => ({ ...t, current: '' }));
      currentRef.current?.focus();
    }
  };
  const row = (field: Field, label: string, auto: string, ref?: Ref<HTMLInputElement>) => (
    <Row name={label} data-key={'pw-' + field}>
      <PasswordInput
        ref={ref}
        size="lg"
        name={auto}
        autoComplete={auto}
        aria-label={label}
        value={text[field]}
        readOnly={busy}
        disabled={down}
        invalid={problem?.field === field}
        onValueChange={(v) => {
          setText((t) => ({ ...t, [field]: v }));
          setProblem(null);
        }}
      />
    </Row>
  );
  return (
    <form onSubmit={(e) => void submit(e)} noValidate>
      <SecBlock title="修改密码">
        {row('current', '当前密码', 'current-password', currentRef)}
        {row('next', '新密码', 'new-password')}
        {row('again', '确认新密码', 'new-password')}
        <div className="set-row set-formfoot">
          <div className="set-row-main">
            {problem && <ErrText>{problem.text}</ErrText>}
            <Button type="submit" aria-disabled={late || down || !filled || undefined}>
              {late && <Spinner />}修改密码
            </Button>
          </div>
        </div>
      </SecBlock>
    </form>
  );
}

/** 登录通知：这一组里唯一一项普通的设置（字段在 schema.ts 的 account 组里） */
function NotifySection() {
  const sec = groupOf('account').sections[0];
  return (
    <SecBlock title={sec.title}>
      {sec.fields.map((f) => (
        <TgRow key={f.name} f={f} />
      ))}
    </SecBlock>
  );
}

/** 退出登录：只退当前这一台，直接退出，不要确认框；退出完面板换成登录页 */
function LogoutSection() {
  const [busy, setBusy] = useState(false);
  const late = useLate(busy);
  const down = useLinkPhase() === 'down';
  return (
    <SecBlock>
      <ActionRow
        disabled={down}
        onClick={() => {
          if (busy) return;
          setBusy(true);
          logout().catch(() => {
            setBusy(false);
            toast('无法连接核心服务', { tone: 'danger' });
          });
        }}
      >
        退出登录
        {late && <Spinner tone="dim" />}
      </ActionRow>
    </SecBlock>
  );
}

export function AccountBody() {
  useEffect(() => void loadPasskeys(), []);
  return (
    <>
      <PasswordSection />
      <PasskeySection />
      <NotifySection />
      <LogoutSection />
    </>
  );
}
