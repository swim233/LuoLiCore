import { createStore } from '@luoli/ui/store';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from './api';

/* 资料卡的数据层：
   - 同一时刻只开一张：开着的是哪一张（每个能点的头像、@ 各有一个 id，组件挂上时取），点开另一张时前一张自己收起；
   - 取数（useRemote）：卡片开着时取（统计那一块先「加载中」，取回来换上），取过的留着，下次打开先用旧的顶着、同时重新取一遍；
     404 是「找不到」（按用户名找人），别的失败是「读取失败」带「重试」；
   - 看图层开着时不出资料卡：viewer.ts 打开时收起开着的这一张；看图层开着时点不到别处，所以不会再开。 */

export const profile = createStore<{ openId: string | null }>({ openId: null });

export const closeProfile = () => {
  if (profile.get().openId !== null) profile.set({ openId: null });
};

export type Remote<T> =
  { status: 'loading' } | { status: 'ok'; data: T } | { status: 'error' } | { status: 'missing' };

/** 取回来的数据，按 key 留着 */
const cache = new Map<string, unknown>();

/** 失败的种类：404 是找不到，别的是读取失败 */
export const failureOf = (e: unknown): 'missing' | 'error' =>
  e instanceof ApiError && e.status === 404 ? 'missing' : 'error';

/** 开着（enabled）时取一次 key 对应的数据；换了 key、关了再开、点「重试」都重新取。取到过的先顶着。返回当前的样子和重试的函数 */
export function useRemote<T>(
  key: string,
  enabled: boolean,
  load: () => Promise<T>,
): [Remote<T>, () => void] {
  const [got, setGot] = useState<{ key: string; r: Remote<T> } | null>(null);
  const [nonce, setNonce] = useState(0);
  const loader = useRef(load);
  loader.current = load;
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    const hit = cache.has(key);
    setGot({ key, r: hit ? { status: 'ok', data: cache.get(key) as T } : { status: 'loading' } });
    loader.current().then(
      (data) => {
        cache.set(key, data);
        if (alive) setGot({ key, r: { status: 'ok', data } });
      },
      (e: unknown) => {
        // 取过的旧数据还在时，这次失败不盖掉它
        if (alive && !hit) setGot({ key, r: { status: failureOf(e) } });
      },
    );
    return () => {
      alive = false;
    };
  }, [key, enabled, nonce]);
  const retry = useCallback(() => setNonce((n) => n + 1), []);
  const r: Remote<T> =
    got?.key === key
      ? got.r
      : cache.has(key)
        ? { status: 'ok', data: cache.get(key) as T }
        : { status: 'loading' };
  return [r, retry];
}

/** 开发模式的演示控制面板用：清掉取过的资料（换了接口的演示状态以后重新来） */
export function resetProfileCache() {
  cache.clear();
}
