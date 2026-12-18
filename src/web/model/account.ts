import { createStore, useStore } from '@luoli/ui/store';
import { AuthError, authApi } from './auth-api';
import type { Passkey } from './auth-api';
import { HINT_TEXT, accountErrorText, addPasskeyErrorText, renamedTo } from './auth-rules';
import { loginMaybeLost } from './guard';

/* 设置里「账号」一组的数据：通行密钥的列表、每一把的保存状态。改密码的三个框是表单，状态留在界面里（离开这一组就没了，密码不该留着）。
   登录通知是普通的设置项，走 model/settings.ts。
   通行密钥的改名照设置里别的输入框保存的样子：保存中，存好后几秒内「已保存 · 撤销」；没存进去时名字留着旧的、写原因。 */

interface AccountState {
  /** 读的状态；读取的失败写在列表的位置上 */
  load: 'loading' | 'ready' | 'error';
  keys: Passkey[];
  /** 这个地址能用通行密钥（经 127.0.0.1 打开时不能：「添加通行密钥」变淡，写明原因）；读到之前当作能 */
  available: boolean;
  /** 正在存的（改名、删除）：id → true */
  busy: Record<string, true>;
  /** 刚改好名的：几秒内能撤销。n 区分这一次和下一次，undo 是原来的名字 */
  flash: Record<string, { n: number; undo: string }>;
  /** 正在走浏览器那一步的添加（密码已验过） */
  adding: boolean;
  /** 添加没成功时列表下面的红字 */
  addError: string | null;
  /** 改名、删除没存进去的原因：id → 字 */
  errors: Record<string, string>;
}

export const account = createStore<AccountState>({
  load: 'loading',
  keys: [],
  available: true,
  busy: {},
  flash: {},
  adding: false,
  addError: null,
  errors: {},
});
export const useAccount = () => useStore(account, (s) => s);

/** 「已保存 · 撤销」留多久（毫秒），同设置里的 */
export const RENAME_FLASH_MS = 6000;

const without = <T>(o: Record<string, T>, key: string): Record<string, T> =>
  Object.fromEntries(Object.entries(o).filter(([k]) => k !== key));
/** 改名、删除没成时写的字（连不上核心服务） */
const UNREACHABLE = HINT_TEXT.down;
const codeOf = (e: unknown) => (e instanceof AuthError ? e.code : 'unreachable');
/** 改名、删除没存进去时写的字：核心服务拒绝的写它的原话（名称不合规、这一把已经不在了），别的写连不上核心服务 */
const failText = (e: unknown) =>
  e instanceof AuthError && e.code === 'rejected' && e.reason ? e.reason : UNREACHABLE;
const sorted = (keys: Passkey[]) => [...keys].sort((a, b) => a.createdAt - b.createdAt);

/**
 * 改密码：成功后别的设备都退出登录（核心服务做的）。没成时给红字；wrong 是当前密码错（界面清空这一框、焦点回到框里）。
 * 新密码够不够长、两次写得一样不一样是界面自己先查的，不会走到这里
 */
export async function changePassword(
  current: string,
  next: string,
): Promise<{ ok: true } | { ok: false; text: string; wrong: boolean }> {
  try {
    await authApi().changePassword(current, next);
    return { ok: true };
  } catch (e) {
    const code = codeOf(e);
    return {
      ok: false,
      text: accountErrorText(code) ?? failText(e),
      wrong: code === 'wrong-password',
    };
  }
}

let loadGen = 0;
/** 读一次列表（打开「账号」时），同时问一下这个地址能不能用通行密钥；读过的再读失败就照旧 */
export async function loadPasskeys(): Promise<void> {
  const gen = ++loadGen;
  if (account.get().load !== 'ready') account.set({ load: 'loading' });
  try {
    const [keys, st] = await Promise.all([
      authApi().passkeys(),
      // 问不到能不能用不影响列表：按能用算，真不能用时添加那一步核心服务会拒
      authApi()
        .status()
        .catch(() => null),
    ]);
    if (gen !== loadGen) return;
    account.set({
      load: 'ready',
      keys: sorted(keys),
      ...(st ? { available: st.passkeyAvailable } : {}),
    });
  } catch {
    if (gen !== loadGen) return;
    if (account.get().load !== 'ready') account.set({ load: 'error' });
  }
}

/**
 * 添加：先验密码（弹窗里的那一次），成功后调 onPasswordOk 收弹窗，再走浏览器的通行密钥流程。
 * 返回弹窗里该写的字（密码这一步没过：当前密码错、被锁、暂停、连不上），没有就是 null；浏览器这一步的结果写在列表下面（addError）
 */
export async function addPasskey(
  password: string,
  onPasswordOk: () => void,
): Promise<string | null> {
  if (account.get().adding) return null;
  let verified = false;
  try {
    const pk = await authApi().addPasskey(password, () => {
      verified = true;
      account.set({ adding: true, addError: null });
      onPasswordOk();
    });
    account.set((s) => ({ adding: false, keys: sorted([...s.keys, pk]) }));
  } catch (e) {
    const code = codeOf(e);
    if (!verified) return accountErrorText(code) ?? failText(e);
    account.set({
      adding: false,
      addError: addPasskeyErrorText(code, e instanceof AuthError ? e.reason : undefined),
    });
  }
  return null;
}

let flashSeq = 0;

/** 改名：存好返回 true；没存进去时原因记在这一把上、返回 false。名字没变（空的、和原来一样）什么都不做 */
export async function renamePasskey(id: string, input: string): Promise<boolean> {
  const old = account.get().keys.find((k) => k.id === id);
  if (!old || account.get().busy[id]) return false;
  const name = renamedTo(old.name, input);
  if (name === null) return false;
  return send(id, name, old.name);
}

/** 撤销刚改的名 */
export async function undoRename(id: string): Promise<void> {
  const flash = account.get().flash[id];
  if (!flash || account.get().busy[id]) return;
  await send(id, flash.undo, '', true);
}

async function send(id: string, name: string, undoTo: string, quiet = false): Promise<boolean> {
  account.set((s) => ({
    busy: { ...s.busy, [id]: true },
    flash: without(s.flash, id),
    errors: without(s.errors, id),
  }));
  let saved: Passkey | undefined;
  let failed = false;
  let reason = UNREACHABLE;
  try {
    saved = await authApi().renamePasskey(id, name);
  } catch (e) {
    failed = true;
    reason = failText(e);
  }
  let n = 0;
  account.set((s) => ({
    busy: without(s.busy, id),
    ...(failed || !saved
      ? { errors: { ...s.errors, [id]: reason } }
      : {
          keys: s.keys.map((k) => (k.id === id ? saved! : k)),
          flash: quiet ? s.flash : { ...s.flash, [id]: { n: (n = ++flashSeq), undo: undoTo } },
        }),
  }));
  if (n) {
    setTimeout(() => {
      if (account.get().flash[id]?.n === n) account.set((s) => ({ flash: without(s.flash, id) }));
    }, RENAME_FLASH_MS);
  }
  return !failed;
}

/** 删除：成功返回 true；没成功时原因留在这一把上 */
export async function deletePasskey(id: string): Promise<boolean> {
  if (account.get().busy[id]) return false;
  account.set((s) => ({ busy: { ...s.busy, [id]: true }, errors: without(s.errors, id) }));
  try {
    await authApi().deletePasskey(id);
  } catch (e) {
    account.set((s) => ({
      busy: without(s.busy, id),
      errors: { ...s.errors, [id]: failText(e) },
    }));
    return false;
  }
  account.set((s) => ({
    busy: without(s.busy, id),
    flash: without(s.flash, id),
    keys: s.keys.filter((k) => k.id !== id),
  }));
  // 删的若正是这一次登录用的那一把，核心服务连这个登录一起撤了：马上查一次，不等实时事件断开
  loginMaybeLost();
  return true;
}
