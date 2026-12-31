import { Hono } from 'hono';
import type { Settings } from './settings/settings.js';
import type { Views } from './views.js';

// 组件的接口怎么声明（ADR-0049）。接口写在组件的声明里，不在启动时登记：Hono 收到第一个请求以后不能再加，启动慢的组件会赶不上。
// 建 app 时全部挂上，每个请求来时看组件启动没有，没启动就当作没有这个接口

/** 底座给接口用的 */
export type RouteParts = {
  views: Views;
  /** 设置此刻的值 */
  settings: Pick<Settings, 'values'>;
  /** 核心服务正在退出：写的接口回 503 */
  closing: () => boolean;
};

/** 造一个组件的接口（挂在 /api 下，要登录）。given 取组件给出的东西，处理请求时才调用 */
export type RouteDeclaration<Given> = (given: () => Given, parts: RouteParts) => Hono;

/** 一个组件的声明里这里要的 */
type Declared = { readonly name: string; readonly routes?: RouteDeclaration<never> };

/** 全部组件的接口拼成一个。组件没启动时放行，由最后面的 404 接住。两个组件声明了同一个接口时抛错 */
export function componentRoutes({
  components,
  given,
  parts,
}: {
  components: readonly Declared[];
  /** 组件此刻给出的东西；没启动时 undefined */
  given: (component: string) => unknown;
  parts: RouteParts;
}): Hono {
  const all = new Hono();
  /** 方法和路径（参数的名字不算）→ 哪个组件的 */
  const owners = new Map<string, string>();
  for (const { name, routes } of components) {
    if (!routes) continue;
    // 同一个接口有几个处理函数（查大小、查参数……），各包一层
    for (const { method, path, handler } of routes(() => given(name) as never, parts).routes) {
      const key = `${method} ${path.replace(/:[^/]+/g, ':')}`;
      if ((owners.get(key) ?? name) !== name) throw new Error(`接口 ${method} ${path} 重复声明`);
      owners.set(key, name);
      all.on(method, path, (c, next) => (given(name) === undefined ? next() : handler(c, next)));
    }
  }
  return all;
}
