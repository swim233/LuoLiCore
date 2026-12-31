import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { Button, Spinner } from '@luoli/ui/controls';
import { Input } from '@luoli/ui/forms';
import { IconAlert } from '@luoli/ui/icons';
import { Moon } from '../components/Moon';
import { HINT_TEXT, hintIsError } from '../model/auth-rules';
import { auth, useAuth } from '../model/auth';
import { loginWithPasskey, loginWithPassword, startAutofill, stopAutofill } from '../model/session';

/* 登录页：没登录时整个面板换成它。拿不到助手的名字，标题只写「登录」。状态在 model/auth.ts，什么时候出在 model/session.ts。
   - 「登录」不按密码框是否为空变淡，提交时取框里此刻的值：密码管理器自动填的密码，在用户第一次操作页面前读不到；
   - 一颗钮在等时两颗都不能再点，用 aria-disabled，焦点留在原处；密码登录暂停时只停用密码那一半；
   - 登录成功后留着淡出（leaving，app.tsx），焦点交给对话的输入框，手指操作的设备上给对话那一块，免得弹出键盘。
   样式在 styles/login.css */

export function LoginPage({ leaving }: { leaving: boolean }) {
  const unset = useAuth((s) => s.unset);
  const intro = useAuth((s) => s.intro);
  useLayoutEffect(() => {
    if (!leaving) return;
    const sheet = document.getElementById('sheet');
    const input = matchMedia('(pointer: coarse)').matches
      ? null
      : sheet?.querySelector<HTMLElement>('textarea:enabled');
    (input ?? sheet)?.focus({ preventScroll: true });
  }, [leaving]);
  return (
    <div
      className="lg"
      data-leaving={leaving ? '' : undefined}
      data-intro={intro ? undefined : 'none'}
      inert={leaving}
    >
      <section className="lg-box" aria-labelledby="lg-title">
        <Moon size={54} />
        <h1 id="lg-title">登录</h1>
        {unset ? <p className="lg-hint">{HINT_TEXT.unset}</p> : <LoginForm />}
      </section>
    </div>
  );
}

function LoginForm() {
  const busy = useAuth((s) => s.busy);
  const paused = useAuth((s) => s.paused);
  const hint = useAuth((s) => s.hint);
  const passkey = useAuth((s) => s.passkey);
  const [password, setPassword] = useState('');
  const pwRef = useRef<HTMLInputElement>(null);
  const keyRef = useRef<HTMLButtonElement>(null);
  /* 密码登录暂停时密码框不能用，焦点放在通行密钥的钮上 */
  useEffect(() => {
    (paused ? keyRef : pwRef).current?.focus();
  }, [paused]);
  useEffect(() => {
    if (passkey) void startAutofill();
    return stopAutofill;
  }, [passkey]);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || paused) return;
    const value = pwRef.current?.value ?? password;
    if (!value) {
      pwRef.current?.focus();
      return;
    }
    if ((await loginWithPassword(value)) === 'wrong') {
      setPassword('');
      pwRef.current?.focus();
    }
  };
  return (
    <form className="lg-form" onSubmit={(e) => void submit(e)} noValidate>
      <Input
        ref={pwRef}
        type="password"
        name="password"
        autoComplete="current-password webauthn"
        aria-label="密码"
        placeholder="密码"
        value={password}
        readOnly={busy === 'password'}
        disabled={paused}
        invalid={hint === 'wrong'}
        onValueChange={(v) => {
          setPassword(v);
          if (hint === 'wrong') auth.set({ hint: null });
        }}
      />
      {hint && hintIsError(hint) ? (
        <p className="lg-hint" data-bad="" role="alert">
          <IconAlert />
          {HINT_TEXT[hint]}
        </p>
      ) : (
        <p className="lg-hint" role="status">
          {hint && HINT_TEXT[hint]}
        </p>
      )}
      <Button
        type="submit"
        variant="primary"
        className="lg-btn"
        disabled={paused}
        aria-disabled={busy !== null || undefined}
      >
        <Waiting on={busy === 'password'}>登录</Waiting>
      </Button>
      {passkey && (
        <Button
          ref={keyRef}
          className="lg-btn"
          aria-disabled={busy !== null || undefined}
          onClick={() => void loginWithPasskey()}
        >
          <Waiting on={busy === 'passkey'}>使用通行密钥登录</Waiting>
        </Button>
      )}
    </form>
  );
}

/** 钮上的字，等的时候左边多三个点；点不占位置，字不挪 */
const Waiting = ({ on, children }: { on: boolean; children: ReactNode }) => (
  <span className="lg-word">
    {on && <Spinner />}
    {children}
  </span>
);
