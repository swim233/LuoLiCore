import { useLayoutEffect, useRef } from 'react';
import { Seg } from '@luoli/ui/controls';
import { Star4 } from '@luoli/ui/icons';
import { motionOn, useMotionOn } from '@luoli/ui/motion';
import { EASE_OUT_CSS } from '@luoli/ui/easing';
import { chooseMotion, usePrefs } from '../lib/prefs';
import { refreshHistoryStatus } from '../model/history';
import { useLinkPhase } from '../model/link';
import { reloadMemories } from '../model/memory';
import { resetProfileCache } from '../model/profile';
import { resetDetails, viewerPrefs } from '../model/viewer';
import { useBusRev } from '../model/rev';
import { useStore } from '@luoli/ui/store';
import { prompts } from '../model/prompts';
import { settings } from '../model/settings';
import { getSource } from '../model/source';
import { setFps } from '../state/appearance';
import { BadgeLab } from './BadgeLab';
import { CrashLab } from './crash';
import { LoginLab } from './DemoLogin';
import { mockStatus } from './mock-live';
import { addMockErrors } from './mock-logs';
import { mockServer } from './mock-server';
import { ACTIONS, setConnection, setData, setTelegram, setTodayPreset } from './demo';
import type { Connection } from './demo';
import { devUi, toggleDemo, useDevUi } from './demo-state';
import type { Dataset } from './demo-state';
import type { TodayPreset } from './today-preset';

/** 「浏览器渲染」开关下面那一行状态可能是的几句（ADR-0025）：[整句字，悬停说明]；空字符串是没有状态（钩子没报、出错） */
const RENDER_STATUSES: ReadonlyArray<readonly [string, string?]> = [
  ['obscura 0.2.8', '能用：显示取到的版本号'],
  ['未找到 obscura'],
  ['未找到 bwrap'],
  ['未找到 slirp4netns'],
  ['无法在 bwrap 中运行 obscura'],
  ['无法用 slirp4netns 为沙箱联网'],
  ['', '插件没报状态：开关下面没有这一行'],
];

/* 右下角一个可以收起的小面板，用模拟事件检验自适应和动画。「外观」一节的几项和设置部件里的「外观」组是同一份状态。点演示控制不抢焦点（pointerdown 里 preventDefault）：
   比如在对话里打字时点「洛璃被触发」，焦点仍留在输入框里，模拟的就是「正在打字时有人叫洛璃」 */
export function DemoPanel() {
  const open = useDevUi((s) => s.open);
  const dataset = useDevUi((s) => s.dataset);
  const today = useDevUi((s) => s.today);
  const settingsSave = useDevUi((s) => s.settingsSave);
  const settingsRead = useDevUi((s) => s.settingsRead);
  const settingsProbe = useDevUi((s) => s.settingsProbe);
  const memoryRead = useDevUi((s) => s.memoryRead);
  const memoryMerge = useDevUi((s) => s.memoryMerge);
  const service = useDevUi((s) => s.service);
  const exaKey = useDevUi((s) => s.exaKey);
  const credProbe = useDevUi((s) => s.credProbe);
  const historyState = useDevUi((s) => s.historyState);
  const historyProbe = useDevUi((s) => s.historyProbe);
  const usage = useDevUi((s) => s.usage);
  const renderStatus = useDevUi((s) => s.renderStatus);
  const scene = useDevUi((s) => s.scene);
  const phase = useLinkPhase();
  const serverUp = useDevUi((s) => s.serverUp);
  const neverLoaded = useDevUi((s) => s.neverLoaded);
  const cancelFail = useDevUi((s) => s.cancelFail);
  const viewerDesc = useDevUi((s) => s.viewerDesc);
  const profileApi = useDevUi((s) => s.profileApi);
  const viewerCopy = useStore(viewerPrefs, (v) => v.copyImage);
  const p = usePrefs((x) => x);
  const motion = useMotionOn();
  useBusRev(['bot:online', 'bot:offline', 'status', 'data:reset', 'tasks:update']);
  const ref = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  /* 展开：240 ms，从下面 10px、缩放 .98、透明度 0 */
  useLayoutEffect(() => {
    if (open && motionOn() && panelRef.current)
      panelRef.current.animate(
        [
          { opacity: 0, transform: 'translateY(10px) scale(.98)' },
          { opacity: 1, transform: 'none' },
        ],
        { duration: 240, easing: EASE_OUT_CSS },
      );
  }, [open]);
  const act = (e: React.MouseEvent) => {
    const b = (e.target as Element).closest('[data-act]') as HTMLElement | null;
    if (b && ACTIONS[b.dataset.act!]) ACTIONS[b.dataset.act!]();
  };
  return (
    <div
      className="demo"
      id="demo"
      data-dev=""
      data-keep-popover=""
      ref={ref}
      onPointerDown={(e) => {
        if ((e.target as Element).closest('button')) e.preventDefault();
      }}
    >
      {open && (
        <div className="demo-panel" id="demo-panel" ref={panelRef} onClick={act}>
          <CrashLab />
          <section>
            <h4>群聊事件</h4>
            <div className="demo-grid">
              <button className="dbtn" type="button" data-act="plain" title="不触发洛璃">
                普通消息（不触发）
              </button>
              <button
                className="dbtn"
                type="button"
                data-act="trigger"
                title="读书会：等待合并 → 思考 → 逐字回复"
              >
                洛璃被触发
              </button>
              <button
                className="dbtn"
                type="button"
                data-act="trigger-hold"
                title="读书会：等待合并停 20 秒，「此刻」里「等待合并」的小圆点一直在"
              >
                触发并停在等待合并
              </button>
              <button className="dbtn" type="button" data-act="tool" title="工具结果带一张图">
                调用工具（带图）
              </button>
              <button
                className="dbtn"
                type="button"
                data-act="forward"
                title="「转发与回复」群：转发的、回复的消息把洛璃叫来，「此刻」里看名字后面的标记"
              >
                转发与回复
              </button>
              <button
                className="dbtn"
                type="button"
                data-act="files"
                title="「发送文件（群）」群：洛璃调发送文件的工具，「此刻」里先调用中、再完成；会话里是「未保存」的卡片"
              >
                发送文件
              </button>
              <button className="dbtn" type="button" data-act="error" title="周末打球">
                回复出错
              </button>
              <button className="dbtn" type="button" data-act="retry" title="失败一次后成功">
                重试一次后成功
              </button>
              <button className="dbtn" type="button" data-act="two">
                两个群同时在回复
              </button>
              <button className="dbtn" type="button" data-act="online" id="demo-online">
                {mockStatus.connected ? '连不上 Telegram' : '连上 Telegram'}
              </button>
              <button
                className="dbtn"
                type="button"
                data-act="tg"
                id="demo-tg"
                title="没设 token：徽记显示空闲"
              >
                {mockStatus.enabled ? 'Telegram 未启动' : '启动 Telegram'}
              </button>
              <button
                className="dbtn is-wide"
                type="button"
                data-act="reconnect"
                id="demo-reconnect"
                title="断开 3 秒，服务照常推进，重连后按现场重建「此刻」"
              >
                断线重连（按现场重建）
              </button>
              <button
                className="dbtn is-wide"
                type="button"
                data-act="now-long"
                title="星空观测站：长思考 → 检索历史消息和抓取网页同时调 → 短思考 → 一次出错的调用 → 回复；看「此刻」里展开的内容"
              >
                长思考和多个工具
              </button>
              <button
                className="dbtn"
                type="button"
                data-act="now-long-80"
                title="同一个剧本，第一段思考约 1500 字、每秒约 80 字"
              >
                长思考（中速）
              </button>
              <button
                className="dbtn"
                type="button"
                data-act="now-long-200"
                title="同一个剧本，第一段思考约 1500 字、每秒约 200 字"
              >
                长思考（快速）
              </button>
            </div>
          </section>
          <section>
            <h4>任务</h4>
            <div className="demo-grid">
              <button
                className="dbtn"
                type="button"
                data-act="task-new"
                title="模拟 SSE 的 task 事件"
              >
                新建任务
              </button>
              <button
                className="dbtn"
                type="button"
                data-act="task-due"
                title="读书会：事件 → 等待合并 → 带任务的回复"
              >
                任务触发（群）
              </button>
              <button
                className="dbtn"
                type="button"
                data-act="task-due-web"
                title="网页会话：没有请求接流，对话里写「正在回复」"
              >
                任务触发（网页）
              </button>
              <button
                className="dbtn"
                type="button"
                data-act="task-due-busy"
                title="先触发一次回复，回复中任务再触发"
              >
                回复中触发
              </button>
              <button
                className="dbtn"
                type="button"
                data-act="task-due-two"
                title="星空观测站：两个任务一起"
              >
                同时触发两个
              </button>
              <button
                className="dbtn"
                type="button"
                data-act="task-missed"
                title="只写事件，不回复"
              >
                任务超时
              </button>
              <button
                className="dbtn"
                type="button"
                data-act="monitor-due"
                title="读书会：监听到新的预警 → 等待合并 → 带任务的回复，「此刻」里标出「监听触发」"
              >
                监听触发（群）
              </button>
              <button
                className="dbtn"
                type="button"
                data-act="decide-silent"
                title="读书会：自行决定的监听任务触发，洛璃判断不值得说、只回标记 →「此刻」里写「未回复」，徽记不闪，会话里没有新消息"
              >
                自行决定（不回复）
              </button>
              <button
                className="dbtn"
                type="button"
                data-act="decide-reply"
                title="读书会：自行决定的监听任务触发，洛璃判断值得说，照常回复"
              >
                自行决定（回复）
              </button>
              <button
                className="dbtn"
                type="button"
                data-act="monitor-failed"
                title="读书会：监听满 6 小时仍执行失败，会话里说一次，「此刻」里标出「监听失败」"
              >
                监听失败（群）
              </button>
              <button
                className="dbtn is-wide"
                type="button"
                data-act="task-fail"
                id="demo-task-fail"
                title="取任务失败：404（服务版本旧）→ 500 → 恢复；只有任务部件、全屏会话头部的任务数受影响"
              >
                {`取任务失败：${mockServer.tasksFail ?? '正常'}（点一下切换）`}
              </button>
              <button
                className="dbtn is-wide"
                type="button"
                data-act="cancel-fail"
                id="demo-cancel-fail"
                title="开着时，点「取消任务」报错（HTTP 500），原因写在按钮上面，6 秒后收掉；再点一下关掉"
              >
                {`取消任务失败：${cancelFail ? '开' : '关'}（点一下切换）`}
              </button>
              <button
                className="dbtn"
                type="button"
                data-act="avatar-change"
                title="读书会（会话的头像）和小明（发言人的头像）一起换成另一张：列表、时间线、今日概况里同时变"
              >
                换头像
              </button>
              <button
                className="dbtn"
                type="button"
                data-act="avatar-clear"
                title="去掉读书会和小明的头像，退回首字"
              >
                去掉头像
              </button>
              <button
                className="dbtn is-wide"
                type="button"
                data-act="avatar-broken"
                title="读书会和小明的头像地址换成取不到的：图加载失败，退回首字，不留破图"
              >
                头像地址取不到
              </button>
            </div>
          </section>
          <LoginLab />
          <section>
            <h4>设置</h4>
            <div className="demo-row">
              <span>保存的结果</span>
              <Seg
                id="demo-settings-save"
                value={settingsSave}
                items={[
                  ['ok', '成功'],
                  ['reject', '被拒', '核心服务回 400，原因是「值的类型有误」'],
                  ['fail', '失败', '核心服务没响应'],
                ]}
                onPick={(v) => devUi.set({ settingsSave: v })}
              />
            </div>
            <div className="demo-row" style={{ marginTop: 6 }}>
              <span>测试连接的结果</span>
              <Seg
                id="demo-settings-probe"
                value={settingsProbe}
                items={[
                  ['ok', '通'],
                  ['fail', '不通', '接口回了 401：「连接失败：请求失败（401）」'],
                  ['down', '没响应', '核心服务没响应'],
                ]}
                onPick={(v) => devUi.set({ settingsProbe: v })}
              />
            </div>
            <div className="demo-row" style={{ marginTop: 6 }}>
              <span>服务</span>
              <Seg
                id="demo-settings-service"
                value={service}
                items={[
                  ['installed', '已安装'],
                  ['missing', '缺变量', '服务缺环境变量没装上，另有一个没装上的假插件工具'],
                  ['none', '没有', '没有插件声明服务；一个服务都没装上，服务和监听的工具不列'],
                ]}
                onPick={(v) => {
                  mockServer.settingsMock.setService(v);
                  devUi.set({ service: v });
                  getSource().loadSettings();
                }}
              />
            </div>
            <div className="demo-row" style={{ marginTop: 6 }}>
              <span>在线搜索的 key</span>
              <Seg
                id="demo-settings-exa"
                value={exaKey}
                items={[
                  ['set', '已设置'],
                  [
                    'unset',
                    '未设置',
                    '在线搜索没装上：「在线搜索」组写「未安装」，凭据里是密码框加「保存」',
                  ],
                ]}
                onPick={(v) => {
                  devUi.set({ exaKey: v });
                  mockServer.externalExaKey(v === 'set');
                }}
              />
            </div>
            <div className="demo-row" style={{ marginTop: 6 }}>
              <span>测试凭据的结果</span>
              <Seg
                id="demo-settings-credprobe"
                value={credProbe}
                items={[
                  ['ok', '通'],
                  ['fail', '不通', '服务给的一句：「连接失败：请求失败（401）」'],
                  [
                    'reject',
                    '被拒',
                    '核心服务回 400：服务是 config（主机名的写法不对），工具是值的类型有误；原因落在对应的项下面',
                  ],
                  ['down', '没响应', '核心服务没响应'],
                ]}
                onPick={(v) => devUi.set({ credProbe: v })}
              />
            </div>
            <div className="demo-row" style={{ marginTop: 6 }}>
              <span>索引的状态</span>
              <Seg
                id="demo-settings-history"
                value={historyState}
                items={[
                  ['ready', '已就绪'],
                  [
                    'computing',
                    '正在算',
                    '已索引 9,092 条消息，正在计算片段 1,200 / 1,840；右栏开着时每 3 秒重取一次，往前走，算完变成已就绪',
                  ],
                  ['failed', '连不上', '语义检索不可用：无法连接到接口地址'],
                  ['disabled', '未启用', '语义检索未启用（地址、模型有一项是空的也是这样）'],
                  ['nodb', '库打不开', '历史消息一组写「不可用」，右栏状态一行写索引库无法打开'],
                ]}
                onPick={(v) => {
                  devUi.set({ historyState: v });
                  if (v === 'computing') mockServer.settingsMock.restartHistoryProgress();
                  getSource().loadSettings();
                  void refreshHistoryStatus();
                }}
              />
            </div>
            <div className="demo-row" style={{ marginTop: 6 }}>
              <span>向量测试连接的结果</span>
              <Seg
                id="demo-settings-historyprobe"
                value={historyProbe}
                items={[
                  ['ok', '通'],
                  ['fail', '不通', '「连接失败：无法连接到接口地址」'],
                  ['down', '没响应', '核心服务没响应'],
                ]}
                onPick={(v) => devUi.set({ historyProbe: v })}
              />
            </div>
            <div className="demo-row" style={{ marginTop: 6 }}>
              <span>用量</span>
              <Seg
                id="demo-settings-usage"
                value={usage}
                items={[
                  ['normal', '实际'],
                  ['over', '超过上限', '今天的数比上限多 1：用量条画满，数照实写'],
                  ['none', '没调用', '今天一次都没有：「今日尚未调用」'],
                  ['absent', '没给', '接口不给调用数（读调用表出错）：没有「今日调用」那一行'],
                ]}
                onPick={(v) => {
                  devUi.set({ usage: v });
                  getSource().loadSettings();
                }}
              />
            </div>
            <div className="demo-row is-stack" style={{ marginTop: 6 }}>
              <span>浏览器渲染的状态</span>
              <div className="demo-grid" id="demo-settings-render" style={{ width: '100%' }}>
                {RENDER_STATUSES.map(([text, title]) => (
                  <button
                    key={text}
                    className="dbtn"
                    type="button"
                    data-v={text}
                    title={title}
                    aria-pressed={renderStatus === text}
                    onClick={() => {
                      devUi.set({ renderStatus: text });
                      mockServer.externalStatus();
                    }}
                  >
                    {text || '没有状态'}
                  </button>
                ))}
              </div>
            </div>
            <div className="demo-row" style={{ marginTop: 6 }}>
              <span>场景</span>
              <Seg
                id="demo-settings-scene"
                value={scene}
                items={[
                  ['default', '默认'],
                  [
                    'wide',
                    '两个服务',
                    '另有「示例资讯」服务和「地图查询」插件（两个工具、两项凭据）：验面板全部照接口画',
                  ],
                ]}
                onPick={(v) => {
                  devUi.set({ scene: v });
                  getSource().loadSettings();
                }}
              />
            </div>
            <div className="demo-row" style={{ marginTop: 6 }}>
              <span>Telegram</span>
              <Seg
                id="demo-settings-telegram"
                value={!mockStatus.enabled ? 'off' : mockStatus.connected ? 'on' : 'offline'}
                items={[
                  ['on', '已连接'],
                  ['offline', '离线'],
                  ['off', '未启动', '没设 Bot token：徽记显示空闲，进行中的 Telegram 回复中止'],
                ]}
                onPick={(v) => setTelegram(v as 'on' | 'offline' | 'off')}
              />
            </div>
            <div className="demo-row" style={{ marginTop: 6 }}>
              <span>读取设置</span>
              <Seg
                id="demo-settings-read"
                value={settingsRead}
                items={[
                  ['ok', '成功'],
                  ['fail', '失败', '读取回 404（设置的分组里出「重试」，点它再取一次）'],
                ]}
                onPick={(v) => {
                  devUi.set({ settingsRead: v });
                  // 像刚打开面板那样重新读一次（已经取到过的，重连后再取失败是照旧的，看不到失败的样子）
                  settings.set({ load: 'loading', loadError: '', items: {} });
                  getSource().loadSettings();
                  prompts.set({ load: 'loading', loadError: '', items: [] });
                  getSource().loadPrompts();
                }}
              />
            </div>
            <div className="demo-row" style={{ marginTop: 6 }}>
              <span>与核心服务的连接</span>
              <Seg
                id="demo-settings-link"
                value={phase !== 'down' ? 'ok' : neverLoaded ? 'never' : serverUp ? 'back' : 'down'}
                items={[
                  ['ok', '正常'],
                  [
                    'down',
                    '中断',
                    '顶栏的状态钮写「连接中断」，各部件留着手上的内容，设置的分组顶上出提示、控件不能改；点「立即重连」还是断着',
                  ],
                  ['back', '中断（服务已恢复）', '连接断着，但点顶栏的「立即重连」能连上'],
                  [
                    'never',
                    '刚打开就连不上',
                    '从来没取到过数据：会话、今日概况、任务、设置各处写「读取失败」加「重试」；选「中断（服务已恢复）」点「立即重连」或选「正常」，数据才一次到位',
                  ],
                ]}
                onPick={(v) => setConnection(v as Connection)}
              />
            </div>
            <div className="demo-grid" style={{ marginTop: 8 }}>
              <button
                className="dbtn is-wide"
                type="button"
                data-act="settings-external"
                title="模拟别的标签页改了「最多步数」：推 settings 事件，正在输入的框不被盖掉"
              >
                另一页改了最多步数
              </button>
              <button
                className="dbtn"
                type="button"
                data-act="model-external"
                title="模拟别的标签页把「模型」改成了 demo-chat-other：存着的值跟着变，这一页的草稿不动"
              >
                另一页改了模型
              </button>
              <button
                className="dbtn"
                type="button"
                data-act="tool-external"
                title="模拟别的标签页拨了「在线搜索」的开关：推 settings 事件，带工具、服务的情况"
              >
                另一页拨了在线搜索
              </button>
              <button
                className="dbtn"
                type="button"
                data-act="cred-external"
                title="模拟别的标签页改了和风天气的「凭据 ID」：存着的值跟着变，这一页对它的草稿不动"
              >
                另一页改了凭据 ID
              </button>
              <button
                className="dbtn"
                type="button"
                data-act="param-external"
                title="模拟别的标签页把在线搜索的「结果条数」加了 1"
              >
                另一页改了结果条数
              </button>
              <button
                className="dbtn"
                type="button"
                data-act="prompt-external"
                title="模拟别的标签页保存了「摘要指令」：推 prompts 事件，这一页对它的草稿不动"
              >
                另一页存了摘要指令
              </button>
            </div>
          </section>
          <section>
            <h4>日志</h4>
            <div className="demo-grid">
              <button
                className="dbtn"
                type="button"
                title="末尾加 8 条一样的 Telegram 断线报错：面板把它们并成一行"
                onClick={addMockErrors}
              >
                加一段连着的报错
              </button>
            </div>
          </section>
          <section>
            <h4>记忆</h4>
            <div className="demo-grid">
              <button
                className="dbtn"
                type="button"
                data-act="memory-add"
                title="洛璃在当前会话（会话部件里选中的那个，没有就读书会）新增一条记忆：开着的记忆弹出框跟着多一条"
              >
                洛璃新增一条
              </button>
              <button
                className="dbtn"
                type="button"
                data-act="memory-delete"
                title="洛璃删除当前会话最后一条记忆：开着的弹出框跟着少一条，「最近的改动」里多一条删除"
              >
                洛璃删除一条
              </button>
              <button
                className="dbtn"
                type="button"
                data-act="memory-update"
                title="洛璃更新当前会话第一条记忆：小字多出「洛璃于 … 更新」，「最近的改动」里多一条更新"
              >
                洛璃更新一条
              </button>
              <button
                className="dbtn"
                type="button"
                data-act="memory-fail"
                title="下一次操作（新增、修改、删除、清空、撤销、恢复）出错一次（核心服务回 500）"
              >
                下一次操作出错
              </button>
              <button
                className="dbtn"
                type="button"
                data-act="memory-fill"
                title="把当前会话的记忆加到满 100 条：新增框不能用，恢复、撤销会报已达上限"
              >
                满 100 条
              </button>
              <button
                className="dbtn is-wide"
                type="button"
                data-act="memory-merge"
                title="模拟每天 04:00 的定时合并：对当前会话合并一次，不经面板的按钮（等几秒；这几秒里记忆页的按钮写「合并中…」、点不了，做完不出提示条，只有按钮恢复、列表刷新）。种子里只有读书会、周末打球有可合并的，合并过一次就没有了，切一下数据档位重来"
              >
                定时合并一次
              </button>
              <button
                className="dbtn is-wide"
                type="button"
                data-act="memory-refresh"
                title="模拟刷新页面：页面这边记的「正在合并」「是我点的」忘掉，列表重新取（模拟的核心服务在浏览器里，刷新真页面它就没了）。合并在跑时点它：按钮靠列表里的「正在合并」仍写「合并中…」，结束时不出提示条"
              >
                模拟刷新页面
              </button>
            </div>
            <div className="demo-row is-stack" style={{ marginTop: 6 }}>
              <span>立即合并</span>
              <Seg
                id="demo-memory-merge"
                value={memoryMerge}
                items={[
                  [
                    'real',
                    '真合并',
                    '马上回「已开始」，3 秒后推结果：照种子里的计划动记忆、写往事；没有可合并的随即推「无需合并」',
                  ],
                  ['nothing', '无需合并', '马上回「已开始」，3 秒后推「无需合并」'],
                  [
                    'busy',
                    '正在合并',
                    '让一次定时的合并在跑、马上回 409：提示条写「正在合并，请稍后」，按钮写「合并中…」，几秒后恢复',
                  ],
                  ['fail', '失败', '马上回「已开始」，3 秒后推失败：提示条写「合并失败」'],
                  [
                    'slow',
                    '很慢',
                    '照「真合并」，但 20 秒后才推结果：换会话、关掉全屏、刷新页面再回来，按钮仍写「合并中…」',
                  ],
                ]}
                onPick={(v) => devUi.set({ memoryMerge: v })}
              />
            </div>
            <div className="demo-row" style={{ marginTop: 6 }}>
              <span>读取记忆</span>
              <Seg
                id="demo-memory-read"
                value={memoryRead}
                items={[
                  ['ok', '成功'],
                  ['fail', '失败', '读取回 500（弹出框里写「记忆读取失败」，点「重试」再取一次）'],
                ]}
                onPick={(v) => {
                  devUi.set({ memoryRead: v });
                  reloadMemories();
                }}
              />
            </div>
          </section>
          <section>
            <h4>点开看详情</h4>
            <div className="demo-row is-stack">
              <span>图片的描述</span>
              <Seg
                id="demo-viewer-desc"
                value={viewerDesc}
                items={[
                  ['done', '有'],
                  ['pending', '生成中', '一直停在「描述生成中」'],
                  [
                    'later',
                    '几秒后写好',
                    '先显示「描述生成中」，约 5 秒后核心服务推送描述，看图层里的文字原地换上',
                  ],
                  ['failed', '写不出'],
                  ['none', '没有', '详情里没有描述这一块：看图层里不显示描述'],
                ]}
                onPick={(v) => {
                  devUi.set({ viewerDesc: v });
                  resetDetails();
                }}
              />
            </div>
            <div className="demo-row is-stack" style={{ marginTop: 6 }}>
              <span>资料卡的接口</span>
              <Seg
                id="demo-profile-api"
                value={profileApi}
                items={[
                  ['ok', '正常'],
                  ['slow', '慢 2 秒', '卡片里统计那一块先显示加载中，2 秒后才出结果'],
                  ['error', '出错', '回 500：卡片里写「读取失败」加「重试」'],
                ]}
                onPick={(v) => {
                  devUi.set({ profileApi: v });
                  resetProfileCache();
                }}
              />
            </div>
            <div className="demo-row" style={{ marginTop: 6 }}>
              <span>复制图片</span>
              <Seg
                id="demo-viewer-copy"
                value={viewerCopy ? 'on' : 'off'}
                items={[
                  ['on', '支持'],
                  ['off', '不支持', '当作浏览器不能把图写进剪贴板：看图层里没有「复制图片」钮'],
                ]}
                onPick={(v) => viewerPrefs.set({ copyImage: v === 'on' })}
              />
            </div>
          </section>
          <BadgeLab />
          <section>
            <h4>部件与数据</h4>
            <div className="demo-grid">
              <button className="dbtn" type="button" data-act="conv-add">
                新增会话
              </button>
              <button className="dbtn" type="button" data-act="conv-del">
                删掉会话
              </button>
            </div>
            <div className="demo-row" style={{ marginTop: 8 }}>
              <span>数据</span>
              <Seg
                id="demo-data"
                value={dataset}
                items={[
                  ['empty', '空'],
                  ['normal', '正常'],
                  ['big', '大量'],
                  ['noweb', '无网页对话', '有会话但一个网页会话都没有'],
                ]}
                onPick={(v) => {
                  if (v !== dataset) setData(v as Dataset);
                }}
              />
            </div>
            <div className="demo-row is-stack" style={{ marginTop: 6 }}>
              <span>今日概况的数据</span>
              <Seg
                id="demo-today"
                value={today}
                items={[
                  ['actual', '实际'],
                  ['sample', '示例'],
                  ['none', '无回复'],
                  ['h0', '0 点'],
                  ['h23', '23 点'],
                ]}
                onPick={(v) => setTodayPreset(v as TodayPreset)}
              />
            </div>
          </section>
          <section>
            <h4>外观</h4>
            <div className="demo-row">
              <span>动画</span>
              <Seg
                id="demo-motion"
                value={motion ? 'on' : 'off'}
                items={[
                  ['on', '开'],
                  ['off', '关'],
                ]}
                onPick={(v) => chooseMotion(v === 'on')}
              />
            </div>
            <div className="demo-row" style={{ marginTop: 6 }}>
              <span>帧率显示</span>
              <Seg
                id="demo-fps"
                value={p.fps ? 'on' : 'off'}
                items={[
                  ['on', '开', '在左下角显示当前帧率，以及最近一次转场的最长帧和掉帧数'],
                  ['off', '关'],
                ]}
                onPick={(v) => setFps(v === 'on')}
              />
            </div>
          </section>
        </div>
      )}
      <button
        className="demo-toggle"
        id="demo-toggle"
        type="button"
        aria-expanded={open}
        aria-controls="demo-panel"
        onClick={() => toggleDemo()}
      >
        <i>
          <Star4 className="st4" />
        </i>
        <span>演示控制</span>
      </button>
    </div>
  );
}
