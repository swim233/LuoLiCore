import {
  defineTool,
  TextAndImages,
  ToolError,
  type AddressQuery,
  type AddressResult,
  type Logger,
  type ToolDefinition,
  type ToolProbeRun,
  type ToolQuota,
} from '@luoli/plugin-api';
import type { Context } from 'cordis';
import { z } from 'zod';
import { addressAt, isAbroad } from './address.js';
import { AmapError, createAmapClient, locationParam, type AmapClientOptions } from './client.js';
import { inChina } from './coords.js';
import { placesInput, placesRequest, placesResult } from './places.js';
import { maxPlans, noRoute, pathResult, routeInput, transitResult } from './routes.js';
import { createReplyCalls, type ReplyCalls } from './reply-calls.js';
import * as texts from './texts.js';

// 高德地图：找地方、查路线两个工具，另给核心服务查坐标在什么地方。规矩和原因见 docs/behavior/plugins.md，给模型和面板的字
// 都在 texts.ts

const keyName = 'AMAP_KEY';
const placesLimitName = 'AMAP_MAX_PLACES_PER_DAY';
const routesLimitName = 'AMAP_MAX_ROUTES_PER_DAY';

/** 比一次请求的时限长：查公交要先后请求三次 */
const timeoutMs = 30_000;

/** 一次回复里两个工具合计最多查几次 */
const callsPerReply = 8;

/** 找地方的结果给界面的数据：只有找到几个 */
type PlacesUi = { type: 'amap-places'; count: number };

/**
 * 造两个工具、测试凭据的办法、查坐标附近的道路的办法，共用一个请求器、一处排队。高德的条款不许存它的数据，所以查到的
 * 内容都放在 unsaved 里：只在这一次回复里交给模型，存下来的只有一句「已查过」
 */
export function createAmapParts(options: AmapClientOptions): {
  places: ToolDefinition;
  route: ToolDefinition;
  probe: ToolProbeRun;
  address: (query: AddressQuery, key: string) => Promise<AddressResult | undefined>;
} {
  const client = createAmapClient(options);
  const calls = createReplyCalls(callsPerReply);

  const places = defineTool({
    name: texts.placesName,
    title: texts.placesTitle,
    description: texts.placesDescription,
    input: placesInput,
    env: [keyName],
    timeoutMs,
    history: 'full',
    summary: ({ input: { keywords }, ui }) =>
      ui === undefined ? keywords : texts.placesFound(keywords, (ui as PlacesUi).count),
    async execute(input, ctx) {
      const request = placesRequest(input);
      const options = { key: ctx.env[keyName], signal: ctx.abortSignal };
      const { count, text } = await query(
        calls,
        ctx,
        'amap.places',
        texts.placesSpent,
        async () => {
          const result = placesResult(
            await client.get(request.path, request.params, options),
            request,
          );
          // 国外的坐标高德不报错，只说找到 0 个。查一下在哪个国家，免得她换着关键词反复找；这一步查不成时照没有找到说
          if (result.count === 0 && request.near) {
            const address = await addressAt(client, request.near, options).catch(
              (error: unknown) => {
                if (error instanceof AmapError) return {};
                throw error;
              },
            );
            if (isAbroad(address)) throw new AmapError('abroad');
          }
          return result;
        },
      );
      const ui: PlacesUi = { type: 'amap-places', count };
      return new TextAndImages({ text: texts.placesLater, unsaved: text, ui });
    },
  });

  const route = defineTool({
    name: texts.routeName,
    title: texts.routeTitle,
    description: texts.routeDescription(true),
    describe: (tools) => texts.routeDescription(tools.has(texts.placesName)),
    input: routeInput,
    env: [keyName],
    timeoutMs,
    history: 'full',
    summary: ({ input: { mode } }) => texts.modeNames[mode],
    async execute(input, ctx) {
      const { mode } = input;
      const from = { latitude: input.origin_latitude, longitude: input.origin_longitude };
      const to = { latitude: input.destination_latitude, longitude: input.destination_longitude };
      if (!inChina(from) || !inChina(to)) throw new ToolError(texts.abroad);
      const request = { key: ctx.env[keyName], signal: ctx.abortSignal };
      const ends = {
        origin: locationParam(from),
        destination: locationParam(to),
        show_fields: 'cost',
      };
      const { text } = await query(calls, ctx, 'amap.route', texts.routesSpent, async () => {
        if (mode !== 'transit') {
          return pathResult(mode, await client.get(`/v5/direction/${mode}`, ends, request));
        }
        // 公交要写明两地的城市编码。一个一个查：同时发容易碰到每秒的上限
        const start = await addressAt(client, from, request);
        const end = await addressAt(client, to, request);
        if (isAbroad(start) || isAbroad(end)) throw new AmapError('abroad');
        const [city1, city2] = [start.cityCode, end.cityCode];
        if (city1 === undefined || city2 === undefined) return noRoute;
        return transitResult(
          await client.get(
            '/v5/direction/transit/integrated',
            { ...ends, city1, city2, AlternativeRoute: String(maxPlans) },
            request,
          ),
        );
      });
      return new TextAndImages({ text: texts.routeLater, unsaved: text });
    },
  });

  // 真的找一次，占一次今天的次数：有每天上限的工具，面板在「测试」旁边写着会计入
  const probe: ToolProbeRun = async ({ env, signal, quota }) => {
    if (quota && !quota.take()) throw new ToolError(texts.placesSpent(quota.limit()));
    try {
      await client.get(
        '/v5/place/text',
        { keywords: '车站', page_size: '1' },
        { key: env[keyName]!, signal },
      );
    } catch (error) {
      if (!(error instanceof AmapError)) throw error;
      throw new ToolError(probeText(error));
    }
  };

  // 只到路名：最近的门牌可能差出几百米
  const address = async ({ signal, ...point }: AddressQuery, key: string) => {
    if (!inChina(point)) return undefined;
    const found = await addressAt(client, point, { key, signal });
    if (isAbroad(found)) return undefined;
    const { province, city, district, street: road } = found;
    return { province, city, district, road };
  };

  return { places, route, probe, address };
}

/**
 * 先数这次回复和今天的次数，查一次，记一行日志，查不成时换成给她看的话。日志里没有关键词、坐标、地名
 */
async function query(
  calls: ReplyCalls,
  {
    replyId,
    logger,
    quota,
    abortSignal,
  }: { replyId: string; logger: Logger; quota?: ToolQuota; abortSignal: AbortSignal },
  event: string,
  spent: (limit: number) => string,
  run: () => Promise<{ count: number; text: string }>,
): Promise<{ count: number; text: string }> {
  const started = performance.now();
  const log = (fields: Record<string, unknown>) =>
    logger.info({ ...fields, durationMs: Math.round(performance.now() - started) }, event);
  if (!calls.take(replyId)) {
    log({ ok: false, errorType: 'reply-limit' });
    throw new ToolError(texts.replySpent(callsPerReply));
  }
  if (quota && !quota.take()) {
    log({ ok: false, errorType: 'quota' });
    throw new ToolError(spent(quota.limit()));
  }
  try {
    const result = await run();
    log({ ok: true, results: result.count });
    return result;
  } catch (error) {
    if (!(error instanceof AmapError)) {
      log({ ok: false, errorType: abortSignal.aborted ? 'aborted' : 'error' });
      throw error;
    }
    const { kind, answer } = error;
    log({ ok: false, errorType: kind, ...(answer ? { infocode: answer.infocode } : {}) });
    if (kind === 'no-route') return noRoute;
    throw new ToolError(failureText(error));
  }
}

function failureText({ kind, answer }: AmapError): string {
  switch (kind) {
    case 'bad-key':
    case 'wrong-key-type':
      return texts.badKey;
    case 'spent':
      return texts.accountSpent;
    case 'abroad':
      return texts.abroad;
    case 'too-far':
      return texts.tooFar;
    default:
      return answer ? texts.failed(answer.reason) : texts.networkFailed;
  }
}

function probeText({ kind, answer }: AmapError): string {
  const { wrongType, badKey, timeout, network, other } = texts.probeFailed;
  switch (kind) {
    case 'wrong-key-type':
      return wrongType;
    case 'bad-key':
      return badKey;
    case 'timeout':
      return timeout;
    default:
      return answer ? other(answer.reason) : network;
  }
}

// ─── 插件（ADR-0030）───

export const name = 'amap';

export const Config = z
  .object({
    [keyName]: z
      .string()
      .optional()
      .meta({ ...texts.keyMeta, secret: true }),
    [placesLimitName]: z.int().min(1).max(100_000).default(150).meta(texts.placesLimitMeta),
    [routesLimitName]: z.int().min(1).max(100_000).default(300).meta(texts.routesLimitMeta),
  })
  .meta({ title: texts.pluginTitle, description: texts.pluginSummary });

export type Config = z.output<typeof Config>;

export const inject = ['tools', 'quotas', 'hooks', 'http'];

export function apply(ctx: Context, config: Config): void {
  const { places, route, probe, address } = createAmapParts({ requester: ctx.http.requester() });
  ctx.tools.register(places, { probe });
  ctx.tools.register(route);
  ctx.quotas.register(places.name, { setting: placesLimitName, title: texts.placesQuota });
  ctx.quotas.register(route.name, { setting: routesLimitName, title: texts.routesQuota });
  // 她查询用户的位置、历史位置时用。不占每日的次数，也不算进一次回复的次数：不是她用这两个工具查的
  const key = config[keyName];
  if (key !== undefined) ctx.hooks.address((query) => address(query, key));
}
