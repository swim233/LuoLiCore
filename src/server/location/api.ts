import { zValidator } from '@hono/zod-validator';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { invalid } from '../api.js';
import { leaving, writeGuards } from '../api-guards.js';
import type { RouteParts } from '../route-declaration.js';
import type {
  ErrorResponse,
  LocationPlace,
  LocationPlaceErrorCode,
  LocationPlaceErrorResponse,
  LocationPlaceRequest,
  LocationPointsRequest,
  LocationPointsResponse,
  LocationResponse,
} from '../types.js';
import { maxPlaces, type LocationService, type PlaceResult } from './service.js';

/** 一批最多几个点 */
const maxPoints = 500;
/** 上报的请求体最多多少字节：500 个点约 150 KB */
const maxPointsBody = 1024 * 1024;

const latitude = z.number().min(-90).max(90);
const longitude = z.number().min(-180).max(180);
const id = z.string().min(1).max(100);

const pointFields = {
  id,
  at: z.iso.datetime({ offset: true }),
  latitude,
  longitude,
  accuracy: z.number().min(0),
};
const pointsBody = z.object({
  points: z
    .array(
      z.discriminatedUnion('reason', [
        z.object({ ...pointFields, reason: z.enum(['scheduled', 'requested']) }),
        z.object({ ...pointFields, reason: z.enum(['enter', 'leave']), placeId: id }),
      ]),
    )
    .min(1)
    .max(maxPoints),
}) satisfies z.ZodType<LocationPointsRequest>;

const placeBody = z.object({
  name: z
    .string()
    .trim()
    .refine((name) => name !== '' && [...name].length <= 30, '须为 1 至 30 个字'),
  latitude,
  longitude,
  radius: z
    .number()
    .refine(
      (radius) => Number.isInteger(radius) && radius >= 100 && radius <= 1000,
      '须为 100 至 1000 之间的整数',
    )
    .default(150),
  wifi: z
    .array(z.string().min(1).max(100))
    .default([])
    .transform((names) => [...new Set(names)]),
  resident: z.boolean().default(false),
}) satisfies z.ZodType<Omit<LocationPlace, 'id'>, LocationPlaceRequest>;

const placeErrors: Record<LocationPlaceErrorCode, { status: 404 | 409; error: string }> = {
  duplicate: { status: 409, error: '已有同名的地点' },
  full: { status: 409, error: `标记的地点已达上限（${maxPlaces} 个）` },
  missing: { status: 404, error: '此地点已不存在' },
};

/**
 * 位置的接口（挂在 /api 下，要登录，ADR-0041），路径和类型见 types.ts 的「位置」一节。写的那几个先看请求体大小（413）、正在
 * 退出（503，手机之后重发）。参数不对的 400 只说哪一项、要什么，不带收到的值
 */
export function locationRoutes(
  location: () => LocationService,
  { closing }: Pick<RouteParts, 'closing'>,
) {
  const { tooLarge, writable } = writeGuards(closing);
  const placeParam = z.object({ id });
  const placeError = (c: Context, code: LocationPlaceErrorCode) => {
    const { status, error } = placeErrors[code];
    return c.json<LocationPlaceErrorResponse>({ code, error }, status);
  };
  const placeResult = (c: Context, result: PlaceResult) =>
    result.ok ? c.json<LocationPlace>(result.place) : placeError(c, result.code);

  return new Hono()
    .get('/location', (c) => c.json<LocationResponse>(location().read()))
    .post(
      '/location/points',
      writeGuards(closing, maxPointsBody).tooLarge,
      writable,
      zValidator('json', pointsBody, invalid),
      (c) => {
        // 读请求体期间开始退出了
        if (closing()) return leaving(c);
        const { points } = c.req.valid('json');
        if (!location().receive(points)) {
          return c.json<ErrorResponse>(
            { error: '有位置的取得时间晚于当前时间 5 分钟以上，此批均未接收' },
            400,
          );
        }
        return c.json<LocationPointsResponse>({ received: points.length });
      },
    )
    .delete('/location/points', writable, (c) => {
      location().clearPoints();
      return c.body(null, 204);
    })
    .delete('/location/interval', writable, (c) => {
      location().resetInterval();
      return c.body(null, 204);
    })
    .post('/location/places', tooLarge, writable, zValidator('json', placeBody, invalid), (c) => {
      if (closing()) return leaving(c);
      return placeResult(c, location().addPlace(c.req.valid('json')));
    })
    .put(
      '/location/places/:id',
      tooLarge,
      writable,
      zValidator('param', placeParam, invalid),
      zValidator('json', placeBody, invalid),
      (c) => {
        if (closing()) return leaving(c);
        const place = { ...c.req.valid('json'), id: c.req.valid('param').id };
        return placeResult(c, location().updatePlace(place));
      },
    )
    .delete('/location/places/:id', writable, zValidator('param', placeParam, invalid), (c) =>
      location().deletePlace(c.req.valid('param').id)
        ? c.body(null, 204)
        : placeError(c, 'missing'),
    );
}
