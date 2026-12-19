import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Button, Spinner } from '@luoli/ui/controls';
import { Input } from '@luoli/ui/forms';
import { IconAlert } from '@luoli/ui/icons';
import { StaticBadge } from '../components/Badge';
import { HINT_TEXT, hintIsError } from '../model/auth-rules';
import { useAuth } from '../model/auth';
import { loginWithPasskey, loginWithPassword, startAutofill, stopAutofill } from '../model/session';

/* 登录页：没登录时整个面板换成它，不出顶栏和桌面（它们要的数据都在登录后面），只留背景的夜空，中间一块登录的面。
   内容：标题、密码框、「登录」「使用通行密钥登录」两个钮、一行提示（出错时）。拿不到助手的名字，标题只写「登录」。
   状态在 model/auth.ts：请求中（钮转圈、不能重复点）、各种提示、密码登录暂停（密码那一半变淡、不能用，通行密钥照常）、
   还没设密码（整块只剩标题和一句话）。登录被撤掉回来时提示是「登录已失效，请重新登录」。通行密钥的弹窗被用户自己取消时不提示。
   样子：玻璃面，居中，360 宽，上面是顶栏状态钮里那枚徽记（静止的，不冒 z、不碎星尘），面下面没有别的字（用户定的，2026-12）。
   密码框空着时点「登录」或按回车不发请求，焦点回到密码框；钮不按是否为空变淡：密码管理器自动填的密码在用户第一次操作页面前读不到，钮会一直淡着。提交时取框里此刻的值。
   「使用通行密钥登录」只在这个地址能用通行密钥、而且添加过至少一把时出（model/auth.ts 的 passkey）；没取到登录状态（连不上核心服务）时不出，取到以后按这条规矩出；密码框的自动填充里也列出通行密钥（浏览器支持时，见 session.ts 的 startAutofill）。
   键盘：打开时焦点在密码框（密码登录暂停时在「使用通行密钥登录」上）；Tab 的顺序是密码框、「登录」、「使用通行密钥登录」。
   窗口很矮、很窄时页面自己滚，面不出界。样式在 styles/login.css。 */

export function LoginPage({ leaving }: { leaving: boolean }) {
  const unset = useAuth((s) => s.unset);
  const intro = useAuth((s) => s.intro);
  return (
    <div
      className="lg"
      data-leaving={leaving ? '' : undefined}
      data-intro={intro ? undefined : 'none'}
    >
      <section className="lg-face ll-glass" aria-labelledby="lg-title">
        <div className="lg-badge">
          <StaticBadge size={44} />
        </div>
        <h1 className="lg-title" id="lg-title">
          登录
        </h1>
        {unset ? <Unset /> : <LoginForm />}
      </section>
    </div>
  );
}

/** 还没设密码：整块只剩标题和这一句 */
function Unset() {
  return <p className="lg-note">{HINT_TEXT.unset}</p>;
}

function LoginForm() {
  const busy = useAuth((s) => s.busy);
  const paused = useAuth((s) => s.paused);
  const hint = useAuth((s) => s.hint);
  const passkey = useAuth((s) => s.passkey);
  const [password, setPassword] = useState('');
  const pwRef = useRef<HTMLInputElement>(null);
  const keyRef = useRef<HTMLButtonElement>(null);
  // 打开时焦点在密码框；密码登录暂停时密码框不能用，焦点放在通行密钥的钮上
  useEffect(() => {
    (paused ? keyRef : pwRef).current?.focus();
  }, [paused]);
  // 密码框的自动填充里列出通行密钥；离开登录页时中止
  useEffect(() => {
    if (passkey) void startAutofill();
    return stopAutofill;
  }, [passkey]);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || paused) return;
    // 取框里此刻的值，不用 state：浏览器的密码管理器自动填的密码，在用户第一次操作页面之前脚本读不到，也没有 input 事件
    const value = pwRef.current?.value ?? password;
    if (!value) {
      pwRef.current?.focus();
      return;
    }
    const out = await loginWithPassword(value);
    if (out === 'wrong') {
      // 密码错：清空密码框，焦点回到框里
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
        onValueChange={setPassword}
      />
      <Button
        type="submit"
        variant="primary"
        size="lg"
        className="lg-btn"
        disabled={paused}
        aria-disabled={busy !== null || undefined}
      >
        {busy === 'password' && <Spinner />}登录
      </Button>
      {passkey && (
        <Button
          ref={keyRef}
          size="lg"
          className="lg-btn"
          aria-disabled={busy !== null || undefined}
          onClick={() => void loginWithPasskey()}
        >
          {busy === 'passkey' && <Spinner tone="state" />}使用通行密钥登录
        </Button>
      )}
      <div className="lg-hint-slot">
        {hint &&
          (hintIsError(hint) ? (
            <p className="ll-form-err" role="alert">
              <IconAlert className="ll-form-err-ic" />
              <span>{HINT_TEXT[hint]}</span>
            </p>
          ) : (
            <p className="lg-hint-note" role="status">
              {HINT_TEXT[hint]}
            </p>
          ))}
      </div>
    </form>
  );
}
