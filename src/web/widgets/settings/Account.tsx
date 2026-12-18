import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Button, Dot, Spinner } from '@luoli/ui/controls';
import { Input, PasswordInput } from '@luoli/ui/forms';
import { IconCheck } from '@luoli/ui/icons';
import {
  ConfirmDialog,
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogTitle,
} from '@luoli/ui/overlay';
import {
  addPasskey,
  changePassword,
  deletePasskey,
  loadPasskeys,
  renamePasskey,
  undoRename,
  useAccount,
} from '../../model/account';
import type { Passkey } from '../../model/auth-api';
import {
  HINT_TEXT,
  NEW_PASSWORD_TEXT,
  newPasswordProblem,
  passkeyMeta,
} from '../../model/auth-rules';
import { useLinkPhase } from '../../model/link';
import { logout } from '../../model/session';
import { getDef, hueOf } from '../../state/desk';
import { toast } from '../../state/ui';
import { SecBlock } from './parts';
import { ErrLine, RowShell, SettingRow } from './rows';
import { groupOf } from './schema';

/* 设置里的「账号」一组：一个账号，密码和通行密钥任选一种登录（ADR-0034）。从上到下三节、最下面一个钮：
   修改密码（三个密码框加一个钮，表单，不算设置的草稿）、通行密钥（列表：改名原地变输入框，删除要确认；添加要先再输一次密码）、
   登录通知（普通的一项设置，走设置的保存，样子同别的输入框）、退出登录（直接退出，回到登录页，不要确认框）。
   数据在 model/account.ts（通行密钥）、model/settings.ts（登录通知）；字照 .grill/phase-9/final.md；样式在 styles/settings.css（.ac-）。 */

/* ---------- 修改密码 ---------- */

type Field = 'current' | 'next' | 'again';

function PasswordSection() {
  const down = useLinkPhase() === 'down';
  const [text, setText] = useState({ current: '', next: '', again: '' });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<{ field: Field; text: string } | null>(null);
  const [done, setDone] = useState(false);
  const currentRef = useRef<HTMLInputElement>(null);
  const edit = (field: Field) => (v: string) => {
    setText((t) => ({ ...t, [field]: v }));
    setProblem(null);
    setDone(false);
  };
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
      setText({ current: '', next: '', again: '' });
      setDone(true);
      return;
    }
    // 当前密码错：清空这一框、焦点回到框里（接口回的，也进限速）
    setProblem({ field: 'current', text: out.text });
    if (out.wrong) {
      setText((t) => ({ ...t, current: '' }));
      currentRef.current?.focus();
    }
  };
  const row = (field: Field, label: string, auto: string, ref?: typeof currentRef) => (
    <RowShell
      dataKey={'pw-' + field}
      label={label}
      error={problem?.field === field ? problem.text : undefined}
    >
      <PasswordInput
        ref={ref}
        name={auto}
        autoComplete={auto}
        aria-label={label}
        value={text[field]}
        readOnly={busy}
        disabled={down}
        invalid={problem?.field === field}
        onValueChange={edit(field)}
      />
    </RowShell>
  );
  return (
    <SecBlock title="修改密码">
      <form onSubmit={(e) => void submit(e)} noValidate>
        <div className="set-rows">
          {row('current', '当前密码', 'current-password', currentRef)}
          {row('next', '新密码', 'new-password')}
          {row('again', '确认新密码', 'new-password')}
        </div>
        <div className="set-actions">
          <span className="set-probe-note" role="status">
            {done && (
              <>
                <Dot tone="ok" /> 密码已修改，其他设备已退出登录
              </>
            )}
          </span>
          <Button
            type="submit"
            variant="primary"
            aria-disabled={busy || down || !filled || undefined}
          >
            {busy && <Spinner />}修改密码
          </Button>
        </div>
      </form>
    </SecBlock>
  );
}

/* ---------- 通行密钥 ---------- */

/** 这一把的保存状态：保存中、刚改好名（几秒内能撤销） */
function KeyState({ id }: { id: string }) {
  const a = useAccount();
  if (a.busy[id]) {
    return (
      <span className="st-state" role="status">
        <Spinner tone="dim" /> 保存中
      </span>
    );
  }
  if (a.flash[id]) {
    return (
      <span className="st-state" data-tone="ok" role="status">
        <IconCheck /> 已保存
        <Button variant="ghost" size="xs" onClick={() => void undoRename(id)}>
          撤销
        </Button>
      </span>
    );
  }
  return null;
}

function KeyRow({ k, onDelete }: { k: Passkey; onDelete: (k: Passkey) => void }) {
  const a = useAccount();
  const down = useLinkPhase() === 'down';
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const busy = !!a.busy[k.id];
  const error = a.errors[k.id];
  // 回车或失焦保存，Esc 取消；保存时先变回文字（保存中的转圈在行尾）
  const done = useRef(false);
  const renameBtn = useRef<HTMLButtonElement>(null);
  // 键盘（回车、Esc）结束编辑时，焦点回到这一行的「重命名」；失焦保存时焦点已经在别处，不抢
  const back = () => requestAnimationFrame(() => renameBtn.current?.focus());
  const save = (viaKey = false) => {
    if (done.current) return;
    done.current = true;
    setEditing(false);
    void renamePasskey(k.id, draft);
    if (viaKey) back();
  };
  const cancel = () => {
    done.current = true;
    setEditing(false);
    back();
  };
  return (
    <div className="ac-key" role="listitem" data-key={k.id}>
      <div className="ac-key-main">
        {editing ? (
          <Input
            size="md"
            autoFocus
            aria-label="名称"
            value={draft}
            spellCheck={false}
            onFocus={(e) => e.currentTarget.select()}
            onValueChange={setDraft}
            onBlur={() => save()}
            onKeyDown={(e) => {
              if (e.key === 'Enter') save(true);
              else if (e.key === 'Escape') {
                e.stopPropagation();
                cancel();
              }
            }}
          />
        ) : (
          <span className="ac-key-name">{k.name}</span>
        )}
        <span className="ac-key-meta">{passkeyMeta(k)}</span>
      </div>
      <div className="ac-key-side">
        <KeyState id={k.id} />
        <Button
          ref={renameBtn}
          variant="ghost"
          size="sm"
          disabled={down}
          aria-disabled={busy || editing || undefined}
          onClick={() => {
            done.current = false;
            setDraft(k.name);
            setEditing(true);
          }}
        >
          重命名
        </Button>
        <Button
          variant="ghost"
          size="sm"
          disabled={down}
          aria-disabled={busy || undefined}
          onClick={() => onDelete(k)}
        >
          删除
        </Button>
      </div>
      {error && <ErrLine>{error}</ErrLine>}
    </div>
  );
}

/** 添加之前先再输一次当前密码：密码对了才去走浏览器的通行密钥流程（偷到一台登录着的浏览器的人，不该能加自己的通行密钥） */
function PasswordDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLInputElement>(null);
  const def = getDef('settings');
  useEffect(() => {
    if (open) {
      setPassword('');
      setError(null);
    }
  }, [open]);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || !password) return;
    setBusy(true);
    setError(null);
    const text = await addPasskey(password, () => onOpenChange(false));
    setBusy(false);
    if (text) {
      setError(text);
      setPassword('');
      ref.current?.focus();
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="sm" hue={def ? hueOf(def) : undefined}>
        <DialogTitle>请输入当前密码</DialogTitle>
        <form className="ac-dialog-form" onSubmit={(e) => void submit(e)} noValidate>
          <PasswordInput
            ref={ref}
            autoFocus
            name="current-password"
            autoComplete="current-password"
            aria-label="当前密码"
            value={password}
            readOnly={busy}
            invalid={!!error}
            onValueChange={(v) => {
              setPassword(v);
              setError(null);
            }}
          />
          {error && <ErrLine>{error}</ErrLine>}
          <DialogFooter>
            <DialogClose render={<Button />}>取消</DialogClose>
            <Button type="submit" variant="primary" aria-disabled={busy || undefined}>
              {busy && <Spinner />}继续
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function PasskeySection() {
  const a = useAccount();
  const down = useLinkPhase() === 'down';
  const [asking, setAsking] = useState(false);
  const [deleting, setDeleting] = useState<Passkey | null>(null);
  // 确认框收起时名字还要留着：关的动画期间文字不变
  const shown = useRef<Passkey | null>(null);
  if (deleting) shown.current = deleting;
  const def = getDef('settings');
  return (
    <SecBlock
      title="通行密钥"
      // 经 127.0.0.1 打开时不能用通行密钥（IP 不能当它绑的域名）：钮变淡，小节标题旁写明原因（核心服务接口回的那句）
      note={a.available ? undefined : '此地址不可使用通行密钥'}
      aside={
        <Button
          size="sm"
          disabled={down || !a.available}
          aria-disabled={a.adding || undefined}
          onClick={() => setAsking(true)}
        >
          {a.adding && <Spinner tone="state" />}添加通行密钥
        </Button>
      }
    >
      {a.load === 'ready' && a.keys.length > 0 && (
        <div className="st-card" role="list" aria-label="通行密钥">
          {a.keys.map((k) => (
            <KeyRow key={k.id} k={k} onDelete={setDeleting} />
          ))}
        </div>
      )}
      {a.load === 'ready' && a.keys.length === 0 && (
        <div className="st-card">
          <p className="st-none">尚未添加通行密钥</p>
        </div>
      )}
      {a.load === 'error' && (
        <div className="set-footerr">
          <ErrLine>{HINT_TEXT.down}</ErrLine>
        </div>
      )}
      {a.addError && (
        <div className="set-footerr">
          <ErrLine>{a.addError}</ErrLine>
        </div>
      )}
      <PasswordDialog open={asking} onOpenChange={setAsking} />
      <ConfirmDialog
        hue={def ? hueOf(def) : undefined}
        open={!!deleting}
        onOpenChange={(o) => {
          if (!o) setDeleting(null);
        }}
        title={`删除通行密钥「${shown.current?.name ?? ''}」？`}
        description="删除后无法再使用它登录。"
        confirmLabel="删除"
        tone="danger"
        onConfirm={() => {
          if (deleting) void deletePasskey(deleting.id);
        }}
      />
    </SecBlock>
  );
}

/* ---------- 登录通知、退出登录 ---------- */

/** 登录通知：这一组里唯一一项普通的设置（字段在 schema.ts 的 account 组里），行和保存同别的输入框 */
function NotifySection() {
  const sec = groupOf('account').sections[0];
  return (
    <SecBlock title={sec.title}>
      <div className="set-rows">
        {sec.fields.map((f) => (
          <SettingRow key={f.name} f={f} />
        ))}
      </div>
    </SecBlock>
  );
}

/** 退出登录：只退当前这一台，直接退出，不要确认框；退出完面板收回全屏、换成登录页 */
function LogoutSection() {
  const [busy, setBusy] = useState(false);
  const down = useLinkPhase() === 'down';
  return (
    <div className="ac-logout">
      <Button
        disabled={down}
        aria-disabled={busy || undefined}
        onClick={() => {
          if (busy) return;
          setBusy(true);
          logout().catch(() => {
            setBusy(false);
            toast('无法连接核心服务');
          });
        }}
      >
        {busy && <Spinner tone="dim" />}退出登录
      </Button>
    </div>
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
