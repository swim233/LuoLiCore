import { Seg } from '@luoli/ui/controls';
import { useStore } from '@luoli/ui/store';
import { auth, setLoginView, useAuth } from '../model/auth';
import { enterPanel, leave } from '../model/session';

/* 演示控制里「登录」一节：登录页和面板之间切换、登录页的各个状态 */

/** 登录页能摆出来的状态（直接摆，不用先去触发它） */
const VIEWS: ReadonlyArray<readonly [string, string, string?]> = [
  ['normal', '平常'],
  ['busy', '请求中', '点了「登录」：钮转圈、不能重复点'],
  ['busykey', '通行密钥请求中', '点了「使用通行密钥登录」：钮转圈、不能重复点'],
  ['wrong', '密码错误'],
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

export function LoginLab() {
  const phase = useAuth((s) => s.phase);
  const view = useStore(auth, currentView);
  return (
    <section>
      <h4>登录</h4>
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
    </section>
  );
}
