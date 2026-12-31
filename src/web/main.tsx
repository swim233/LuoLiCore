import './zod-jitless';
import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/500.css';
import '@fontsource-variable/noto-sans-sc';
import { createRoot } from 'react-dom/client';
import '@luoli/ui/styles.css';
import '@luoli/ui/chat.css';
import './styles/app.css';
import './styles/conv-name.css';
import './styles/settings.css';
import './styles/settings-rows.css';
import './styles/settings-fields.css';
import './styles/settings-num.css';
import './styles/settings-model.css';
import './styles/settings-prompts.css';
import './styles/settings-tools.css';
import './styles/logs.css';
import './styles/logs-rows.css';
import './styles/users.css';
import './styles/login.css';
import './styles/shell.css';
import './styles/view.css';
import './styles/now-card.css';
import './styles/now-full.css';
import './styles/now-term.css';
import './styles/now-step.css';
import './styles/now-worker.css';
import './styles/card-sessions.css';
import './styles/chat.css';
import './styles/card-stats.css';
import './styles/stats-full.css';
import './styles/stats-chart.css';
import './styles/stats-rank.css';
import './styles/tasks-full.css';
import './styles/task-parts.css';
import './styles/card-tasks.css';
import './styles/log-parts.css';
import './styles/gone.css';
import './styles/jump-down.css';
import './styles/sessions.css';
import './styles/say.css';
import './styles/related.css';
import './styles/memory-sharing.css';
import './styles/error.css';
import './styles/worker.css';
import './lib/debug';
import { App } from './app';
import { boot } from './boot';
import { setAuthApi } from './model/auth-api';
import { httpAuth } from './model/auth-http';
import { liveSource } from './model/live-source';
import { initSession } from './model/session';
import { setSource } from './model/source';
import type { DataSource } from './model/source';

/* 入口：选数据源和登录接口、启动、查登录、渲染。
   开发模式：动态引入 dev/（演示控制面板、模拟服务、模拟数据源和模拟的登录接口）。
   正式构建：import.meta.env.DEV 被换成 false，这一段连同 dev/ 整个目录都不会进产物；用连洛璃服务的数据源和登录接口。
   数据源要等查过登录、确认登录着才启动（initSession）：没登录就是登录页，不连实时事件、不取数据。 */
async function main() {
  let source: DataSource = liveSource;
  setAuthApi(httpAuth);
  if (import.meta.env.DEV) {
    const dev = await import('./dev');
    source = dev.installDev();
  }
  setSource(source);
  boot();
  await initSession();
  createRoot(document.getElementById('root')!).render(<App />);
}
void main();
