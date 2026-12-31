import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Button, Spinner } from '@luoli/ui/controls';
import { Input, PasswordInput } from '@luoli/ui/forms';
import { IconPlus } from '@luoli/ui/icons';
import {
  ConfirmDialog,
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogTitle,
  toast,
} from '@luoli/ui/overlay';
import {
  account,
  addPasskey,
  deletePasskey,
  renamePasskey,
  undoRename,
  useAccount,
} from '../../model/account';
import type { Passkey } from '../../model/auth-api';
import { HINT_TEXT, passkeyMeta } from '../../model/auth-rules';
import { useLinkPhase } from '../../model/link';
import { passFocus } from './focus';
import { IconKey } from './icons';
import { ActionRow, ErrText, Row, SecBlock, StatusSlot, useLate } from './parts';

/* 「账号」里的通行密钥：改名原地变输入框；删除要确认；添加要先再输一次密码。数据在 model/account.ts */

/** 这一把的保存状态：保存中、刚改好名（几秒内能撤销） */
function KeyState({ id }: { id: string }) {
  const a = useAccount();
  const saving = useLate(!!a.busy[id]);
  return (
    <StatusSlot
      status={
        saving
          ? { kind: 'saving' }
          : a.flash[id] && !a.busy[id]
            ? { kind: 'saved', onUndo: () => void undoRename(id) }
            : null
      }
    />
  );
}

function Rename({ k, onEnd }: { k: Passkey; onEnd: (byKey: boolean) => void }) {
  const [text, setText] = useState(k.name);
  /* 只结束一次：Esc 放弃以后框被拿掉，跟着来的失焦不能再存 */
  const over = useRef(false);
  const end = (save: boolean, byKey: boolean) => {
    if (over.current) return;
    over.current = true;
    onEnd(byKey);
    if (save) void renamePasskey(k.id, text);
  };
  return (
    <Input
      className="set-rename"
      autoFocus
      aria-label="名称"
      value={text}
      spellCheck={false}
      onFocus={(e) => e.currentTarget.select()}
      onValueChange={setText}
      onBlur={() => end(true, false)}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === 'Enter') end(true, true);
        else if (e.key === 'Escape') {
          e.stopPropagation();
          end(false, true);
        }
      }}
    />
  );
}

const DELETE = 'button[data-delete]';

function KeyRow({ k, onDelete }: { k: Passkey; onDelete: (k: Passkey, btn: HTMLElement) => void }) {
  const a = useAccount();
  const down = useLinkPhase() === 'down';
  const [editing, setEditing] = useState(false);
  const busy = !!a.busy[k.id];
  const late = useLate(busy);
  const error = a.errors[k.id];
  const rename = useRef<HTMLButtonElement>(null);
  return (
    <Row
      className="set-key"
      data-key={k.id}
      lead={<IconKey />}
      name={
        editing ? (
          <Rename
            k={k}
            onEnd={(byKey) => {
              setEditing(false);
              // 失焦结束的，焦点已经在别处，不抢
              if (byKey) requestAnimationFrame(() => rename.current?.focus());
            }}
          />
        ) : (
          k.name
        )
      }
      desc={passkeyMeta(k)}
      status={<KeyState id={k.id} />}
      error={error && <ErrText>{error}</ErrText>}
    >
      <Button
        ref={rename}
        disabled={down}
        aria-disabled={late || undefined}
        onClick={() => {
          if (!busy) setEditing(true);
        }}
      >
        重命名
      </Button>
      <Button
        data-delete=""
        disabled={down}
        aria-disabled={late || undefined}
        onClick={(e) => {
          if (!busy) onDelete(k, e.currentTarget);
        }}
      >
        删除
      </Button>
    </Row>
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
  const late = useLate(busy);
  const ref = useRef<HTMLInputElement>(null);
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
    /* 取消了也不给原因：看「正在添加」结束的那一下多没多一把，中途重取列表多出来的不算 */
    let was = account.get();
    let added = false;
    const stop = account.subscribe(() => {
      const now = account.get();
      if (was.adding && !now.adding) added = now.keys.length > was.keys.length;
      was = now;
    });
    const text = await addPasskey(password, () => onOpenChange(false));
    stop();
    setBusy(false);
    if (text) {
      setError(text);
      setPassword('');
      ref.current?.focus();
    } else if (added) toast('已添加通行密钥');
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="sm" initialFocus={ref}>
        <DialogTitle>请输入当前密码</DialogTitle>
        <form className="set-pwform" onSubmit={(e) => void submit(e)} noValidate>
          <PasswordInput
            ref={ref}
            size="lg"
            name="current-password"
            autoComplete="current-password"
            aria-label="当前密码"
            placeholder="当前密码"
            value={password}
            readOnly={busy}
            invalid={!!error}
            onValueChange={(v) => {
              setPassword(v);
              setError(null);
            }}
          />
          {error && <ErrText>{error}</ErrText>}
          <DialogFooter>
            <DialogClose render={<Button />}>取消</DialogClose>
            <Button type="submit" variant="primary" aria-disabled={late || undefined}>
              {late && <Spinner />}继续
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function PasskeySection() {
  const a = useAccount();
  const down = useLinkPhase() === 'down';
  const adding = useLate(a.adding);
  const [asking, setAsking] = useState(false);
  const [deleting, setDeleting] = useState<{ k: Passkey; btn: HTMLElement } | null>(null);
  // 确认框收起时名字还要留着：关的动画期间文字不变
  const shown = useRef('');
  if (deleting) shown.current = deleting.k.name;
  const drop = ({ k, btn }: { k: Passkey; btn: HTMLElement }) => {
    const card = btn.closest('.set-card');
    const at = [...(card?.querySelectorAll(DELETE) ?? [])].indexOf(btn);
    void deletePasskey(k.id).then((ok) => {
      if (!ok) return;
      toast(`已删除：${k.name}`);
      passFocus(btn, () => {
        const rest = card?.querySelectorAll<HTMLElement>(DELETE) ?? [];
        return rest[Math.min(at, rest.length - 1)] ?? card?.querySelector<HTMLElement>('.set-act');
      });
    });
  };
  return (
    <SecBlock
      title="通行密钥"
      // 经 127.0.0.1 打开时不能用通行密钥（IP 不能当它绑的域名）
      note={a.available ? undefined : '此地址不可使用通行密钥'}
    >
      {a.load === 'ready' &&
        a.keys.map((k) => (
          <KeyRow key={k.id} k={k} onDelete={(key, btn) => setDeleting({ k: key, btn })} />
        ))}
      {a.load === 'ready' && !a.keys.length && <p className="set-quiet">尚未添加通行密钥</p>}
      {a.load === 'error' && <ErrText>{HINT_TEXT.down}</ErrText>}
      <ActionRow
        lead={<IconPlus />}
        tone="accent"
        disabled={down || !a.available}
        onClick={() => {
          if (!a.adding) setAsking(true);
        }}
      >
        添加通行密钥
        {adding && <Spinner tone="accent" />}
      </ActionRow>
      {a.addError && <ErrText>{a.addError}</ErrText>}
      <PasswordDialog open={asking} onOpenChange={setAsking} />
      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(o) => {
          if (!o) setDeleting(null);
        }}
        title={`删除通行密钥「${shown.current}」？`}
        description="删除后无法再使用它登录。"
        confirmLabel="删除"
        tone="danger"
        onConfirm={() => {
          if (deleting) drop(deleting);
        }}
      />
    </SecBlock>
  );
}
