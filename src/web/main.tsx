import './zod-jitless';
import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/500.css';
import '@fontsource-variable/noto-sans-sc';
import { createRoot } from 'react-dom/client';
import '@luoli/ui/styles.css';
import '@luoli/ui/chat.css';
import '@luoli/ui/fx.css';
import './styles/app.css';
import './styles/settings.css';
import './styles/swap.css';
import './styles/login.css';
import './styles/top.css';
import './styles/now-pop.css';
import './styles/now-full.css';
import './styles/desk.css';
import './styles/card-sessions.css';
import './styles/chat.css';
import './styles/card-today.css';
import './styles/today-full.css';
import './styles/today-anim.css';
import './styles/tasks-full.css';
import './styles/task-parts.css';
import './styles/card-tasks.css';
import './styles/log-parts.css';
import './styles/jump-down.css';
import './styles/sessions.css';
import './styles/related.css';
import './lib/debug';
import { App } from './app';
import { boot } from './boot';
import { liveSource } from './model/live-source';
import { setSource } from './model/source';
import type { DataSource } from './model/source';

/* 入口：选数据源、启动、渲染。
   开发模式：动态引入 dev/（演示控制面板、模拟服务与模拟数据源）。
   正式构建：import.meta.env.DEV 被换成 false，这一段连同 dev/ 整个目录都不会进产物；用连洛璃服务的数据源。 */
async function main() {
  let source: DataSource = liveSource;
  if (import.meta.env.DEV) {
    const dev = await import('./dev');
    source = dev.installDev();
  }
  setSource(source);
  boot();
  createRoot(document.getElementById('root')!).render(<App />);
}
void main();
