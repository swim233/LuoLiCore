import { Hono } from 'hono';
import { expect, it } from 'vitest';
import { componentRoutes, type RouteDeclaration, type RouteParts } from './route-declaration.js';

const parts = { closing: () => false } as RouteParts;

/** 挂上几个组件的接口的 app，最后面有核心服务那样的 404；given 里有的算启动了 */
function setup(
  components: Array<{ name: string; routes?: RouteDeclaration<never> }>,
  given: Record<string, unknown> = {},
) {
  const app = new Hono()
    .route('/api', componentRoutes({ components, given: (name) => given[name], parts }))
    .all('/api/*', (c) => c.text('没有这个接口', 404));
  const ask = async (method: string, path: string) => {
    const response = await app.request(path, { method });
    return `${response.status} ${await response.text()}`;
  };
  return { given, ask };
}

/** 一个组件的接口：先过一道检查，再答 */
const books: RouteDeclaration<{ title: string }> = (given) =>
  new Hono()
    .get('/books/:id', (c, next) => (c.req.param('id') === '0' ? c.text('编号无效', 400) : next()))
    .get('/books/:id', (c) => c.text(`${given().title} ${c.req.param('id')}`));

it('组件没启动时当作没有这个接口，先过的检查也不做；后来启动了马上就有，停了又没有', async () => {
  const { ask, given } = setup([{ name: 'titles' }, { name: 'books', routes: books }]);
  expect(await ask('GET', '/api/books/7')).toBe('404 没有这个接口');
  expect(await ask('GET', '/api/books/0')).toBe('404 没有这个接口');

  given.books = { title: '春天' };
  expect(await ask('GET', '/api/books/7')).toBe('200 春天 7');
  expect(await ask('GET', '/api/books/0')).toBe('400 编号无效');
  expect(await ask('POST', '/api/books/7')).toBe('404 没有这个接口');

  delete given.books;
  expect(await ask('GET', '/api/books/7')).toBe('404 没有这个接口');
});

it('两个组件声明了同一个接口时抛错，参数叫什么不算；方法不同的不算', () => {
  const other =
    (method: string): RouteDeclaration<never> =>
    () =>
      new Hono().on(method, '/books/:name', (c) => c.text('另一个'));
  const declared = (method: string) => () =>
    setup([
      { name: 'books', routes: books },
      { name: 'shelf', routes: other(method) },
    ]);
  expect(declared('GET')).toThrow('接口 GET /books/:name 重复声明');
  expect(declared('PUT')).not.toThrow();
});
