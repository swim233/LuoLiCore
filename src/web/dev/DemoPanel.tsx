import { useLayoutEffect, useRef } from 'react';
import { Seg } from '@luoli/ui/controls';
import { motionOn } from '@luoli/ui/motion';
import { EASE_OUT_CSS } from '@luoli/ui/easing';
import { refreshHistoryStatus } from '../model/history';
import { useLinkPhase } from '../model/link';
import { useBusRev } from '../model/rev';
import { getSource } from '../model/source';
import { CrashLab } from './crash';
import { LoginLab } from './DemoLogin';
import { mockStatus } from './mock-live';
import { addMockErrors } from './mock-logs';
import { mockServer } from './mock-server';
import { runOnce, runThree } from './mock-workers';
import { SharingDemo } from './SharingDemo';
import { ACTIONS, setConnection, setData, setTelegram, setTodayPreset } from './demo';
import type { Connection } from './demo';
import { devUi, toggleDemo, useDevUi } from './demo-state';
import type { Dataset } from './demo-state';
import type { TodayPreset } from './today-preset';

/* 左下角一个可以收起的小面板，用模拟事件检验自适应和动画。点演示控制不抢焦点（pointerdown 里 preventDefault）：
   比如在对话里打字时点「洛璃被触发」，焦点仍留在输入框里，模拟的就是「正在打字时有人叫洛璃」 */
export function DemoPanel() {
  const open = useDevUi((s) => s.open);
  const dataset = useDevUi((s) => s.dataset);
  const today = useDevUi((s) => s.today);
  const settingsSave = useDevUi((s) => s.settingsSave);
  const settingsProbe = useDevUi((s) => s.settingsProbe);
  const modelList = useDevUi((s) => s.modelList);
  const memoryMerge = useDevUi((s) => s.memoryMerge);
  const service = useDevUi((s) => s.service);
  const historyState = useDevUi((s) => s.historyState);
  const phase = useLinkPhase();
  const serverUp = useDevUi((s) => s.serverUp);
  const neverLoaded = useDevUi((s) => s.neverLoaded);
  useBusRev(['bot:online', 'bot:offline', 'status', 'data:reset']);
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
          <section>
            <h4>worker</h4>
            <div className="demo-grid">
              <button className="dbtn" type="button" onClick={() => void runOnce()}>
                分派一个 worker
              </button>
              <button className="dbtn" type="button" onClick={() => void runThree()}>
                后台 3 个
              </button>
            </div>
          </section>
          <section>
            <h4>连接</h4>
            <div className="demo-row">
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
            <div className="demo-row is-stack" style={{ marginTop: 6 }}>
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
                    '从来没取到过数据：会话、数据统计、任务、设置各处写「读取失败」加「重试」；选「中断（服务已恢复）」点「立即重连」或选「正常」，数据才一次到位',
                  ],
                ]}
                onPick={(v) => setConnection(v as Connection)}
              />
            </div>
            <div className="demo-grid" style={{ marginTop: 8 }}>
              <button
                className="dbtn is-wide"
                type="button"
                data-act="reconnect"
                id="demo-reconnect"
                title="断开 3 秒，服务照常推进，重连后按现场重建「此刻」"
              >
                断线重连（按现场重建）
              </button>
            </div>
          </section>
          <section>
            <h4>群聊</h4>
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
                className="dbtn is-wide"
                type="button"
                data-act="now-long"
                title="星空观测站：长思考 → 检索历史消息和抓取网页同时调 → 短思考 → 一次出错的调用 → 回复；看「此刻」里展开的内容"
              >
                长思考和多个工具
              </button>
              <button className="dbtn" type="button" data-act="error" title="周末打球">
                回复出错
              </button>
              <button className="dbtn" type="button" data-act="retry" title="失败一次后成功">
                重试一次后成功
              </button>
              <button
                className="dbtn"
                type="button"
                data-act="switch-source"
                title="重试两次后改用备用，第一个来源暂停 5 分钟"
              >
                换来源后成功
              </button>
              <button
                className="dbtn"
                type="button"
                data-act="compress-refused"
                title="正开着的会话（没有就是读书会）末尾多一条「内容被拒后压缩」的分隔线，带摘要"
              >
                内容被拒后压缩
              </button>
              <button className="dbtn" type="button" data-act="two">
                两个群同时在回复
              </button>
              <button className="dbtn" type="button" data-act="gone-toggle">
                移除 / 恢复最后一条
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
                  ['fail', '不通', '模型接口、凭据：请求失败（401）；向量服务：无法连接到接口地址'],
                  ['down', '没响应', '核心服务没响应'],
                ]}
                onPick={(v) => devUi.set({ settingsProbe: v })}
              />
            </div>
            <div className="demo-row" style={{ marginTop: 6 }}>
              <span>模型列表</span>
              <Seg
                id="demo-settings-models"
                value={modelList}
                items={[
                  ['ok', '成功'],
                  ['fail', '出错', 'API key 无效或无权限'],
                  ['unsupported', '无此功能', '此接口未提供模型列表'],
                ]}
                onPick={(v) => devUi.set({ modelList: v })}
              />
            </div>
            <div className="demo-row" style={{ marginTop: 6 }}>
              <span>服务</span>
              <Seg
                id="demo-settings-service"
                value={service}
                items={[
                  ['installed', '已安装'],
                  ['missing', '缺变量', '服务缺环境变量，没装上'],
                  ['none', '没有', '没有插件声明服务；一个服务都没装上，服务和监听的工具不列'],
                ]}
                onPick={(v) => {
                  mockServer.settingsMock.setService(v);
                  devUi.set({ service: v });
                  getSource().loadSettings();
                }}
              />
            </div>
            <div className="demo-row is-stack" style={{ marginTop: 6 }}>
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
            <div className="demo-grid" style={{ marginTop: 8 }}>
              <button
                className="dbtn"
                type="button"
                data-act="model-external"
                title="模拟别的标签页把「模型」改成了 demo-chat-other：存着的值跟着变，这一页的草稿不动"
              >
                另一页改了模型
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
                data-act="memory-fill"
                title="把当前会话的记忆加到满 100 条：新增框不能用，恢复、撤销会报已达上限"
              >
                满 100 条
              </button>
            </div>
            <div className="demo-row is-stack" style={{ marginTop: 6 }}>
              <span>合并往事</span>
              <Seg
                id="demo-memory-merge"
                value={memoryMerge}
                items={[
                  [
                    'real',
                    '真合并',
                    '马上回「已开始」，3 秒后推结果：照种子里的计划动记忆、写往事；没有可合并的随即推「无需合并往事」',
                  ],
                  ['nothing', '无需合并往事', '马上回「已开始」，3 秒后推「无需合并往事」'],
                  ['fail', '失败', '马上回「已开始」，3 秒后推失败：提示条写「合并往事失败」'],
                ]}
                onPick={(v) => devUi.set({ memoryMerge: v })}
              />
            </div>
          </section>
          <SharingDemo />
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
          <CrashLab />
          <section>
            <h4>数据</h4>
            <div className="demo-row is-stack">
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
              <span>今天的汇总</span>
              <Seg
                id="demo-today"
                value={today}
                items={[
                  ['actual', '实际'],
                  ['sample', '示例'],
                  ['none', '无回复'],
                ]}
                onPick={(v) => setTodayPreset(v as TodayPreset)}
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
        aria-label="演示控制"
        title="演示控制"
        onClick={() => toggleDemo()}
      />
    </div>
  );
}
