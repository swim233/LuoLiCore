import { Seg } from '@luoli/ui/controls';
import { useStore } from '@luoli/ui/store';
import { loadPasskeys } from '../model/account';
import { auth, setLoginView, useAuth } from '../model/auth';
import { enterPanel, leave } from '../model/session';
import { settings, useSettings } from '../model/settings';
import { viewGroup } from '../model/settings-nav';
import { TIMEZONE } from '../model/settings-rules';
import { openFull } from '../state/actions';
import { desk } from '../state/desk';
import { devUi, useDevUi } from './demo-state';
import { resetKeys } from './mock-auth';
import { mockServer } from './mock-server';

/* 演示控制里「登录与账号」一节（第 9 阶段第 7 步，给用户看样子用，定了以后随接真接口一起拆）：
   登录页和面板之间切换、登录页的两种样子和各个状态；点「登录」「使用通行密钥登录」会得到什么结果；「账号」一组里通行密钥有几把、改密码和添加通行密钥的结果；时区一项的三种样子。 */

/** 登录页能摆出来的状态（直接摆，不用先去触发它） */
const VIEWS: ReadonlyArray<readonly [string, string, string?]> = [
  ['normal', '平常'],
  ['busy', '请求中', '点了「登录」：钮转圈、不能重复点'],
  ['busykey', '通行密钥请求中', '点了「使用通行密钥登录」：钮转圈、不能重复点'],
  ['wrong', '密码错误', '清空密码框、焦点回到框里（真点登录、结果选「密码错误」才有）'],
  ['locked', '尝试次数过多'],
  ['paused', '密码登录已暂停', '密码那一半变淡、不能用，通行密钥照常'],
  ['passkey', '通行密钥验证失败'],
  ['unset', '尚未设置密码', '整块只剩标题和这一句，没有输入框和钮'],
  ['expired', '登录已失效', '开着的面板被撤掉登录、回到登录页，提示在登录页上'],
  ['down', '无法连接核心服务'],
];
type View = (typeof VIEWS)[number][0];

const viewOf = (v: View): Parameters<typeof setLoginView>[0] => {
  switch (v) {
    case 'busy':
      return { busy: 'password' };
    case 'busykey':
      return { busy: 'passkey' };
    case 'paused':
      return { hint: 'paused', paused: true };
    case 'unset':
      return { hint: 'unset', unset: true };
    case 'normal':
      return {};
    default:
      return { hint: v as 'wrong' | 'locked' | 'passkey' | 'expired' | 'down' };
  }
};

/** 现在登录页摆的是哪一个状态（面板开着时没有） */
function currentView(s: ReturnType<typeof auth.get>): View | null {
  if (s.phase !== 'login') return null;
  if (s.unset) return 'unset';
  if (s.busy === 'password') return 'busy';
  if (s.busy === 'passkey') return 'busykey';
  if (s.paused) return 'paused';
  return s.hint ?? 'normal';
}

function pickView(v: View) {
  const apply = () => setLoginView(viewOf(v));
  if (auth.get().phase === 'login') apply();
  else void leave(null).then(apply);
}

/** 打开设置的某个分组（面板开着时）：挑了时区、账号的开关以后顺手带过去看 */
function openSettingsAt(group: string) {
  if (auth.get().phase !== 'panel') return;
  viewGroup(group);
  if (desk.get().full?.id !== 'settings') openFull('settings');
}

/** 时区这一项现在是哪一种样子：没填写、已填写、填错了（输入框里是填错的字、下面有红字） */
function useZoneView(): 'unset' | 'set' | 'bad' {
  const s = useSettings();
  if (s.errors[TIMEZONE]) return 'bad';
  const v = s.items[TIMEZONE];
  return v && v.kind !== 'secret' && v.value ? 'set' : 'unset';
}

function pickZone(v: 'unset' | 'set' | 'bad') {
  settings.set((s) => {
    const pending = { ...s.pending };
    const errors = { ...s.errors };
    delete pending[TIMEZONE];
    delete errors[TIMEZONE];
    return { pending, errors };
  });
  if (v === 'bad') {
    settings.set((s) => ({
      pending: { ...s.pending, [TIMEZONE]: 'Mars/Phobos' },
      errors: { ...s.errors, [TIMEZONE]: { code: 'tz-bad' } },
    }));
  } else mockServer.setTimezone(v === 'set' ? 'Asia/Tokyo' : '');
  openSettingsAt('general');
}

export function LoginLab() {
  const phase = useAuth((s) => s.phase);
  const view = useStore(auth, currentView);
  const loginResult = useDevUi((s) => s.loginResult);
  const passkeyResult = useDevUi((s) => s.passkeyResult);
  const keyCount = useDevUi((s) => s.keyCount);
  const passkeyAvailable = useDevUi((s) => s.passkeyAvailable);
  const pwResult = useDevUi((s) => s.pwResult);
  const keyAddResult = useDevUi((s) => s.keyAddResult);
  const zone = useZoneView();
  return (
    <section>
      <h4>登录与账号</h4>
      <div className="demo-row">
        <span>显示</span>
        <Seg
          id="demo-login-phase"
          value={phase}
          items={[
            ['login', '登录页', '退出登录，面板整个换成登录页（全屏开着时先收回去）'],
            ['panel', '面板', '回到面板（登录页淡出）'],
          ]}
          onPick={(v) => (v === 'login' ? void leave(null) : enterPanel())}
        />
      </div>
      <div className="demo-row is-stack" style={{ marginTop: 6 }}>
        <span>登录页的状态</span>
        <div className="demo-grid" id="demo-login-view" style={{ width: '100%' }}>
          {VIEWS.map(([key, text, title]) => (
            <button
              key={key}
              className="dbtn"
              type="button"
              data-v={key}
              title={title}
              aria-pressed={view === key}
              onClick={() => pickView(key)}
            >
              {text}
            </button>
          ))}
        </div>
      </div>
      <div className="demo-row is-stack" style={{ marginTop: 6 }}>
        <span>点「登录」（任意密码）</span>
        <Seg
          id="demo-login-result"
          value={loginResult}
          items={[
            ['ok', '成功'],
            ['wrong', '密码错误'],
            ['locked', '次数过多'],
            ['paused', '已暂停'],
            ['down', '连不上'],
          ]}
          onPick={(v) => devUi.set({ loginResult: v })}
        />
      </div>
      <div className="demo-row is-stack" style={{ marginTop: 6 }}>
        <span>点「使用通行密钥登录」</span>
        <Seg
          id="demo-passkey-result"
          value={passkeyResult}
          items={[
            ['ok', '成功'],
            ['fail', '验证失败'],
            ['cancel', '用户取消', '用户自己取消了浏览器的弹窗：不提示'],
            ['down', '连不上'],
          ]}
          onPick={(v) => devUi.set({ passkeyResult: v })}
        />
      </div>
      <div className="demo-row" style={{ marginTop: 6 }}>
        <span>通行密钥有几把</span>
        <Seg
          id="demo-key-count"
          value={String(keyCount)}
          items={[
            ['0', '0'],
            ['1', '1'],
            ['3', '3'],
          ]}
          onPick={(v) => {
            const n = Number(v) as 0 | 1 | 3;
            devUi.set({ keyCount: n });
            resetKeys(n);
            void loadPasskeys();
            openSettingsAt('account');
          }}
        />
      </div>
      <div className="demo-row" style={{ marginTop: 6 }}>
        <span>这个地址能用通行密钥</span>
        <Seg
          id="demo-passkey-available"
          value={passkeyAvailable ? 'yes' : 'no'}
          items={[
            ['yes', '能', '经域名或 localhost 打开'],
            [
              'no',
              '不能',
              '经 127.0.0.1 打开：登录页不出「使用通行密钥登录」，账号里「添加通行密钥」变淡并写明原因',
            ],
          ]}
          onPick={(v) => {
            const ok = v === 'yes';
            devUi.set({ passkeyAvailable: ok });
            if (auth.get().phase === 'login') auth.set({ passkey: ok && keyCount > 0 });
            void loadPasskeys();
          }}
        />
      </div>
      <div className="demo-row is-stack" style={{ marginTop: 6 }}>
        <span>改密码的结果</span>
        <Seg
          id="demo-pw-result"
          value={pwResult}
          items={[
            ['ok', '成功'],
            ['wrong', '当前密码错'],
            ['down', '连不上'],
          ]}
          onPick={(v) => devUi.set({ pwResult: v })}
        />
      </div>
      <div className="demo-row is-stack" style={{ marginTop: 6 }}>
        <span>添加通行密钥的结果</span>
        <Seg
          id="demo-key-add-result"
          value={keyAddResult}
          items={[
            ['ok', '成功'],
            ['wrong', '当前密码错', '小对话框里：密码错，对话框不关'],
            ['exists', '这台设备已有', '密码对了、浏览器说这台设备上已经有了'],
            ['fail', '失败', '密码对了、浏览器那一步失败：列表下面写「通行密钥添加失败：{原因}」'],
            ['cancel', '用户取消', '密码对了、用户自己取消了浏览器的弹窗：不提示'],
          ]}
          onPick={(v) => devUi.set({ keyAddResult: v })}
        />
      </div>
      <div className="demo-row" style={{ marginTop: 6 }}>
        <span>时区</span>
        <Seg
          id="demo-zone"
          value={zone}
          items={[
            ['unset', '未填写', '输入框空着，占位写「系统时区 Asia/Singapore」'],
            ['set', '已填写', 'Asia/Tokyo'],
            ['bad', '填错', '输入框里是 Mars/Phobos，下面写「时区无效」'],
          ]}
          onPick={pickZone}
        />
      </div>
      <div className="demo-grid" style={{ marginTop: 8 }}>
        <button
          className="dbtn is-wide"
          type="button"
          onClick={() => void leave('expired')}
          title="模拟别处改了密码：开着的面板被撤掉登录，回到登录页，提示「登录已失效，请重新登录」"
        >
          登录被撤掉（别处改了密码）
        </button>
      </div>
    </section>
  );
}
