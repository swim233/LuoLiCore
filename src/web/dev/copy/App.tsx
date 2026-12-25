import { useEffect, useState } from 'react';
import { useStore } from '@luoli/ui/store';
import { Preview } from './Preview';
import { Side } from './Side';
import { pollCheck, refresh, store } from './store';

export function App() {
  const [collapsed, setCollapsed] = useState(false);
  const root = useStore(store, (s) => s.data?.root ?? '');
  const down = useStore(store, (s) => s.down);
  const checking = useStore(store, (s) => s.data?.check.state === 'running');
  const unsaved = useStore(store, (s) => Object.keys(s.drafts).length > 0);

  useEffect(() => {
    void refresh();
    const onFocus = () => void refresh();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, []);

  // 连不上时隔一会儿试一次，服务重新起来就能接着保存
  useEffect(() => {
    if (!down) return;
    const timer = setInterval(() => void refresh(), 2000);
    return () => clearInterval(timer);
  }, [down]);

  useEffect(() => {
    if (!checking || down) return;
    const timer = setInterval(() => void pollCheck(), 1500);
    return () => clearInterval(timer);
  }, [checking, down]);

  useEffect(() => {
    if (!unsaved) return;
    const ask = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [unsaved]);

  return (
    <div className="cp" data-collapsed={collapsed ? '' : undefined}>
      <Preview collapsed={collapsed} root={root} onCollapse={setCollapsed} />
      <Side hidden={collapsed} />
    </div>
  );
}
