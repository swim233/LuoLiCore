import { randomUUID } from 'node:crypto';
import { Hono, type Context } from 'hono';
import type { Logger } from '../../core/index.js';
import { limitBody } from '../body-limit.js';
import type {
  ErrorResponse,
  ModelListResponse,
  ModelSourcesResponse,
  SettingsPatchError,
  SettingsTestResponse,
} from '../types.js';
import type { ConnectionTest } from './connection.js';
import type { ModelList } from './model-list.js';
import {
  addModels,
  addSource,
  choosePurpose,
  endpointFromDraft,
  isModelPurpose,
  orderSources,
  patchModel,
  patchSource,
  removeModels,
  removeSource,
  sameEndpoint,
  type SourcesEdit,
} from './model-sources.js';
import { problemCount, problemItems, saveFailure } from './problems.js';
import { modelOptionsOf, sessionHeadersOf } from './runtime.js';
import type { Settings, SourcesUpdateResult, UpdateProblem } from './settings.js';
import type { SourcePauses } from './source-pauses.js';
import { modelSourcesView } from './view.js';

export type ModelSourcesApi = {
  settings: Pick<Settings, 'modelSources' | 'updateModelSources'>;
  test: ConnectionTest;
  listModels: ModelList;
  /** 哪些来源暂停着；测试连接成功时恢复 */
  sourcePauses?: SourcePauses | undefined;
  /** 核心服务正在退出：都回 503 */
  closing: () => boolean;
};

/** 请求体最多多少字节：一次能加几百个模型 */
const maxBody = 256 * 1024;

type Body = Record<string, unknown>;

/**
 * 模型来源的接口（挂在 /api 下，经过访问控制），各个的请求和结果见 types.ts 的 ModelSourcesResponse、SettingsTestRequest、
 * ModelListRequest。日志里都不记名称、地址、模型名和值：
 * - 改成了记一行 settings.sources_changed：哪个来源（id）的哪几项；没存下来同改设置
 * - 测试连接记一行 settings.test：通没通、用了多久、状态码或错误的类别、请求 id
 * - 获取模型列表记一行 settings.fetch_models：结果、几个、用了多久、状态码、失败的种类、请求 id
 */
export function modelSourceRoutes(
  { settings, test, listModels, sourcePauses, closing }: ModelSourcesApi,
  logger: Logger,
) {
  const limit = limitBody(maxBody, () =>
    Response.json({ error: '请求体过大' } satisfies ErrorResponse, { status: 413 }),
  );
  const leaving = (c: Context) => c.json<ErrorResponse>({ error: '核心服务正在退出' }, 503);

  /** 读请求体交给 run；正在退出、不是 JSON 对象时不调用它 */
  const withBody = async (c: Context, run: (body: Body) => Promise<Response>) => {
    if (closing()) return leaving(c);
    const body: unknown = await c.req.json().catch(() => undefined);
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      return c.json<ErrorResponse>({ error: '请求体有误，应为 JSON 对象' }, 400);
    }
    // 读请求体期间开始退出了：不再排进修改
    return closing() ? leaving(c) : run(body as Body);
  };

  const refused = (c: Context, prefix: string, found: readonly UpdateProblem[]) => {
    const problems = problemItems(found);
    const missing = problems.some(({ name, code }) => name === 'id' && code === 'source-missing');
    return c.json<SettingsPatchError>(
      { error: `${prefix}：${problemCount(problems)} 项有误`, problems },
      missing ? 404 : 400,
    );
  };

  const change = async <T extends object | undefined>(c: Context, edit: SourcesEdit<T>) => {
    let done: SourcesUpdateResult<T>;
    try {
      done = await settings.updateModelSources(edit);
    } catch (error) {
      return c.json<SettingsPatchError>({ error: saveFailure(error, logger) }, 500);
    }
    if (!done.ok) return refused(c, '设置未保存', done.problems);
    if (Object.keys(done.diff).length > 0) logger.info(done.diff, 'settings.sources_changed');
    return c.json<ModelSourcesResponse>({
      modelSources: modelSourcesView(settings.modelSources(), sourcePauses),
      ...done.result,
    });
  };

  return new Hono()
    .post('/settings/model-sources', limit, (c) =>
      withBody(c, (body) => change(c, addSource(body))),
    )
    .put('/settings/model-sources/order', limit, (c) =>
      withBody(c, (body) => change(c, orderSources(body))),
    )
    .patch('/settings/model-sources/:id', limit, (c) =>
      withBody(c, (body) => change(c, patchSource(c.req.param('id'), body))),
    )
    .delete('/settings/model-sources/:id', (c) =>
      closing() ? leaving(c) : change(c, removeSource(c.req.param('id'))),
    )
    .post('/settings/model-sources/:id/models', limit, (c) =>
      withBody(c, (body) => change(c, addModels(c.req.param('id'), body))),
    )
    .patch('/settings/model-sources/:id/models', limit, (c) =>
      withBody(c, (body) => change(c, patchModel(c.req.param('id'), body))),
    )
    .delete('/settings/model-sources/:id/models', limit, (c) =>
      withBody(c, (body) => change(c, removeModels(c.req.param('id'), body))),
    )
    .put('/settings/model-purposes/:purpose', limit, (c) => {
      const purpose = c.req.param('purpose');
      if (!isModelPurpose(purpose)) return c.json<ErrorResponse>({ error: '未找到' }, 404);
      return withBody(c, (body) => change(c, choosePurpose(purpose, body)));
    })
    .post('/settings/model-sources/test', limit, (c) =>
      withBody(c, async (body) => {
        const now = settings.modelSources();
        const draft = endpointFromDraft(now, body, { withModel: true });
        if (!draft.ok) return refused(c, '未进行测试', draft.problems);
        const { endpoint, model } = draft;
        // 会话请求头开着时带一个现生成的 session id
        const sessionHeaders = sessionHeadersOf(endpoint);
        const { requestId, ...result } = await test({
          ...modelOptionsOf(endpoint, model!),
          ...(endpoint.headers === undefined ? {} : { headersText: endpoint.headers }),
          ...(sessionHeaders ? { requestHeaders: sessionHeaders(randomUUID()) } : {}),
          signal: c.req.raw.signal,
        });
        const { durationMs } = result;
        if (result.ok) {
          logger.info({ ok: true, durationMs, requestId }, 'settings.test');
          // 用它存着的设置测通了：暂停着的马上恢复。带着没保存的草稿测的不算
          const stored = now.sources.find(({ id }) => id === body.source);
          if (stored && sameEndpoint(endpoint, stored)) sourcePauses?.worked(stored, model!);
          return c.json<SettingsTestResponse>(result);
        }
        const { error, statusCode, errorType } = result;
        logger.info({ ok: false, durationMs, statusCode, errorType, requestId }, 'settings.test');
        return c.json<SettingsTestResponse>({ ok: false, durationMs, error });
      }),
    )
    .post('/settings/model-sources/fetch-models', limit, (c) =>
      withBody(c, async (body) => {
        const draft = endpointFromDraft(settings.modelSources(), body, { withModel: false });
        if (!draft.ok) return refused(c, '无法获取模型列表', draft.problems);
        const { response, ...logged } = await listModels({
          endpoint: draft.endpoint,
          signal: c.req.raw.signal,
        });
        const { result } = response;
        const count = response.result === 'ok' ? response.models.length : undefined;
        logger.info({ result, count, ...logged }, 'settings.fetch_models');
        return c.json<ModelListResponse>(response);
      }),
    );
}
